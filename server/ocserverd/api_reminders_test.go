package main

import (
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const reminderTestFuture = "4102444800"

func reminderTestCreate(t *testing.T, h http.Handler, token, body string) string {
	t.Helper()
	status, data := apiJSON(t, h, "POST", "/api/reminders", token, body)
	if status != 200 {
		t.Fatalf("create reminder %s: %d %v", body, status, data)
	}
	return data["id"].(string)
}

func reminderTestBodies(t *testing.T, h http.Handler, token, query string) string {
	t.Helper()
	status, data := apiJSON(t, h, "GET", "/api/reminders"+query, token, "")
	if status != 200 {
		t.Fatalf("list reminders: %d %v", status, data)
	}
	out := []string{}
	for _, row := range data["reminders"].([]any) {
		out = append(out, row.(map[string]any)["body"].(string))
	}
	return strings.Join(out, ",")
}

func reminderTestFrame(seq int, trigger string) map[string]any {
	return map[string]any{
		"seq": seq, "topic": "reminder", "op": "patch",
		"data": map[string]any{
			"entity": "reminder", "key": "owner", "epoch": seq, "deleted": false, "payload": nil,
		},
		"ts": apiAnyNumber, "trigger": trigger,
	}
}

func TestHandleCreateReminderApiRemindersPost(t *testing.T) {
	t.Run("a member that names no target sets a reminder for itself and only the owner's screen is told", func(t *testing.T) {
		api, h, d, _ := newAPITestServer(t)
		kip := apiTestPrincipalToken(t, api, d, principalAgent, "kip")
		dashboard := apiTestListen(t, api, "")
		member := apiTestListen(t, api, "kip")

		status, data := apiJSON(t, h, "POST", "/api/reminders", kip,
			`{"body":"Send the report","remind_ts":4102444800.5}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": apiAnyString, "member_id": "kip", "task_id": nil, "task_title": nil, "recipient_id": "kip", "body": "Send the report",
			"remind_ts": 4102444800.5, "created_by": "kip", "created_ts": apiAnyNumber,
		})
		dashboard.wantFrames(reminderTestFrame(1, "kip"))
		member.wantFrames()
	})

	t.Run("a member sets a reminder on a task it executes", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		kip := apiTestPrincipalToken(t, api, d, principalAgent, "kip")
		apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship it","executor_member_id":"kip"}`)

		status, data := apiJSON(t, h, "POST", "/api/reminders", kip,
			`{"body":"Ask again","remind_ts":4102444800,"task_id":"T-1"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id": apiAnyString, "member_id": nil, "task_id": "T-1", "task_title": "Ship it", "recipient_id": "kip", "body": "Ask again",
			"remind_ts": float64(4102444800), "created_by": "kip", "created_ts": apiAnyNumber,
		})
	})

	t.Run("the owner and an admin set a reminder on another member", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestPrincipalToken(t, api, d, principalAgent, "kip")
		admin := apiTestPrincipalToken(t, api, d, principalAdminAgent, "m-admin")
		reminderTestCreate(t, h, owner, `{"body":"from owner","remind_ts":4102444800,"member_id":"kip"}`)
		reminderTestCreate(t, h, admin, `{"body":"from admin","remind_ts":4102444801,"member_id":"kip"}`)
		if got := reminderTestBodies(t, h, owner, "?recipient_id=kip"); got != "from owner,from admin" {
			t.Fatalf("kip's reminders = %q", got)
		}
	})

	for name, c := range map[string]struct {
		asOwner bool
		body    string
		status  int
		message string
	}{
		"another member's reminder": {false, `{"body":"x","remind_ts":` + reminderTestFuture + `,"member_id":"mira"}`, 403,
			"a member may only touch its own reminders and those of tasks it executes"},
		"a task someone else executes": {false, `{"body":"x","remind_ts":` + reminderTestFuture + `,"task_id":"T-1"}`, 403,
			"caller is not the task's executor"},
		"a closed task": {true, `{"body":"x","remind_ts":` + reminderTestFuture + `,"task_id":"T-2"}`, 409,
			"task 'T-2' is already closed (terminated)"},
		"an unknown task": {true, `{"body":"x","remind_ts":` + reminderTestFuture + `,"task_id":"T-9"}`, 404,
			"task 'T-9' not found"},
		"an unknown member": {true, `{"body":"x","remind_ts":` + reminderTestFuture + `,"member_id":"m-gone"}`, 404,
			"member 'm-gone' not found"},
		"the owner as the member": {true, `{"body":"x","remind_ts":` + reminderTestFuture + `,"member_id":"owner"}`, 404,
			"member 'owner' not found"},
		"an owner that names no target": {true, `{"body":"x","remind_ts":` + reminderTestFuture + `}`, 422,
			"the owner must send member_id or task_id"},
		"both targets": {true, `{"body":"x","remind_ts":` + reminderTestFuture + `,"member_id":"kip","task_id":"T-1"}`, 422,
			"send at most one of member_id and task_id"},
		"a time that has passed": {false, `{"body":"x","remind_ts":1790000000}`, 422, "remind_ts must be in the future"},
		"a blank body":           {false, `{"body":" ","remind_ts":` + reminderTestFuture + `}`, 422, "body cannot be blank"},
		"a body over the chat limit": {false, `{"body":"` + strings.Repeat("x", 4001) + `","remind_ts":` + reminderTestFuture + `}`, 422,
			"body is 4001 chars, over the 4000-char limit"},
	} {
		t.Run(name+" is refused and nothing is stored", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			token := apiTestPrincipalToken(t, api, d, principalAgent, "kip")
			apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship it","executor_member_id":"mira"}`)
			apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Old","executor_member_id":"mira"}`)
			apiJSON(t, h, "POST", "/api/tasks/T-2/mark-terminated", owner, `{}`)
			if c.asOwner {
				token = owner
			}
			status, data := apiJSON(t, h, "POST", "/api/reminders", token, c.body)
			if got := data["error"].(map[string]any)["message"]; status != c.status || got != c.message {
				t.Fatalf("got %d %v, want %d %q", status, got, c.status, c.message)
			}
			if got := reminderTestBodies(t, h, owner, ""); got != "" {
				t.Fatalf("stored reminders = %q, want none", got)
			}
		})
	}
}

