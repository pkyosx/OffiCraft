package main

import (
	"net/http"
	"strings"
	"testing"
)

func TestAskTheAssistantToCleanUpADisk(t *testing.T) {
	const path = "/api/machines/m-box/disk-cleanup/ask-assistant"
	type station struct {
		api          *apiServer
		h            http.Handler
		d            *DAL
		owner, token string
	}
	newStation := func(t *testing.T) station {
		t.Helper()
		api, h, d, owner := newAPITestServer(t)
		return station{api, h, d, owner, apiTestDiskBox(t, api, d)}
	}
	connect := func(t *testing.T, st station, id string) {
		t.Helper()
		link, err := st.api.hub.Connect(id, id)
		if err != nil {
			t.Fatalf("hub.Connect: %v", err)
		}
		t.Cleanup(func() { st.api.hub.Disconnect(link) })
	}
	report := func(t *testing.T, st station, usage string) {
		t.Helper()
		if status, data := apiJSON(t, st.h, "POST", "/api/monitoring/telemetry", st.token, `{"disk_usage":`+usage+`}`); status != 200 {
			t.Fatalf("report disk usage: %d %v", status, data)
		}
	}
	wantOutcome := func(t *testing.T, st station, path, outcome string) {
		t.Helper()
		status, data := apiJSON(t, st.h, "POST", path, st.owner, "")
		if status != 200 {
			t.Fatalf("ask: want 200, got %d %v", status, data)
		}
		apiWantBody(t, data, map[string]any{"outcome": outcome})
	}
	wantRefused := func(t *testing.T, st station, token string, status int, code, message string) {
		t.Helper()
		got, data := apiJSON(t, st.h, "POST", path, token, "")
		if got != status {
			t.Fatalf("ask: want %d, got %d %v", status, got, data)
		}
		apiWantError(t, data, code, message)
	}
	sent := func(t *testing.T, st station) []ChatMessage {
		t.Helper()
		all, err := st.d.ListChat()
		if err != nil {
			t.Fatal(err)
		}
		out := []ChatMessage{}
		for _, m := range all {
			if m.Sender == "system" {
				out = append(out, m)
			}
		}
		return out
	}
	const measured = `{"measured_at":1759500000,"root_bytes":201226977280,"members":[],"disk_free_bytes":631748788224,"disk_total_bytes":1995218165760}`
	const firstBody = "[OffiCraft system notice]\n\n" +
		"The Owner chose \"Clean up\" in the Disk column of Monitor › Machines and asks you to free disk space on m-box. " +
		"OffiCraft uses 187.4 GB there, and 588.4 GB of the disk's 1.8 TB is free (measured at 2025-10-03T14:00:00Z).\n\n" +
		"Create a task with the built-in task manual \"Clean up disk space\" (type_key builtin-disk-cleanup), with its field " +
		"machine set to m-box, and follow the manual. If that manual already has an unfinished task for this machine, continue " +
		"that one instead.\n\n" +
		"The Owner's choice is the confirmation for creating this task, so do not open a card for that. It does not approve " +
		"deleting anything: the Owner approves the list first, as the manual says. Tell the Owner in chat when you start."

	t.Run("sends the assistant one system message naming the machine, its usage and the manual, and repeats it only after a new measurement", func(t *testing.T) {
		st := newStation(t)
		connect(t, st, "m-box")
		report(t, st, measured)
		wantOutcome(t, st, path, "sent")
		got := sent(t, st)
		if len(got) != 1 || got[0].Recipient != "mira" || got[0].Body != firstBody {
			t.Fatalf("system messages: want one to mira reading\n%s\ngot %#v", firstBody, got)
		}
		apiWantValue(t, "meta", got[0].Meta["disk_cleanup"], map[string]any{"machine_id": "m-box"})

		wantOutcome(t, st, path, "already_sent")
		if n := len(sent(t, st)); n != 1 {
			t.Fatalf("after the same measurement: want 1 message, got %d", n)
		}

		report(t, st, `{"measured_at":1759503600,"root_bytes":5242880,"members":[]}`)
		wantOutcome(t, st, path, "sent")
		got = sent(t, st)
		if len(got) != 2 {
			t.Fatalf("after a new measurement: want 2 messages, got %d", len(got))
		}
		want := "OffiCraft uses 5.0 MB there (measured at 2025-10-03T15:00:00Z)."
		if !strings.Contains(got[0].Body, want) && !strings.Contains(got[1].Body, want) {
			t.Fatalf("second message: want %q in one of %#v", want, got)
		}
	})

	t.Run("each machine is remembered on its own", func(t *testing.T) {
		st := newStation(t)
		connect(t, st, "m-box")
		connect(t, st, "m-server-self")
		report(t, st, measured)
		self := station{st.api, st.h, st.d, st.owner, apiTestAgentToken(t, st.api, "m-server-self", "m-server-self")}
		report(t, self, measured)
		const selfPath = "/api/machines/m-server-self/disk-cleanup/ask-assistant"
		wantOutcome(t, st, path, "sent")
		wantOutcome(t, st, selfPath, "sent")
		wantOutcome(t, st, path, "already_sent")
		wantOutcome(t, st, selfPath, "already_sent")
	})

	t.Run("an offline machine is a 409 and nothing is sent", func(t *testing.T) {
		st := newStation(t)
		report(t, st, measured)
		wantRefused(t, st, st.owner, 409, "conflict", "the machine is offline, so its disk cannot be cleaned up")
		if got := sent(t, st); len(got) != 0 {
			t.Fatalf("system messages: want none, got %#v", got)
		}
	})

	t.Run("a machine without a measured total is a 409 and nothing is sent", func(t *testing.T) {
		st := newStation(t)
		connect(t, st, "m-box")
		const message = "the machine's disk usage has not been measured yet"
		wantRefused(t, st, st.owner, 409, "conflict", message)
		report(t, st, `{"measured_at":1759500000,"members":[]}`)
		wantRefused(t, st, st.owner, 409, "conflict", message)
		if got := sent(t, st); len(got) != 0 {
			t.Fatalf("system messages: want none, got %#v", got)
		}
	})

	t.Run("with no assistant on the roster it is a 409", func(t *testing.T) {
		st := newStation(t)
		connect(t, st, "m-box")
		report(t, st, measured)
		if status, data := apiJSON(t, st.h, "DELETE", "/api/members/mira", st.owner, ""); status != 200 {
			t.Fatalf("dismiss the assistant: %d %v", status, data)
		}
		wantRefused(t, st, st.owner, 409, "conflict", "there is no assistant (mira) on the roster to ask")
	})

	t.Run("an unknown machine is a 404", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)
		status, data := apiJSON(t, h, "POST", path, owner, "")
		if status != 404 {
			t.Fatalf("want 404, got %d %v", status, data)
		}
		apiWantError(t, data, "not_found", "machine 'm-box' not found")
	})

	t.Run("an admin agent cannot ask", func(t *testing.T) {
		st := newStation(t)
		connect(t, st, "m-box")
		report(t, st, measured)
		status, data := apiJSON(t, st.h, "POST", path, apiTestAgentToken(t, st.api, "mira", "m-server-self"), "")
		if status != 403 {
			t.Fatalf("want 403, got %d %v", status, data)
		}
		if got := sent(t, st); len(got) != 0 {
			t.Fatalf("system messages: want none, got %#v", got)
		}
	})
}
