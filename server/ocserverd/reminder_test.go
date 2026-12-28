package main

import (
	"testing"
	"time"
)

func reminderTestInsert(t *testing.T, d *DAL, m Reminder) {
	t.Helper()
	if err := insertReminderOn(d.wdb, m); err != nil {
		t.Fatalf("insertReminderOn: %v", err)
	}
}

func reminderTestPendingIDs(t *testing.T, d *DAL) []string {
	t.Helper()
	rows, err := d.ListReminders()
	if err != nil {
		t.Fatalf("ListReminders: %v", err)
	}
	ids := []string{}
	for _, m := range rows {
		ids = append(ids, m.ID)
	}
	return ids
}

func TestRunTimedMessageTicks(t *testing.T) {
	const created, due = 1788740000.0, 1788746400.0
	local := time.Local
	time.Local = time.FixedZone("", 8*3600)
	t.Cleanup(func() { time.Local = local })

	t.Run("a due reminder is sent once and disappears, a later one stays", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		reminderTestInsert(t, d, Reminder{ID: "rm-due", MemberID: "mira", Body: "Send the report", RemindTS: due, CreatedBy: "mira", CreatedTS: created})
		reminderTestInsert(t, d, Reminder{ID: "rm-later", MemberID: "mira", Body: "Later", RemindTS: due + 1, CreatedBy: "mira", CreatedTS: created})
		dashboard := apiTestListen(t, api, "")
		recipient := apiTestListen(t, api, "mira")

		api.runTimedMessageTicks(due)
		api.runTimedMessageTicks(due)

		chatFrame := scheduledMessageFrame("remind:rm-due", "mira")
		dashboard.wantFrames(chatFrame, reminderTestFrame(2, "server"))
		recipient.wantFrames(chatFrame)
		messages, err := d.ListChat()
		if err != nil || len(messages) != 1 {
			t.Fatalf("messages = %+v (%v), want one", messages, err)
		}
		got := messages[0]
		if got.Sender != "remind:rm-due" || got.Recipient != "mira" || got.TS != due ||
			got.Body != "Reminder you set at 2026-09-07 08:13:\n\nSend the report" {
			t.Fatalf("message = %+v", got)
		}
		apiWantBody(t, got.Meta, map[string]any{"reminder": map[string]any{"reminder_id": "rm-due"}})
		if ids := reminderTestPendingIDs(t, d); len(ids) != 1 || ids[0] != "rm-later" {
			t.Fatalf("pending = %v, want rm-later", ids)
		}
	})

	t.Run("a reminder someone else set names who set it", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		apiTestPrincipalToken(t, api, d, principalAdminAgent, "m-admin")
		reminderTestInsert(t, d, Reminder{ID: "rm-1", MemberID: "mira", Body: "A", RemindTS: due - 2, CreatedBy: "owner", CreatedTS: created})
		reminderTestInsert(t, d, Reminder{ID: "rm-2", MemberID: "mira", Body: "B", RemindTS: due - 1, CreatedBy: "m-admin", CreatedTS: created})
		if err := d.putMemberWholeRowForTest(Member{ID: "m-admin", Name: "Ada", Kind: KindStaff, RosterStatus: RosterStatusActive}); err != nil {
			t.Fatal(err)
		}

		api.runTimedMessageTicks(due)

		bodies := map[string]string{}
		messages, _ := d.ListChat()
		for _, m := range messages {
			bodies[m.Sender] = m.Body
		}
		if got := bodies["remind:rm-1"]; got != "Reminder set by the Owner at 2026-09-07 08:13:\n\nA" {
			t.Errorf("owner-set reminder = %q", got)
		}
		if got := bodies["remind:rm-2"]; got != "Reminder set by \"Ada\" (m-admin) at 2026-09-07 08:13:\n\nB" {
			t.Errorf("admin-set reminder = %q", got)
		}
	})

	t.Run("a task's reminder goes to whoever executes the task at that time", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestPrincipalToken(t, api, d, principalAgent, "kip")
		apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship \"it\"","executor_member_id":"kip"}`)
		reminderTestInsert(t, d, Reminder{ID: "rm-task", TaskID: "T-1", Body: "Ask again", RemindTS: due, CreatedBy: "kip", CreatedTS: created})
		setExecutor := func(id string) {
			t.Helper()
			if _, err := d.wdb.Exec(`UPDATE task SET executor_id = ? WHERE id = 'T-1'`, id); err != nil {
				t.Fatal(err)
			}
		}

		setExecutor("")
		api.runTimedMessageTicks(due)
		if ids := reminderTestPendingIDs(t, d); len(ids) != 1 {
			t.Fatalf("pending while nobody executes the task = %v, want the reminder kept", ids)
		}

		if err := d.putMemberWholeRowForTest(Member{ID: "m-gone", Name: "Gone", Kind: KindStaff, RosterStatus: RosterStatusRemoved}); err != nil {
			t.Fatal(err)
		}
		setExecutor("m-gone")
		api.runTimedMessageTicks(due)
		if ids := reminderTestPendingIDs(t, d); len(ids) != 1 {
			t.Fatalf("pending while the executor has left = %v, want the reminder kept", ids)
		}

		setExecutor("mira")
		api.runTimedMessageTicks(due + 60)
		var got ChatMessage
		messages, _ := d.ListChat()
		for _, m := range messages {
			if m.Sender == "remind:rm-task" {
				got = m
			}
		}
		if got.Recipient != "mira" ||
			got.Body != "Reminder for task T-1 \"Ship \\\"it\\\"\", set by kip at 2026-09-07 08:13:\n\nAsk again" {
			t.Fatalf("message = %+v", got)
		}
		apiWantBody(t, got.Meta, map[string]any{
			"reminder": map[string]any{"reminder_id": "rm-task"},
			"task_id":  "T-1", "task_title": "Ship \"it\"", "task_type": "",
		})
		if ids := reminderTestPendingIDs(t, d); len(ids) != 0 {
			t.Fatalf("pending = %v, want none", ids)
		}
	})
}

func TestDeliverReminder(t *testing.T) {
	t.Run("a reminder moved to a later time after it was listed stays unsent", func(t *testing.T) {
		const listedAt = 1788746400.0
		api, _, d, _ := newAPITestServer(t)
		reminderTestInsert(t, d, Reminder{ID: "rm-moved", MemberID: "mira", Body: "Later", RemindTS: listedAt + 1, CreatedBy: "mira", CreatedTS: listedAt - 60})

		if err := api.deliverReminder("rm-moved", listedAt); err != nil {
			t.Fatalf("deliverReminder: %v", err)
		}

		if messages, err := d.ListChat(); err != nil || len(messages) != 0 {
			t.Fatalf("messages = %+v (%v), want none", messages, err)
		}
		if ids := reminderTestPendingIDs(t, d); len(ids) != 1 || ids[0] != "rm-moved" {
			t.Fatalf("pending = %v, want rm-moved", ids)
		}
	})
}

func TestReminderCancellation(t *testing.T) {
	const future = 4102444800.0
	seed := func(t *testing.T) (*apiServer, func(method, path string) int, *DAL) {
		api, h, d, owner := newAPITestServer(t)
		apiTestPrincipalToken(t, api, d, principalAgent, "m-leaver")
		apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship it","executor_member_id":"mira"}`)
		reminderTestInsert(t, d, Reminder{ID: "rm-a-task", TaskID: "T-1", Body: "x", RemindTS: future, CreatedBy: "owner", CreatedTS: 1})
		reminderTestInsert(t, d, Reminder{ID: "rm-b-leaver", MemberID: "m-leaver", Body: "x", RemindTS: future, CreatedBy: "owner", CreatedTS: 1})
		reminderTestInsert(t, d, Reminder{ID: "rm-c-other", MemberID: "mira", Body: "x", RemindTS: future, CreatedBy: "owner", CreatedTS: 1})
		return api, func(method, path string) int {
			status, _ := apiJSON(t, h, method, path, owner, `{}`)
			return status
		}, d
	}
	want := func(t *testing.T, d *DAL, first, second string) {
		t.Helper()
		if ids := reminderTestPendingIDs(t, d); len(ids) != 2 || ids[0] != first || ids[1] != second {
			t.Fatalf("pending = %v, want %s and %s", ids, first, second)
		}
	}

	t.Run("closing a task cancels its reminders and tells the owner's screen", func(t *testing.T) {
		api, call, d := seed(t)
		dashboard := apiTestListen(t, api, "")
		if status := call("POST", "/api/tasks/T-1/mark-terminated"); status != 200 {
			t.Fatalf("terminate: %d", status)
		}
		want(t, d, "rm-b-leaver", "rm-c-other")
		told := false
		for raw := dashboard.l.pop(); raw != nil; raw = dashboard.l.pop() {
			told = told || apiDecodeSSEFrame(t, raw)["topic"] == "reminder"
		}
		if !told {
			t.Fatal("the owner's screen got no reminder delta")
		}
	})

	t.Run("dismissing a member cancels its reminders", func(t *testing.T) {
		_, call, d := seed(t)
		if status := call("DELETE", "/api/members/m-leaver"); status != 200 {
			t.Fatalf("dismiss: %d", status)
		}
		want(t, d, "rm-a-task", "rm-c-other")
	})

	t.Run("a member row deleted outright takes its reminders along", func(t *testing.T) {
		_, _, d := seed(t)
		if _, err := d.wdb.Exec(`DELETE FROM member WHERE id = 'm-leaver'`); err != nil {
			t.Fatal(err)
		}
		want(t, d, "rm-a-task", "rm-c-other")
	})
}