func TestHandleListRemindersApiRemindersGet(t *testing.T) {
	api, h, d, owner := newAPITestServer(t)
	kip := apiTestPrincipalToken(t, api, d, principalAgent, "kip")
	apiTestPrincipalToken(t, api, d, principalAgent, "m-other")
	apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Mine","executor_member_id":"kip"}`)
	apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Theirs","executor_member_id":"m-other"}`)
	reminderTestCreate(t, h, owner, `{"body":"kip late","remind_ts":4102444804,"member_id":"kip"}`)
	reminderTestCreate(t, h, owner, `{"body":"kip task","remind_ts":4102444803,"task_id":"T-1"}`)
	reminderTestCreate(t, h, owner, `{"body":"other","remind_ts":4102444802,"member_id":"m-other"}`)
	reminderTestCreate(t, h, owner, `{"body":"other task","remind_ts":4102444801,"task_id":"T-2"}`)

	for name, c := range map[string]struct{ token, query, want string }{
		"the owner sees every reminder, soonest first": {owner, "", "other task,other,kip task,kip late"},
		"a member sees its own and those of its tasks": {kip, "", "kip task,kip late"},
		"recipient_id keeps what goes to that member":  {owner, "?recipient_id=m-other", "other task,other"},
		"a member may name a task it does not execute": {kip, "?task_ids=T-2", "other task"},
		"several tasks can be named":                   {owner, "?task_ids=T-1&task_ids=T-2&task_ids=T-9", "other task,kip task"},
		"both filters must match":                      {owner, "?recipient_id=kip&task_ids=T-1&task_ids=T-2", "kip task"},
	} {
		t.Run(name, func(t *testing.T) {
			if got := reminderTestBodies(t, h, c.token, c.query); got != c.want {
				t.Fatalf("got %q, want %q", got, c.want)
			}
		})
	}

	t.Run("a task's reminder names who holds the task now, and nobody while nobody does", func(t *testing.T) {
		recipient := func() any {
			t.Helper()
			_, data := apiJSON(t, h, "GET", "/api/reminders?task_ids=T-1", owner, "")
			return data["reminders"].([]any)[0].(map[string]any)["recipient_id"]
		}
		if got := recipient(); got != "kip" {
			t.Fatalf("recipient = %v, want kip", got)
		}
		dashboard := apiTestListen(t, api, "")
		predecessor, successor := apiTestListen(t, api, "kip"), apiTestListen(t, api, "m-other")
		topics := func(c *apiTestListener) map[string]int {
			t.Helper()
			n := map[string]int{}
			for raw := c.l.pop(); raw != nil; raw = c.l.pop() {
				n[apiDecodeSSEFrame(t, raw)["topic"].(string)]++
			}
			return n
		}
		handedOver := func(what string, toPredecessor, toSuccessor map[string]int) {
			t.Helper()
			if got := topics(dashboard)["reminder"]; got != 1 {
				t.Fatalf("reminder events on the owner's screen after the %s = %d, want 1", what, got)
			}
			if got := topics(predecessor); !maps.Equal(got, toPredecessor) {
				t.Fatalf("events to the predecessor after the %s = %v, want %v", what, got, toPredecessor)
			}
			if got := topics(successor); !maps.Equal(got, toSuccessor) {
				t.Fatalf("events to the successor after the %s = %v, want %v", what, got, toSuccessor)
			}
		}
		apiJSON(t, h, "POST", "/api/tasks/T-1/reassign", owner, `{"target":{"kind":"staff","member_id":"m-other"}}`)
		handedOver("reassignment", map[string]int{"task": 1, "chat": 1}, map[string]int{"task": 1, "chat": 1})
		if got := recipient(); got != "kip" {
			t.Fatalf("recipient before the successor claims the task = %v, want kip", got)
		}
		apiJSON(t, h, "POST", "/api/tasks/T-1/claim", apiTestAgentToken(t, api, "m-other", ""), `{}`)
		handedOver("claim", map[string]int{}, map[string]int{"task": 1})
		if got := recipient(); got != "m-other" {
			t.Fatalf("recipient after the claim = %v, want m-other", got)
		}
		if _, err := d.wdb.Exec(`UPDATE task SET executor_id = '' WHERE id = 'T-1'`); err != nil {
			t.Fatal(err)
		}
		if got := recipient(); got != nil {
			t.Fatalf("recipient of an unassigned task = %v, want null", got)
		}
	})

	t.Run("a task's reminder follows the title of the task, also back to an earlier one", func(t *testing.T) {
		dashboard := apiTestListen(t, api, "")
		check := func(want string) {
			t.Helper()
			events := 0
			for raw := dashboard.l.pop(); raw != nil; raw = dashboard.l.pop() {
				if apiDecodeSSEFrame(t, raw)["topic"] == "reminder" {
					events++
				}
			}
			_, data := apiJSON(t, h, "GET", "/api/reminders?task_ids=T-2", owner, "")
			if got := data["reminders"].([]any)[0].(map[string]any)["task_title"]; got != want || events != 1 {
				t.Fatalf("title = %v with %d reminder events, want %q with 1", got, events, want)
			}
		}
		apiJSON(t, h, "POST", "/api/tasks/T-2/title", owner, `{"title":"Renamed"}`)
		check("Renamed")
		var history []DocumentHistoryDTO
		if err := json.Unmarshal(apiRequest(t, h, "GET", "/api/document-history/task_title/T-2", owner, "").Body.Bytes(), &history); err != nil || len(history) != 1 {
			t.Fatalf("history = %+v (%v), want one earlier title", history, err)
		}
		status, data := apiJSON(t, h, "POST", fmt.Sprintf("/api/document-history/task_title/T-2/%d/restore", history[0].Id), owner, "{}")
		if status != 200 {
			t.Fatalf("restore: %d %v", status, data)
		}
		check("Theirs")
	})

	t.Run("a member that names another member is refused", func(t *testing.T) {
		status, data := apiJSON(t, h, "GET", "/api/reminders?recipient_id=m-other", kip, "")
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
	})
}

