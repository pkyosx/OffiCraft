package main

import (
	"fmt"
	"net/url"
	"sort"
	"strconv"
	"strings"
)

// The server's page maximum for GET /api/tasks (?limit= and ?ids= alike). A
// member holding more open tasks than this is told to read the rest itself.
const taskRecheckLimit = 200

const taskListPath = "/api/tasks"

// The server does not replay task deltas (no Last-Event-ID), so a task changed
// while the stream was down is only learnt by asking. A printed reconnect tells
// the member to look again; a quiet one tells it nothing, so the listener does
// the looking for it and prints only what moved.
//
// The baseline is the member's own open tasks as listed at the last PRINTED
// connect, then kept current by every task line printed since: a task first
// sighted in a quiet re-check is then one the member truly has not been shown,
// instead of every task it owned before this listener started.
func (l *listener) seedTaskSnaps() {
	rows, _, ok := l.listMyOpenTasks()
	if !ok {
		// Silent on purpose: a printed connect already sends the member to its
		// tasks. The next quiet re-check says it has nothing to compare with.
		l.taskBaseline = false
		return
	}
	l.seedFrom(rows)
}

func (l *listener) recheckTasks() {
	rows, status, ok := l.listMyOpenTasks()
	if !ok {
		l.taskRecheckFailed(fmt.Sprintf("HTTP %d", status))
		return
	}
	if !l.taskBaseline {
		l.taskRecheckFailed("no earlier list to compare with")
		l.seedFrom(rows)
		return
	}
	listed := map[string]bool{}
	for _, row := range rows {
		id := strings.TrimSpace(strOrEmpty(row["id"]))
		if id == "" {
			continue
		}
		listed[id] = true
		l.noteTaskIfMoved(id, row)
	}
	if len(rows) >= taskRecheckLimit {
		l.taskRecheckFailed(fmt.Sprintf("more than %d open tasks; only the first %d were compared",
			taskRecheckLimit, taskRecheckLimit))
	}

	// An open task of mine missing from the list was closed or handed to
	// someone else while the stream was down; ?ids= finds it whatever it now is.
	self := strings.TrimSpace(l.cfg.MemberID)
	var dropped []string
	for id, snap := range l.taskSnaps {
		if !listed[id] && !taskClosed(snap.status) && snap.executor == self {
			dropped = append(dropped, id)
		}
	}
	if len(dropped) == 0 {
		return
	}
	sort.Strings(dropped)
	if len(dropped) > taskRecheckLimit {
		dropped = dropped[:taskRecheckLimit]
		l.taskRecheckFailed(fmt.Sprintf("more than %d tasks left your open list", taskRecheckLimit))
	}
	q := url.Values{"ids": dropped}
	status, body := getJSON(l.api, l.cfg, taskListPath+"?"+q.Encode(), true)
	list, isList := body.([]any)
	if status != 200 || !isList {
		l.taskRecheckFailed(fmt.Sprintf("HTTP %d", status))
		return
	}
	found := map[string]bool{}
	for _, item := range list {
		row, _ := item.(map[string]any)
		id := strings.TrimSpace(strOrEmpty(row["id"]))
		if id == "" {
			continue
		}
		found[id] = true
		l.noteTaskIfMoved(id, row)
	}
	for _, id := range dropped {
		if !found[id] {
			delete(l.taskSnaps, id) // deleted: nothing left to read
		}
	}
}

func (l *listener) listMyOpenTasks() ([]map[string]any, int, bool) {
	// executor= matches both executor kinds — the same audience the server fans
	// task deltas to (spec/sse.md: the executor only).
	q := url.Values{
		"executor": {strings.TrimSpace(l.cfg.MemberID)},
		"open":     {"true"},
		"limit":    {strconv.Itoa(taskRecheckLimit)},
	}
	status, body := getJSON(l.api, l.cfg, taskListPath+"?"+q.Encode(), true)
	list, ok := body.([]any)
	if status != 200 || !ok {
		return nil, status, false
	}
	rows := make([]map[string]any, 0, len(list))
	for _, item := range list {
		if row, ok := item.(map[string]any); ok {
			rows = append(rows, row)
		}
	}
	return rows, status, true
}

func (l *listener) seedFrom(rows []map[string]any) {
	snaps := map[string]taskSnap{}
	for _, row := range rows {
		if id := strings.TrimSpace(strOrEmpty(row["id"])); id != "" {
			snaps[id] = taskSnapOf(row)
		}
	}
	l.taskSnaps = snaps
	l.taskBaseline = true
}

// An unchanged task prints nothing: waking the member for it is what the quiet
// reconnect exists to avoid.
func (l *listener) noteTaskIfMoved(id string, row map[string]any) {
	if prev, seen := l.taskSnaps[id]; seen && prev == taskSnapOf(row) {
		return
	}
	noteTask(id, row, l.taskSnaps, "", l.out)
}

// Not a "listen:" line: the member routes drop those, and this one must reach
// the member.
func (l *listener) taskRecheckFailed(reason string) {
	l.logf("tasks may have changed while the stream was down, but the re-check failed (%s) — "+
		"read your tasks manually (list_tasks)", reason)
}

func taskClosed(status string) bool {
	switch status {
	case "done", "terminated", "duplicated":
		return true
	}
	return false
}
