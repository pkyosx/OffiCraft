package main

import (
	"net/http"
	"testing"
)

func TestAskTheAssistantToTidyUpTheLore(t *testing.T) {
	const path = "/api/lore/cleanup/ask-assistant"
	type station struct {
		api   *apiServer
		h     http.Handler
		d     *DAL
		owner string
		agent string
	}
	newStation := func(t *testing.T) station {
		t.Helper()
		api, h, d, owner := newAPITestServer(t)
		return station{api, h, d, owner, apiTestAgentToken(t, api, "mira", "m-server-self")}
	}
	call := func(t *testing.T, st station, method, path, body string) map[string]any {
		t.Helper()
		status, data := apiJSON(t, st.h, method, path, st.agent, body)
		if status != 200 {
			t.Fatalf("%s %s: %d %v", method, path, status, data)
		}
		return data
	}
	write := func(t *testing.T, st station, title string) string {
		t.Helper()
		id, _ := call(t, st, "POST", "/api/lore", `{"title":"`+title+`","body":"why","lore_type":"owner_preference"}`)["id"].(string)
		if id == "" {
			t.Fatal("write lore: no id in the receipt")
		}
		return id
	}
	wantOutcome := func(t *testing.T, st station, outcome string) {
		t.Helper()
		status, data := apiJSON(t, st.h, "POST", path, st.owner, "")
		if status != 200 {
			t.Fatalf("ask: want 200, got %d %v", status, data)
		}
		apiWantBody(t, data, map[string]any{"outcome": outcome})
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
	wantRefused := func(t *testing.T, st station, message string) {
		t.Helper()
		status, data := apiJSON(t, st.h, "POST", path, st.owner, "")
		if status != 409 {
			t.Fatalf("ask: want 409, got %d %v", status, data)
		}
		apiWantError(t, data, "conflict", message)
		if got := sent(t, st); len(got) != 0 {
			t.Fatalf("system messages: want none, got %#v", got)
		}
	}
	body := func(entries string) string {
		return "[OffiCraft system notice]\n\n" +
			"The Owner pressed the button on the Lore page that asks you to tidy up the lore. The station has " + entries +
			". The Owner has not chosen a scope.\n\n" +
			"Create a task with the built-in task manual \"Tidy up lore\" (type_key builtin-lore-cleanup) and follow the manual. " +
			"If that manual already has an unfinished task, continue that one instead.\n\n" +
			"The Owner's press is the confirmation for creating this task, so do not open a card for that. It does not approve " +
			"changing any document or entry: the Owner chooses the scope and approves the changes first, as the manual says. " +
			"Tell the Owner in chat when you start."
	}

	t.Run("sends the assistant one system message with the manual and the number of pinned and active entries", func(t *testing.T) {
		st := newStation(t)
		write(t, st, "one")
		wantOutcome(t, st, "sent")
		got := sent(t, st)
		if want := body("1 entry that is pinned or active"); len(got) != 1 || got[0].Recipient != "mira" || got[0].Body != want {
			t.Fatalf("system messages: want one to mira reading\n%s\ngot %#v", want, got)
		}
		apiWantValue(t, "meta", got[0].Meta["lore_cleanup"], map[string]any{"entry_count": 1})

		st = newStation(t)
		write(t, st, "one")
		pinned := write(t, st, "two")
		retired := write(t, st, "three")
		call(t, st, "POST", "/api/lore/"+pinned+"/state", `{"state":"pinned"}`)
		call(t, st, "POST", "/api/lore/"+retired+"/state", `{"state":"retired"}`)
		wantOutcome(t, st, "sent")
		got = sent(t, st)
		if want := body("2 entries that are pinned or active"); len(got) != 1 || got[0].Body != want {
			t.Fatalf("system messages: want one reading\n%s\ngot %#v", want, got)
		}
	})

	t.Run("sends again only after a pinned or active entry was added, edited, moved, bumped, pinned or retired", func(t *testing.T) {
		st := newStation(t)
		id := write(t, st, "one")
		wantOutcome(t, st, "sent")
		messages := 1
		for _, change := range []struct {
			name string
			do   func()
		}{
			{"added", func() { write(t, st, "two") }},
			{"title edited", func() { call(t, st, "PATCH", "/api/lore/"+id, `{"title":"new title"}`) }},
			{"body edited", func() { call(t, st, "PATCH", "/api/lore/"+id, `{"body":"new body"}`) }},
			{"type edited", func() { call(t, st, "PATCH", "/api/lore/"+id, `{"lore_type":"owner_decision"}`) }},
			{"moved", func() { call(t, st, "POST", "/api/lore/"+id+"/scope", `{"scope_kind":"everyone"}`) }},
			{"bumped", func() { call(t, st, "POST", "/api/lore/"+id+"/bump", "") }},
			{"pinned", func() { call(t, st, "POST", "/api/lore/"+id+"/state", `{"state":"pinned"}`) }},
			{"retired", func() { call(t, st, "POST", "/api/lore/"+id+"/state", `{"state":"retired"}`) }},
		} {
			wantOutcome(t, st, "already_sent")
			change.do()
			wantOutcome(t, st, "sent")
			messages++
			if n := len(sent(t, st)); n != messages {
				t.Fatalf("after an entry was %s: want %d messages, got %d", change.name, messages, n)
			}
		}
	})

	t.Run("with no pinned or active entry it is a 409 and nothing is sent", func(t *testing.T) {
		st := newStation(t)
		wantRefused(t, st, "there is no lore to tidy up")
		id := write(t, st, "one")
		call(t, st, "POST", "/api/lore/"+id+"/state", `{"state":"retired"}`)
		wantRefused(t, st, "there is no lore to tidy up")
	})

	t.Run("with no assistant on the roster it is a 409 and nothing is sent", func(t *testing.T) {
		st := newStation(t)
		write(t, st, "one")
		if status, data := apiJSON(t, st.h, "DELETE", "/api/members/mira", st.owner, ""); status != 200 {
			t.Fatalf("dismiss the assistant: %d %v", status, data)
		}
		wantRefused(t, st, "there is no assistant (mira) on the roster to ask")
	})

	t.Run("an admin agent cannot ask", func(t *testing.T) {
		st := newStation(t)
		write(t, st, "one")
		status, data := apiJSON(t, st.h, "POST", path, st.agent, "")
		if status != 403 {
			t.Fatalf("want 403, got %d %v", status, data)
		}
		if got := sent(t, st); len(got) != 0 {
			t.Fatalf("system messages: want none, got %#v", got)
		}
	})
}