func TestHandleUpdateReminderApiRemindersReminderIdPatch(t *testing.T) {
	t.Run("a member changes one field of a reminder the owner set on it", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		kip := apiTestPrincipalToken(t, api, d, principalAgent, "kip")
		id := reminderTestCreate(t, h, owner, `{"body":"Send it","remind_ts":4102444800,"member_id":"kip"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PATCH", "/api/reminders/"+id, kip, `{"remind_ts":4102448400}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		want := map[string]any{
			"id": id, "member_id": "kip", "task_id": nil, "task_title": nil, "recipient_id": "kip", "body": "Send it",
			"remind_ts": float64(4102448400), "created_by": "owner", "created_ts": apiAnyNumber,
		}
		apiWantBody(t, data, want)
		_, listed := apiJSON(t, h, "GET", "/api/reminders", owner, "")
		apiWantBody(t, listed, map[string]any{"reminders": []any{want}})
		dashboard.wantFrames(reminderTestFrame(2, "kip"))
	})

	for name, c := range map[string]struct {
		body   string
		status int
	}{
		"a time that has passed": {`{"remind_ts":1790000000}`, 422},
		"a blank body":           {`{"body":""}`, 422},
	} {
		t.Run(name+" is refused and the reminder stays as it was", func(t *testing.T) {
			api, h, d, owner := newAPITestServer(t)
			kip := apiTestPrincipalToken(t, api, d, principalAgent, "kip")
			id := reminderTestCreate(t, h, kip, `{"body":"Send it","remind_ts":4102444800}`)
			if status, data := apiJSON(t, h, "PATCH", "/api/reminders/"+id, kip, c.body); status != c.status {
				t.Fatalf("want %d, got %d (%v)", c.status, status, data)
			}
			if got := reminderTestBodies(t, h, owner, ""); got != "Send it" {
				t.Fatalf("reminders = %q", got)
			}
		})
	}
}

func TestHandleDeleteReminderApiRemindersReminderIdDelete(t *testing.T) {
	t.Run("a member cancels a reminder the owner set on its task, and a second cancel answers 404", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		kip := apiTestPrincipalToken(t, api, d, principalAgent, "kip")
		apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship it","executor_member_id":"kip"}`)
		id := reminderTestCreate(t, h, owner, `{"body":"Ask","remind_ts":4102444800,"task_id":"T-1"}`)

		status, data := apiJSON(t, h, "DELETE", "/api/reminders/"+id, kip, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": id, "deleted": true})
		if got := reminderTestBodies(t, h, owner, ""); got != "" {
			t.Fatalf("reminders = %q, want none", got)
		}
		if status, _ := apiJSON(t, h, "DELETE", "/api/reminders/"+id, kip, ""); status != 404 {
			t.Fatalf("second cancel: want 404, got %d", status)
		}
	})

	t.Run("a member can neither change nor cancel another member's reminder", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		kip := apiTestPrincipalToken(t, api, d, principalAgent, "kip")
		id := reminderTestCreate(t, h, owner, `{"body":"Keep","remind_ts":4102444800,"member_id":"mira"}`)
		for method, body := range map[string]string{"PATCH": `{"body":"Changed"}`, "DELETE": ""} {
			if status, _ := apiJSON(t, h, method, "/api/reminders/"+id, kip, body); status != 403 {
				t.Fatalf("%s: want 403, got %d", method, status)
			}
		}
		if got := reminderTestBodies(t, h, owner, ""); got != "Keep" {
			t.Fatalf("reminders = %q", got)
		}
	})
}

func TestResumeRemindersFor(t *testing.T) {
	const now = 1788740000.0
	api, h, d, owner := newAPITestServer(t)
	apiTestPrincipalToken(t, api, d, principalAgent, "kip")
	apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Mine","executor_member_id":"kip"}`)
	apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Theirs","executor_member_id":"mira"}`)
	for _, m := range []Reminder{
		{ID: "rm-now", MemberID: "kip", RemindTS: now + 59},
		{ID: "rm-min", TaskID: "T-1", RemindTS: now + 12*60},
		{ID: "rm-hour", MemberID: "kip", RemindTS: now + 285*60, Body: strings.Repeat("字", 150)},
		{ID: "rm-day", MemberID: "kip", RemindTS: now + 70*3600},
		{ID: "rm-other", MemberID: "mira", RemindTS: now + 60},
		{ID: "rm-other-task", TaskID: "T-2", RemindTS: now + 60},
	} {
		if m.Body == "" {
			m.Body = "x"
		}
		m.CreatedBy, m.CreatedTS = "owner", now
		reminderTestInsert(t, d, m)
	}

	got, total, err := api.resumeRemindersFor("kip", nil, now)
	if err != nil || total != 4 {
		t.Fatalf("total = %d (%v), want 4", total, err)
	}
	want := map[string]string{"rm-now": "due now", "rm-min": "in 12 min", "rm-hour": "in 4 h 45 min", "rm-day": "in 2 d 22 h"}
	for _, r := range got {
		if want[r.ID] != r.TimeLeft {
			t.Errorf("%s: time left %q, want %q", r.ID, r.TimeLeft, want[r.ID])
		}
		delete(want, r.ID)
	}
	if len(want) != 0 {
		t.Errorf("missing %v", want)
	}
	if long := got[2]; long.BodyOmittedChars != 30 || long.Body != strings.Repeat("字", 120)+"…" {
		t.Errorf("long body = %q, omitted %d", long.Body, long.BodyOmittedChars)
	}

	t.Run("resume_summary lists the pending reminder", func(t *testing.T) {
		reminderTestCreate(t, h, owner, `{"body":"Send the report","remind_ts":4102444800,"member_id":"mira"}`)
		req := httptest.NewRequest("GET", "/api/resume-summary", nil)
		req.Header.Set("Authorization", "Bearer "+apiTestAgentToken(t, api, "mira", ""))
		req.Header.Set("Accept", mimeTextPlain)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if !strings.Contains(rec.Body.String(), "Send the report") {
			t.Fatalf("snapshot does not show the reminder: %s", rec.Body.String())
		}
	})
}
