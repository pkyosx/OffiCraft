package main

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestPublishReplyCard(t *testing.T) {
	t.Run("an answered card publishes its partial delta to the owner and initiator", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")
		initiator := apiTestListen(t, api, "mira")

		api.publishReplyCard(ReplyCard{
			ID: "rc-1", FromMember: "mira", Status: "answered",
		}, "owner")

		want := apiTestReplyCardFrame(1, "rc-1", "mira", "answered", "owner")
		dashboard.wantFrames(want)
		initiator.wantFrames(want)
	})
}

// apiTestPutCardsAroundTheRecentWindow stores, per settled status, cards a minute
// inside and a minute outside the 24-hour window, and waiting cards of any age.
func apiTestPutCardsAroundTheRecentWindow(t *testing.T, d *DAL) {
	t.Helper()
	now := nowSecs()
	inside, outside := now-24*3600+60, now-24*3600-60
	for _, c := range []ReplyCard{
		{ID: "rc-w-new", FromMember: "mira", Status: "waiting", CreatedTS: now - 5},
		{ID: "rc-w-old", FromMember: "kip", Status: "waiting", CreatedTS: now - 90*86400},
		{ID: "rc-a-inside", FromMember: "mira", Status: "answered", CreatedTS: 3, AnsweredTS: inside},
		{ID: "rc-a-newest", FromMember: "kip", Status: "answered", CreatedTS: 1, AnsweredTS: now - 10},
		{ID: "rc-a-middle", FromMember: "mira", Status: "answered", CreatedTS: 2, AnsweredTS: now - 20},
		{ID: "rc-a-outside", FromMember: "mira", Status: "answered", CreatedTS: 4, AnsweredTS: outside},
		{ID: "rc-e-inside", FromMember: "mira", Status: "expired", CreatedTS: 3, ExpiredTS: inside},
		{ID: "rc-e-newest", FromMember: "kip", Status: "expired", CreatedTS: 1, ExpiredTS: now - 10},
		{ID: "rc-e-outside", FromMember: "kip", Status: "expired", CreatedTS: 4, ExpiredTS: outside},
	} {
		c.Kind = "decision"
		if err := d.PutReplyCard(c); err != nil {
			t.Fatalf("PutReplyCard(%q): %v", c.ID, err)
		}
	}
}

func TestReplyCardPanesAroundTheRecentWindow(t *testing.T) {
	_, h, d, owner := newAPITestServer(t)
	apiTestPutCardsAroundTheRecentWindow(t, d)

	for query, want := range map[string][]string{
		"":                                {"rc-w-old", "rc-w-new"},
		"?status=waiting&opened_by=kip":   {"rc-w-old"},
		"?status=answered":                {"rc-a-newest", "rc-a-middle", "rc-a-inside"},
		"?status=answered&opened_by=mira": {"rc-a-middle", "rc-a-inside"},
		"?status=answered&limit=1":        {"rc-a-newest"},
		"?status=expired":                 {"rc-e-newest", "rc-e-inside"},
		"?status=expired&opened_by=mira":  {"rc-e-inside"},
	} {
		t.Run("pane "+query, func(t *testing.T) {
			got := []string{}
			for _, row := range apiTestReplyCardPane(t, h, owner, query) {
				got = append(got, row.(map[string]any)["id"].(string))
			}
			if !reflect.DeepEqual(got, want) {
				t.Fatalf("pane = %v, want %v", got, want)
			}
		})
	}

	t.Run("the count matches the panes", func(t *testing.T) {
		status, data := apiJSON(t, h, "GET", "/api/reply-cards/count", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"waiting": 2, "answered": 3, "expired": 2, "waiting_next_change_ts": nil})
	})
}

func TestValidateReplyCardOptions(t *testing.T) {
	pick := true
	optionSet := func(n int) []ReplyCardOptionDTO {
		options := make([]ReplyCardOptionDTO, n)
		for i := range options {
			options[i].Text = "option"
		}
		return options
	}
	t.Run("valid option text is trimmed and its recommendation flag is preserved", func(t *testing.T) {
		got, problem := validateReplyCardOptions([]ReplyCardOptionDTO{
			{Text: "  ship  ", AiPick: &pick},
			{Text: "hold"},
		}, "single")
		if problem != "" {
			t.Fatalf("validateReplyCardOptions(valid) problem = %q", problem)
		}
		want := []ReplyCardOption{{Text: "ship", AIPick: true}, {Text: "hold"}}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("validateReplyCardOptions(valid) = %#v, want %#v", got, want)
		}
	})

	cases := []struct {
		name    string
		options []ReplyCardOptionDTO
		mode    string
		want    string
	}{
		{name: "empty", want: "options must carry at least one choice"},
		{name: "single cap", options: optionSet(5), mode: "single", want: "a single-select card may carry at most 4 options"},
		{name: "multi cap", options: optionSet(21), mode: "multi", want: "a multi-select card may carry at most 20 options"},
		{name: "blank", options: []ReplyCardOptionDTO{{Text: "  "}}, mode: "single", want: "options must not be blank"},
		{name: "two single recommendations", options: []ReplyCardOptionDTO{{Text: "one", AiPick: &pick}, {Text: "two", AiPick: &pick}}, mode: "single", want: "a single-select card may mark at most one option ai_pick"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, problem := validateReplyCardOptions(tc.options, tc.mode)
			if problem != tc.want {
				t.Fatalf("validateReplyCardOptions problem = %q, want %q", problem, tc.want)
			}
		})
	}
}

func TestNormalizeAnswerOptionIdxs(t *testing.T) {
	t.Run("duplicate and unordered indices are stored once in ascending order", func(t *testing.T) {
		got := normalizeAnswerOptionIdxs([]int{2, 0, 2, -1, 0})
		want := []int{-1, 0, 2}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("normalizeAnswerOptionIdxs = %#v, want %#v", got, want)
		}
	})
	t.Run("an empty index list is represented as nil", func(t *testing.T) {
		if got := normalizeAnswerOptionIdxs([]int{}); got != nil {
			t.Fatalf("normalizeAnswerOptionIdxs(empty) = %#v, want nil", got)
		}
	})
	t.Run("a nil index list remains nil", func(t *testing.T) {
		if got := normalizeAnswerOptionIdxs(nil); got != nil {
			t.Fatalf("normalizeAnswerOptionIdxs(nil) = %#v, want nil", got)
		}
	})
}

func TestOpenReplyCard(t *testing.T) {
	t.Run("a valid ask stores its card and companion message and publishes both deltas", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")
		initiator := apiTestListen(t, api, "mira")
		wantPushed := apiTestWebPushSink(t, api)
		pick := true
		body := "full question body"
		card, problem, err := api.openReplyCard("mira", ReplyCardCreateDTO{
			Kind:    ReplyCardCreateDTOKind("decision"),
			Summary: "ship this",
			Body:    &body,
			Options: []ReplyCardOptionDTO{{Text: "ship", AiPick: &pick}, {Text: "hold"}},
		}, nil, nil, nil, "mira")
		if err != nil || problem != "" {
			t.Fatalf("openReplyCard = card:%#v problem:%q err:%v", card, problem, err)
		}
		if card == nil {
			t.Fatal("openReplyCard returned nil card")
		}
		if card.ID == "" || card.ChatMessageID == "" || card.CreatedTS <= 0 || card.FromMember != "mira" ||
			card.Kind != "decision" || card.Summary != "ship this" || card.Body != "full question body" ||
			card.SelectMode != "single" || card.Status != "waiting" {
			t.Fatalf("opened card = %#v", card)
		}

		stored, err := d.GetReplyCard(card.ID)
		if err != nil || stored == nil {
			t.Fatalf("GetReplyCard: %#v, %v", stored, err)
		}
		if stored.ID != card.ID || stored.FromMember != "mira" || stored.Kind != "decision" ||
			stored.Summary != "ship this" || stored.Body != "full question body" ||
			!reflect.DeepEqual(stored.Options, []ReplyCardOption{{Text: "ship", AIPick: true}, {Text: "hold"}}) ||
			stored.SelectMode != "single" || stored.Status != "waiting" || stored.TaskID != "" || stored.TaskStepID != "" {
			t.Fatalf("stored card = %#v", stored)
		}
		messages, err := d.ListChat()
		if err != nil || len(messages) != 1 {
			t.Fatalf("ListChat = %d messages, err %v", len(messages), err)
		}
		message := messages[0]
		if message.ID != card.ChatMessageID || message.Sender != "mira" || message.Recipient != "owner" ||
			message.Body != "ship this" || !reflect.DeepEqual(message.Meta, map[string]any{"reply_card_id": card.ID}) {
			t.Fatalf("companion message = %#v", message)
		}

		chatFrame := map[string]any{
			"seq": 1, "topic": "chat", "op": "patch",
			"data": map[string]any{
				"entity": "chat", "key": "owner::" + card.ChatMessageID,
				"epoch": 1, "deleted": false,
				"payload": map[string]any{"id": card.ChatMessageID, "from": "mira", "to": "owner"},
			},
			"ts": apiAnyNumber, "trigger": "mira",
		}
		cardFrame := apiTestReplyCardFrame(2, card.ID, "mira", "waiting", "mira")
		dashboard.wantFrames(chatFrame, cardFrame)
		initiator.wantFrames(chatFrame, cardFrame)
		wantPushed(map[string]any{
			"kind": "reply_card", "chat_id": card.ChatMessageID, "reply_card_id": card.ID,
			"title": "OffiCraft: decision needed", "body": "You have a new reply card.", "needs_decision": true,
		})
	})

	t.Run("the owner's notification follows the cockpit language", func(t *testing.T) {
		for _, tc := range []struct{ language, title, body string }{
			{"zh", "OffiCraft：需要你決定", "你有一張新的請示卡。"},
			{"en", "OffiCraft: decision needed", "You have a new reply card."},
		} {
			t.Run(tc.language, func(t *testing.T) {
				api, h, _, owner := newAPITestServer(t)
				if status, data := apiJSON(t, h, "PATCH", "/api/settings", owner, `{"display_language":"`+tc.language+`"}`); status != 200 {
					t.Fatalf("PATCH display_language: %d %v", status, data)
				}
				wantPushed := apiTestWebPushSink(t, api)
				card, problem, err := api.openReplyCard("mira", ReplyCardCreateDTO{
					Kind:    ReplyCardCreateDTOKind("decision"),
					Summary: "ship this",
					Options: []ReplyCardOptionDTO{{Text: "ship"}, {Text: "hold"}},
				}, nil, nil, nil, "mira")
				if err != nil || problem != "" || card == nil {
					t.Fatalf("openReplyCard = card:%#v problem:%q err:%v", card, problem, err)
				}
				wantPushed(map[string]any{
					"kind": "reply_card", "chat_id": card.ChatMessageID, "reply_card_id": card.ID,
					"title": tc.title, "body": tc.body, "needs_decision": true,
				})
			})
		}
	})

	t.Run("a task binding without a step returns the complete structural error", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		_, problem, err := api.openReplyCard("mira", ReplyCardCreateDTO{
			Kind:    ReplyCardCreateDTOKind("decision"),
			Summary: "orphan",
			Options: []ReplyCardOptionDTO{{Text: "yes"}},
		}, &Task{ID: "T-1", Status: TaskStatusInProgress}, nil, nil, "mira")
		want := "refusing to mint a reply card bound to task 'T-1' with no step: a step-less task binding places no waiting_owner hold and orphans the card when the task closes"
		if err == nil || problem != "" || err.Error() != want {
			t.Fatalf("step-less binding = problem:%q err:%v, want %q", problem, err, want)
		}
	})

	// Both halves of the pair the id guards cannot see: their subject is the
	// derived id, so a pointer carrying a blank one reads to them as "nothing
	// was bound". Reached only from inside this package, which is why they are
	// driven here rather than through the endpoint.
	t.Run("a step pointer whose id is blank, with no task, is refused instead of dereferencing the missing task", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		_, problem, err := api.openReplyCard("mira", ReplyCardCreateDTO{
			Kind:    ReplyCardCreateDTOKind("decision"),
			Summary: "orphan",
			Options: []ReplyCardOptionDTO{{Text: "yes"}},
		}, nil, &TaskStep{ID: ""}, nil, "mira")
		want := "refusing to mint a reply card from a half-resolved binding: the task and the step must be resolved together or not at all"
		if err == nil || problem != "" || err.Error() != want {
			t.Fatalf("blank-id step with no task = problem:%q err:%v, want %q", problem, err, want)
		}
	})

	t.Run("a card that both binds a step and names a task without one is refused", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		_, problem, err := api.openReplyCard("mira", ReplyCardCreateDTO{
			Kind:    ReplyCardCreateDTOKind("decision"),
			Summary: "both",
			Options: []ReplyCardOptionDTO{{Text: "yes"}},
		}, &Task{ID: "T-1", Status: TaskStatusInProgress}, &TaskStep{ID: "ts-1"}, &Task{ID: "T-1"}, "mira")
		want := "refusing to mint a reply card that both binds a step and names a task without one"
		if err == nil || problem != "" || err.Error() != want {
			t.Fatalf("bind and about = problem:%q err:%v, want %q", problem, err, want)
		}
	})

	t.Run("a card about a task whose id is blank is refused", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		_, problem, err := api.openReplyCard("mira", ReplyCardCreateDTO{
			Kind:    ReplyCardCreateDTOKind("decision"),
			Summary: "blank",
			Options: []ReplyCardOptionDTO{{Text: "yes"}},
		}, nil, nil, &Task{ID: ""}, "mira")
		want := "refusing to mint a reply card about a task with a blank id"
		if err == nil || problem != "" || err.Error() != want {
			t.Fatalf("blank about = problem:%q err:%v, want %q", problem, err, want)
		}
	})

	t.Run("a task pointer whose id is blank, with no step, is refused instead of minting an unbound card", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		_, problem, err := api.openReplyCard("mira", ReplyCardCreateDTO{
			Kind:    ReplyCardCreateDTOKind("decision"),
			Summary: "orphan",
			Options: []ReplyCardOptionDTO{{Text: "yes"}},
		}, &Task{ID: "", Status: TaskStatusInProgress}, nil, nil, "mira")
		want := "refusing to mint a reply card from a half-resolved binding: the task and the step must be resolved together or not at all"
		if err == nil || problem != "" || err.Error() != want {
			t.Fatalf("blank-id task with no step = problem:%q err:%v, want %q", problem, err, want)
		}
	})
}

func TestReplyCardDTOOf(t *testing.T) {
	t.Run("an unbound waiting card is projected with the complete full-card shape", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		card := ReplyCard{
			ID: "rc-1", FromMember: "mira", Kind: "decision",
			Summary: "ask", Body: "body", Options: []ReplyCardOption{{Text: "yes"}},
			Status: "waiting", CreatedTS: 12, ChatMessageID: "c-1",
		}
		got, err := api.replyCardDTOOf(card)
		if err != nil {
			t.Fatalf("replyCardDTOOf(unbound): %v", err)
		}
		want := replyCardDTO{
			ID: "rc-1", From: "mira", Kind: "decision", Summary: "ask", Body: "body",
			Options: []ReplyCardOption{{Text: "yes"}}, SelectMode: "single", Status: "waiting", CreatedTS: 12,
			Attachments: []chatAttachmentDTO{}, ChatMessageID: "c-1",
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("unbound dto = %#v, want %#v", got, want)
		}
	})

	t.Run("a task-bound waiting card carries the task id, type, title, priority and due date", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		task := dalTestTask("T-1")
		if err := d.PutTask(task); err != nil {
			t.Fatalf("PutTask: %v", err)
		}
		card := ReplyCard{
			ID: "rc-1", FromMember: "mira", Kind: "decision",
			Summary: "ask", Body: "body", Options: []ReplyCardOption{{Text: "yes"}},
			Status: "waiting", CreatedTS: 12, ChatMessageID: "c-1", TaskID: "T-1", TaskStepID: "ts-1",
		}
		got, err := api.replyCardDTOOf(card)
		if err != nil {
			t.Fatalf("replyCardDTOOf(bound): %v", err)
		}
		want := replyCardDTO{
			ID: "rc-1", From: "mira", Kind: "decision", Summary: "ask", Body: "body",
			Options: []ReplyCardOption{{Text: "yes"}}, SelectMode: "single", Status: "waiting", CreatedTS: 12,
			Attachments: []chatAttachmentDTO{}, ChatMessageID: "c-1",
			Task: &taskRefDTO{
				ID: "T-1", TypeKey: "type-alpha", Title: "reconcile the yard ledger", Status: TaskStatusInProgress, Priority: "high",
				DueTS: floatPtr(1700000006), DueSoonLeadMinutes: apiTestIntPtr(4),
			},
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("bound dto = %#v, want %#v", got, want)
		}
	})
}

func TestWriteReplyCard(t *testing.T) {
	t.Run("a waiting action card is encoded with every full-card field", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		rec := httptest.NewRecorder()
		api.writeReplyCard(rec, ReplyCard{
			ID: "rc-1", FromMember: "mira", Kind: "action",
			Summary: "do it", Body: "details", Options: []ReplyCardOption{{Text: "yes", AIPick: true}},
			SelectMode: "multi", Status: "waiting", CreatedTS: 12, ChatMessageID: "c-1",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("writeReplyCard status = %d, want 200", rec.Code)
		}
		apiWantBody(t, apiTestDecodeJSONBody(t, rec), map[string]any{
			"id": "rc-1", "from": "mira", "kind": "action", "summary": "do it", "body": "details",
			"options":     []any{map[string]any{"text": "yes", "ai_pick": true}},
			"select_mode": "multi", "status": "waiting", "created_ts": 12,
			"attachments": []any{}, "answered_ts": nil, "expired_ts": nil,
			"chat_message_id": "c-1", "answer": nil, "task": nil, "task_executor": "",
			"snoozed_until_ts": nil,
		})
	})
}

func TestWriteReplyCardCreateReceipt(t *testing.T) {
	t.Run("a create receipt reports only the minted ids, timestamp, landed attachments and the hold note", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		rec := httptest.NewRecorder()
		api.writeReplyCardCreateReceipt(rec, ReplyCard{
			ID: "rc-1", ChatMessageID: "c-1", CreatedTS: 12,
		}, "the task will not wait")
		if rec.Code != http.StatusOK {
			t.Fatalf("writeReplyCardCreateReceipt status = %d, want 200", rec.Code)
		}
		apiWantBody(t, apiTestDecodeJSONBody(t, rec), map[string]any{
			"id": "rc-1", "chat_message_id": "c-1", "created_ts": 12, "attachments": []any{},
			"hold_note": "the task will not wait",
		})
	})
}

func TestWriteReplyCardTransitionReceipt(t *testing.T) {
	t.Run("an answered transition reports its normalized answer and released step", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		rec := httptest.NewRecorder()
		api.writeReplyCardTransitionReceipt(rec, ReplyCard{
			ID: "rc-1", Status: "answered", AnsweredTS: 14,
			AnswerOptionIdxs: []int{0, 2}, AnswerText: "approved", AnswerReplyExcerpt: "route B",
			TaskID: "T-1", TaskStepID: "ts-1",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("answered receipt status = %d, want 200", rec.Code)
		}
		apiWantBody(t, apiTestDecodeJSONBody(t, rec), map[string]any{
			"id": "rc-1", "status": "answered", "answered_ts": 14, "expired_ts": nil,
			"answer": map[string]any{
				"option_idxs": []any{0, 2}, "text": "approved", "reply_excerpt": "route B",
				"attachments": []any{},
			},
			"task_id": "T-1", "step_id": "ts-1",
		})
	})

	t.Run("an expired transition reports the expiry and no answer", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		rec := httptest.NewRecorder()
		api.writeReplyCardTransitionReceipt(rec, ReplyCard{
			ID: "rc-2", Status: "expired", ExpiredTS: 15,
			TaskID: "T-2", TaskStepID: "ts-2",
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("expired receipt status = %d, want 200", rec.Code)
		}
		apiWantBody(t, apiTestDecodeJSONBody(t, rec), map[string]any{
			"id": "rc-2", "status": "expired", "answered_ts": nil, "expired_ts": 15,
			"answer": nil, "task_id": "T-2", "step_id": "ts-2",
		})
	})
}

func TestHandleCreateReplyCardApiReplyCardsPost(t *testing.T) {
	t.Run("an unbound card answers 200 with a receipt, fans the chat and reply_card deltas, and hands push the decision notification", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, "mira")
		bystander := apiTestListen(t, api, "kip")
		wantPushed := apiTestWebPushSink(t, api)

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨",`+
				`"options":[{"text":"出","ai_pick":true},{"text":"不出"}],"linked_task":null}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":              apiAnyString,
			"chat_message_id": apiAnyString,
			"created_ts":      apiAnyNumber,
			"attachments":     []any{},
			"hold_note":       "",
		})
		cardID, _ := data["id"].(string)
		messageID, _ := data["chat_message_id"].(string)

		chatFrame := map[string]any{
			"seq":   1,
			"topic": "chat",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "chat",
				"key":     "owner::" + messageID,
				"epoch":   1,
				"deleted": false,
				"payload": map[string]any{"id": messageID, "from": "mira", "to": "owner"},
			},
			"ts":      apiAnyNumber,
			"trigger": "mira",
		}
		cardFrame := map[string]any{
			"seq":   2,
			"topic": "reply_card",
			"op":    "patch",
			"data": map[string]any{
				"entity":  "reply_card",
				"key":     "owner::" + cardID,
				"epoch":   2,
				"deleted": false,
				"payload": map[string]any{"id": cardID, "from": "mira", "status": "waiting", "task_executor": ""},
			},
			"ts":      apiAnyNumber,
			"trigger": "mira",
		}
		dashboard.wantFrames(chatFrame, cardFrame)
		asker.wantFrames(chatFrame, cardFrame)
		bystander.wantFrames()
		wantPushed(map[string]any{
			"kind":           "reply_card",
			"chat_id":        messageID,
			"reply_card_id":  cardID,
			"title":          "OffiCraft: decision needed",
			"body":           "You have a new reply card.",
			"needs_decision": true,
		})
	})
	t.Run("an omitted linked_task answers 400 naming both legal shapes and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")
		wantPushed := apiTestWebPushSink(t, api)

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}]}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"linked_task is required and has no default — say whether this ask is about a task. "+
				"Two legal shapes: send linked_task=null if it is NOT about a task (a plain unbound ask), "+
				"or linked_task={\"task_id\": \"t-...\", \"step_id\": \"ts-...\"} to bind the ask to the "+
				"step it is about, which then holds in waiting_owner until you are answered. The server does "+
				"not infer a binding from the work you hold: a guess that missed used to open a card with no "+
				"waiting_owner hold and tell you nothing.")
		dashboard.wantFrames()
		wantPushed()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a linked_task naming a task but no step answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")
		wantPushed := apiTestWebPushSink(t, api)

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":{"task_id":"T-1","step_id":""}}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"linked_task.step_id is required: a card bound to a task but to no step places no waiting_owner hold, "+
				"so the task would finish underneath your question and the owner's answer would then be "+
				"rejected for good. Send linked_task={\"task_id\": \"t-...\", \"step_id\": \"ts-...\"} "+
				"naming the step you are on, or linked_task=null if this ask is not about a task.")
		dashboard.wantFrames()
		wantPushed()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a linked_task naming a step but no task answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":{"task_id":"","step_id":"ts-1"}}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"linked_task.task_id is required: name the task the step belongs to, or send linked_task=null "+
				"if this ask is not about a task.")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a linked_task naming a task nobody created answers 404 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":{"task_id":"T-9","step_id":"ts-1"}}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "task 'T-9' not found")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a non-executor binding a step answers 403 pointing at about_task_id, opens no card and holds nothing", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		_, steps := apiTestTwoStepTask(t, api, h, owner)
		intruder := apiTestAgentToken(t, api, "joey", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", intruder,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],`+
				`"linked_task":{"task_id":"T-1","step_id":"`+steps[0]+`"}}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden",
			"caller is not the task's executor — only the task's executor can make one of its steps "+
				"wait on a card. To tell the owner which task this ask is about without holding a step, "+
				"send linked_task=null with about_task_id.")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
		apiTestWantStepStatuses(t, d, "T-1", StepStatusInProgress, StepStatusPending)
	})

	t.Run("about_task_id with linked_task null opens a card under that task that holds no step, and hold_note names who is told", func(t *testing.T) {
		const holdNote = "This card is about task 'T-1' but holds none of its steps, so that task keeps running and " +
			"will NOT wait for this answer. When the owner answers, whoever executes the task at that moment " +
			"is told as well as you"
		cases := []struct {
			name, asker, wantNote string
			executor              bool
		}{
			{"asked by another member", "joey", holdNote + " (right now 'kip').", true},
			{"asked by the executor itself", "kip", holdNote + " (right now that is you).", true},
			{"about a task with no executor", "joey", holdNote + " (nobody executes it right now).", false},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				api, h, d, owner := newAPITestServer(t)
				if tc.executor {
					apiTestTwoStepTask(t, api, h, owner)
				} else {
					unassigned := dalTestTask("T-1")
					unassigned.ExecutorID, unassigned.Lock, unassigned.ReassignedFrom = "", "", ""
					if err := d.PutTask(unassigned); err != nil {
						t.Fatalf("PutTask: %v", err)
					}
				}
				asker := apiTestAgentToken(t, api, tc.asker, "")
				before, err := d.GetTask("T-1")
				if err != nil {
					t.Fatalf("GetTask: %v", err)
				}

				status, data := apiJSON(t, h, "POST", "/api/reply-cards", asker,
					`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],`+
						`"linked_task":null,"about_task_id":" T-1 "}`)
				if status != 200 {
					t.Fatalf("want 200, got %d (%v)", status, data)
				}
				apiWantBody(t, data, map[string]any{
					"id":              apiAnyString,
					"chat_message_id": apiAnyString,
					"created_ts":      apiAnyNumber,
					"attachments":     []any{},
					"hold_note":       tc.wantNote,
				})
				cardID, _ := data["id"].(string)
				stored, err := d.GetReplyCard(cardID)
				if err != nil || stored == nil {
					t.Fatalf("GetReplyCard: %#v, %v", stored, err)
				}
				if stored.TaskID != "T-1" || stored.TaskStepID != "" || stored.Status != replyCardStatusWaiting {
					t.Fatalf("stored card task=%q step=%q status=%q, want T-1 / \"\" / waiting",
						stored.TaskID, stored.TaskStepID, stored.Status)
				}
				after, err := d.GetTask("T-1")
				if err != nil {
					t.Fatalf("GetTask: %v", err)
				}
				if after.Status != before.Status || after.UpdatedTS != before.UpdatedTS {
					t.Fatalf("task moved: status %q→%q updated_ts %v→%v",
						before.Status, after.Status, before.UpdatedTS, after.UpdatedTS)
				}
				if tc.executor {
					apiTestWantStepStatuses(t, d, "T-1", StepStatusInProgress, StepStatusPending)
				}
			})
		}
	})

	t.Run("a card about another member's task fans its create delta to that task's executor and names the predecessor under a reassign hold", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiTestTwoStepTask(t, api, h, owner)
		if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/reassign", owner,
			`{"target":{"kind":"staff","member_id":"mira"}}`); status != 200 {
			t.Fatalf("reassign: %d %v", status, data)
		}
		asker := apiTestAgentToken(t, api, "joey", "")
		predecessor := apiTestListen(t, api, "kip")
		successor := apiTestListen(t, api, "mira")
		author := apiTestListen(t, api, "joey")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", asker,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":null,"about_task_id":"T-1"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantValue(t, "hold_note", data["hold_note"],
			"This card is about task 'T-1' but holds none of its steps, so that task keeps running and "+
				"will NOT wait for this answer. When the owner answers, whoever executes the task at that moment "+
				"is told as well as you (right now 'kip').")
		cardID, _ := data["id"].(string)
		frame := apiTestAboutCardFrame(cardID, "joey", "waiting", "joey", "kip")
		predecessor.wantFrames(frame)
		successor.wantFrames()
		author.wantFrames(map[string]any{
			"seq": apiAnyNumber, "topic": "chat", "op": "patch",
			"data": map[string]any{
				"entity": "chat", "key": apiAnyString, "epoch": apiAnyNumber, "deleted": false,
				"payload": map[string]any{"id": apiAnyString, "from": "joey", "to": "owner"},
			},
			"ts": apiAnyNumber, "trigger": "joey",
		}, frame)
	})

	t.Run("binding a card to the step that waits on the outside world answers 409 and leaves the wait in place", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		executor, steps := apiTestTwoStepTask(t, api, h, owner)
		apiJSON(t, h, "POST", "/api/tasks/T-1/steps/"+steps[0]+"/status", executor,
			`{"status":"waiting_external","waiting_reason":"CI"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", executor,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],`+
				`"linked_task":{"task_id":"T-1","step_id":"`+steps[0]+`"}}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"step '"+steps[0]+"' is waiting on the outside world (waiting_external) — binding a card to it "+
				"would drop that wait; bind the card to a step that is not waiting")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
		apiTestWantStepStatuses(t, d, "T-1", StepStatusWaitingExternal, StepStatusPending)
		stored, err := d.ListTaskSteps("T-1")
		if err != nil || stored[0].WaitingReason != "CI" {
			t.Fatalf("step 0 waiting_reason = %q (%v), want CI", stored[0].WaitingReason, err)
		}
	})

	t.Run("a task that has not started or is ready to close still refuses a bound card with 409", func(t *testing.T) {
		cases := []struct {
			name, wantStatus string
			prepare          func(t *testing.T, h http.Handler, executor string, steps []string)
		}{
			{"not_started", "not_started", nil},
			{"ready_for_done", "ready_for_done", func(t *testing.T, h http.Handler, executor string, steps []string) {
				apiJSON(t, h, "POST", "/api/tasks/T-1/steps/"+steps[0]+"/status", executor, `{"status":"done"}`)
				apiJSON(t, h, "POST", "/api/tasks/T-1/steps/"+steps[1]+"/status", executor, `{"status":"in_progress"}`)
				apiJSON(t, h, "POST", "/api/tasks/T-1/steps/"+steps[1]+"/status", executor, `{"status":"done"}`)
			}},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				api, h, d, owner := newAPITestServer(t)
				var executor string
				var steps []string
				if tc.prepare == nil {
					apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship it","executor_member_id":"kip"}`)
					executor = apiTestAgentToken(t, api, "kip", "")
					apiJSON(t, h, "POST", "/api/tasks/T-1/plan", executor,
						`{"steps":[{"name":"Draft","dod":"a draft exists"},{"name":"Review","dod":"a review is signed off"}]}`)
					planned, err := d.ListTaskSteps("T-1")
					if err != nil || len(planned) != 2 {
						t.Fatalf("ListTaskSteps: %d, %v", len(planned), err)
					}
					steps = []string{planned[0].ID, planned[1].ID}
				} else {
					executor, steps = apiTestTwoStepTask(t, api, h, owner)
					tc.prepare(t, h, executor, steps)
				}
				task, err := d.GetTask("T-1")
				if err != nil || task.Status != tc.wantStatus {
					t.Fatalf("precondition: task = %#v, %v, want %s", task, err, tc.wantStatus)
				}
				dashboard := apiTestListen(t, api, "")

				status, data := apiJSON(t, h, "POST", "/api/reply-cards", executor,
					`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],`+
						`"linked_task":{"task_id":"T-1","step_id":"`+steps[1]+`"}}`)
				if status != 409 {
					t.Fatalf("want 409, got %d (%v)", status, data)
				}
				apiWantError(t, data, "conflict",
					"a card can only bind to an in_progress, waiting_owner or waiting_external task (is "+tc.wantStatus+")")
				dashboard.wantFrames()
				apiTestWantNoReplyCards(t, h, owner)
			})
		}
	})

	t.Run("about_task_id naming a task nobody created answers 404 before the body is judged, and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "joey", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"   ","options":[{"text":"走 A"}],"linked_task":null,"about_task_id":"T-9"}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "task 'T-9' not found")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("about_task_id naming a closed task answers 409 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiTestTwoStepTask(t, api, h, owner)
		if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/mark-terminated", owner, `{}`); status != 200 {
			t.Fatalf("terminate: %d %v", status, data)
		}
		agent := apiTestAgentToken(t, api, "joey", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":null,"about_task_id":"T-1"}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"task 'T-1' is already closed (terminated) — a card about a closed task can no longer be answered")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("about_task_id naming another task than the binding answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		executor, steps := apiTestTwoStepTask(t, api, h, owner)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", executor,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],`+
				`"linked_task":{"task_id":"T-1","step_id":"`+steps[0]+`"},"about_task_id":"T-2"}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"about_task_id must name the same task as linked_task: the binding already says which task "+
				"this ask is about. Drop about_task_id, or send linked_task=null to name a task without "+
				"holding a step.")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a binding next to an about_task_id naming the same task holds the step and carries no hold_note", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		executor, steps := apiTestTwoStepTask(t, api, h, owner)

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", executor,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],`+
				`"linked_task":{"task_id":"T-1","step_id":"`+steps[0]+`"},"about_task_id":"T-1"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":              apiAnyString,
			"chat_message_id": apiAnyString,
			"created_ts":      apiAnyNumber,
			"attachments":     []any{},
			"hold_note":       "",
		})
		apiTestWantStepStatuses(t, d, "T-1", StepStatusWaitingOwner, StepStatusPending)
	})

	t.Run("a task whose other step waits on the outside world still takes a bound card, and that step holds", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		executor, steps := apiTestTwoStepTask(t, api, h, owner)
		apiJSON(t, h, "POST", "/api/tasks/T-1/steps/"+steps[0]+"/status", executor,
			`{"status":"waiting_external","waiting_reason":"CI"}`)
		apiJSON(t, h, "POST", "/api/tasks/T-1/steps/"+steps[1]+"/status", executor, `{"status":"in_progress"}`)
		task, err := d.GetTask("T-1")
		if err != nil || task.Status != TaskStatusWaitingExternal {
			t.Fatalf("precondition: task = %#v, %v, want waiting_external", task, err)
		}

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", executor,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],`+
				`"linked_task":{"task_id":"T-1","step_id":"`+steps[1]+`"}}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiTestWantStepStatuses(t, d, "T-1", StepStatusWaitingExternal, StepStatusWaitingOwner)
		task, err = d.GetTask("T-1")
		if err != nil || task.Status != TaskStatusWaitingOwner {
			t.Fatalf("task = %#v, %v, want waiting_owner", task, err)
		}
	})

	t.Run("a kind outside the closed set answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"poll","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":null}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "kind must be 'decision' or 'action' or 'secret'")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a blank summary answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"   ","options":[{"text":"出"}],"linked_task":null}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "summary must not be blank")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a select_mode outside single and multi answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","select_mode":"many","options":[{"text":"出"}],"linked_task":null}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "select_mode must be 'single' or 'multi'")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a card carrying no option at all answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","options":[],"linked_task":null}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "options must carry at least one choice")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a fifth option on a single-select card answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"甲"},{"text":"乙"},{"text":"丙"},{"text":"丁"},{"text":"戊"}],"linked_task":null}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "a single-select card may carry at most 4 options")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a second ai_pick on a single-select card answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出","ai_pick":true},{"text":"不出","ai_pick":true}],"linked_task":null}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "a single-select card may mark at most one option ai_pick")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a blank option text answers 400 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"  "}],"linked_task":null}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "options must not be blank")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a value of the wrong JSON kind answers 422 naming the field and opens no card", func(t *testing.T) {
		for _, tc := range []struct{ body, message string }{
			{`{"kind":"decision","summary":"s","options":[{"text":"出"}],"linked_task":"null"}`,
				`invalid request body: field "linked_task" received a string, but it must be an object or null. ` +
					`Send the JSON value itself, not a quoted string.`},
			{`{"kind":"decision","summary":"s","options":"[{\"text\":\"出\"}]","linked_task":null}`,
				`invalid request body: field "options" received a string, but it must be an array. ` +
					`Send the JSON value itself, not a quoted string.`},
			{`{"kind":"decision","summary":"s","options":[{"text":"出","ai_pick":"yes"}],"linked_task":null}`,
				`invalid request body: field "options[0].ai_pick" received a string, but it must be a boolean or null. ` +
					`Send the JSON value itself, not a quoted string.`},
		} {
			api, h, _, owner := newAPITestServer(t)
			agent := apiTestAgentToken(t, api, "mira", "")
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent, tc.body)
			if status != 422 {
				t.Fatalf("%s: want 422, got %d (%v)", tc.body, status, data)
			}
			apiWantError(t, data, "validation_error", tc.message)
			dashboard.wantFrames()
			apiTestWantNoReplyCards(t, h, owner)
		}
	})

	t.Run("a summary sent as the text null is stored as that text", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"null","options":[{"text":"出"}],"linked_task":null}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		cardID, _ := data["id"].(string)
		status, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		if status != 200 {
			t.Fatalf("read back: want 200, got %d (%v)", status, card)
		}
		apiWantValue(t, "summary", card["summary"], "null")
	})

	t.Run("an omitted summary key answers 422 and opens no card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, "mira", "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","options":[{"text":"出"}],"linked_task":null}`)
		if status != 422 {
			t.Fatalf("want 422, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "field required: summary")
		dashboard.wantFrames()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")
		wantPushed := apiTestWebPushSink(t, api)

		status, data := apiJSON(t, h, "POST", "/api/reply-cards", "",
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":null}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		wantPushed()
		apiTestWantNoReplyCards(t, h, owner)
	})

	t.Run("a storage fault on a task-bound ask answers 500, opens no card, places no hold and announces nothing", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiJSON(t, h, "POST", "/api/tasks", owner, `{"title":"Ship it","executor_member_id":"kip"}`)
		agent := apiTestAgentToken(t, api, "kip", "")
		apiJSON(t, h, "POST", "/api/tasks/T-1/plan", agent,
			`{"steps":[{"name":"Draft","dod":"a draft exists"}]}`)
		steps, err := d.ListTaskSteps("T-1")
		if err != nil {
			t.Fatalf("ListTaskSteps: %v", err)
		}
		apiJSON(t, h, "POST", "/api/tasks/T-1/steps/"+steps[0].ID+"/status", agent, `{"status":"in_progress"}`)
		dashboard := apiTestListen(t, api, "")
		executor := apiTestListen(t, api, "kip")
		wantPushed := apiTestWebPushSink(t, api)
		// Only the WRITE pool: the reads on the way in (task, step, plan) go through
		// the read pool, so the request still reaches the one transaction this case
		// is about and fails there rather than at the door.
		if err := d.wdb.Close(); err != nil {
			t.Fatalf("close write pool: %v", err)
		}
		var probe any
		probeErr := d.wdb.QueryRow("SELECT 1").Scan(&probe)
		if probeErr == nil {
			t.Fatal("closed write pool unexpectedly accepted a query")
		}
		status, data := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"ship this","options":[{"text":"yes"}],`+
				`"linked_task":{"task_id":"T-1","step_id":"`+steps[0].ID+`"}}`)
		if status != 500 {
			t.Fatalf("want 500, got %d (%v)", status, data)
		}
		// The storage error reaches the caller verbatim. That is this site's
		// shared internalError helper, unchanged by this package and identical on
		// main — T-252 replaced it with a fixed message on the PUBLIC webhook inlet
		// only. Recorded here as what the endpoint really answers, not as a shape
		// anyone signed off; a fix would make this line the one that goes red.
		apiWantError(t, data, "internal_error", "internal error: sql: database is closed")
		// 🔴 The three announcement assertions are what this case exists for. Move the
		// deltas or the push back above the commit and they are the only thing that
		// goes red — that ordering is the shape that put a card in the owner's stream
		// which the database never held, and the asker was told it had failed.
		dashboard.wantFrames()
		executor.wantFrames()
		wantPushed()
		apiTestWantNoReplyCards(t, h, owner)
		stored, err := d.ListTaskSteps("T-1")
		if err != nil {
			t.Fatalf("ListTaskSteps after the fault: %v", err)
		}
		if stored[0].Status != StepStatusInProgress {
			t.Fatalf("step status = %q, want %q", stored[0].Status, StepStatusInProgress)
		}
		if stored[0].ReplyCardID != "" {
			t.Fatalf("step reply_card_id = %q, want empty", stored[0].ReplyCardID)
		}
		task, err := d.GetTask("T-1")
		if err != nil {
			t.Fatalf("GetTask after the fault: %v", err)
		}
		if task.Status != TaskStatusInProgress {
			t.Fatalf("task status = %q, want %q", task.Status, TaskStatusInProgress)
		}
	})
}

// apiTestTwoStepTask creates T-1 executed by kip with steps [in_progress,
// pending] and returns kip's token and the step ids.
func apiTestTwoStepTask(t *testing.T, api *apiServer, h http.Handler, owner string) (string, []string) {
	t.Helper()
	if status, data := apiJSON(t, h, "POST", "/api/tasks", owner,
		`{"title":"Ship it","executor_member_id":"kip"}`); status != 200 {
		t.Fatalf("create task: %d %v", status, data)
	}
	executor := apiTestAgentToken(t, api, "kip", "")
	if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/plan", executor,
		`{"steps":[{"name":"Draft","dod":"a draft exists"},{"name":"Review","dod":"a review is signed off"}]}`); status != 200 {
		t.Fatalf("plan: %d %v", status, data)
	}
	steps, err := api.dal.ListTaskSteps("T-1")
	if err != nil || len(steps) != 2 {
		t.Fatalf("ListTaskSteps: %d steps, %v", len(steps), err)
	}
	if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/steps/"+steps[0].ID+"/status", executor,
		`{"status":"in_progress"}`); status != 200 {
		t.Fatalf("start step: %d %v", status, data)
	}
	return executor, []string{steps[0].ID, steps[1].ID}
}

// apiTestAboutCardFrame is the reply_card frame of a card about T-1 whose
// executor is executor, at whatever seq the test has reached.
func apiTestAboutCardFrame(cardID, from, status, trigger, executor string) map[string]any {
	frame := apiTestReplyCardFrame(0, cardID, from, status, trigger)
	frame["seq"] = apiAnyNumber
	data := frame["data"].(map[string]any)
	data["epoch"] = apiAnyNumber
	data["payload"].(map[string]any)["task_executor"] = executor
	return frame
}

func apiTestWantStepStatuses(t *testing.T, d *DAL, taskID string, want ...string) {
	t.Helper()
	steps, err := d.ListTaskSteps(taskID)
	if err != nil {
		t.Fatalf("ListTaskSteps: %v", err)
	}
	got := make([]string, len(steps))
	for i, st := range steps {
		got[i] = st.Status
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("step statuses = %v, want %v", got, want)
	}
}

func apiTestIntPtr(v int) *int { return &v }

func apiTestOpenReplyCard(t *testing.T, h http.Handler, token, body string) string {
	t.Helper()
	status, data := apiJSON(t, h, "POST", "/api/reply-cards", token, body)
	if status != 200 {
		t.Fatalf("open reply card: %d %v", status, data)
	}
	id, _ := data["id"].(string)
	if id == "" {
		t.Fatalf("open reply card must mint an id: %v", data)
	}
	return id
}

func apiTestReplyCardPane(t *testing.T, h http.Handler, token, query string) []any {
	t.Helper()
	rec := apiRequest(t, h, "GET", "/api/reply-cards"+query, token, "")
	if rec.Code != 200 {
		t.Fatalf("list reply cards%s: %d %s", query, rec.Code, rec.Body.String())
	}
	var got []any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatalf("non-JSON body: %s", rec.Body.String())
	}
	return got
}

func apiTestWantNoReplyCards(t *testing.T, h http.Handler, token string) {
	t.Helper()
	apiWantValue(t, "waiting pane", any(apiTestReplyCardPane(t, h, token, "")), any([]any{}))
	_, counts := apiJSON(t, h, "GET", "/api/reply-cards/count", token, "")
	apiWantBody(t, counts, map[string]any{"waiting": 0, "answered": 0, "expired": 0, "waiting_next_change_ts": nil})
}

func apiTestReplyCardFrame(seq int, cardID, from, status, trigger string) map[string]any {
	return map[string]any{
		"seq":   seq,
		"topic": "reply_card",
		"op":    "patch",
		"data": map[string]any{
			"entity":  "reply_card",
			"key":     "owner::" + cardID,
			"epoch":   seq,
			"deleted": false,
			"payload": map[string]any{"id": cardID, "from": from, "status": status, "task_executor": ""},
		},
		"ts":      apiAnyNumber,
		"trigger": trigger,
	}
}

func TestReplyCardListItemOf(t *testing.T) {
	api, _, d, _ := newAPITestServer(t)
	task := dalTestTask("T-1")
	if err := d.PutTask(task); err != nil {
		t.Fatalf("PutTask: %v", err)
	}

	answerText := strings.Repeat("字", replyCardAnswerTextPreview+1)
	excerpt := strings.Repeat("段", replyCardAnswerTextPreview+1)
	answeredAt := 14.0
	got, err := api.replyCardListItemOf(ReplyCard{
		ID: "rc-1", FromMember: "mira", Kind: replyCardKindDecision,
		Summary: "choose a route", Body: "private question body",
		Options: []ReplyCardOption{{Text: "first"}, {Text: "second"}, {Text: "third"}},
		Status:  replyCardStatusAnswered, CreatedTS: 12, AnsweredTS: answeredAt,
		AnswerOptionIdxs: []int{2, 0, 99}, AnswerText: answerText, AnswerReplyExcerpt: excerpt,
		AnswerAttachments: []any{"att-1", "att-2"}, TaskID: task.ID,
	})
	if err != nil {
		t.Fatalf("replyCardListItemOf: %v", err)
	}
	wantText := string([]rune(answerText)[:replyCardAnswerTextPreview]) + "…"
	want := replyCardListItemDTO{
		ID: "rc-1", From: "mira", Kind: replyCardKindDecision,
		Summary: "choose a route", Status: replyCardStatusAnswered, CreatedTS: 12,
		AnsweredTS: &answeredAt,
		Answer: &replyCardAnswerBriefDTO{
			OptionIdxs: []int{2, 0, 99}, Options: []string{"third", "first"},
			Text: wantText, Attachments: 2,
			ReplyExcerpt: strings.Repeat("段", replyCardAnswerTextPreview) + "…",
		},
		Task: &taskRefDTO{
			ID: "T-1", TypeKey: "type-alpha", Title: "reconcile the yard ledger", Status: TaskStatusInProgress, Priority: "high",
			DueTS: floatPtr(1700000006), DueSoonLeadMinutes: apiTestIntPtr(4),
		},
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("answered list item = %#v, want %#v", got, want)
	}

	if got, err := api.replyCardListItemOf(ReplyCard{
		ID: "rc-waiting", FromMember: "mira", Kind: replyCardKindAction,
		Summary: "still waiting", Status: replyCardStatusWaiting, CreatedTS: 10,
	}); err != nil {
		t.Fatalf("waiting replyCardListItemOf: %v", err)
	} else if got.Answer != nil || got.AnsweredTS != nil || got.ExpiredTS != nil || got.Task != nil {
		t.Fatalf("waiting list item carries terminal fields: %#v", got)
	}

	expiredAt := 15.0
	if got, err := api.replyCardListItemOf(ReplyCard{
		ID: "rc-expired", FromMember: "mira", Kind: replyCardKindAction,
		Summary: "stale ask", Status: replyCardStatusExpired, CreatedTS: 11,
		ExpiredTS: expiredAt, AnswerText: "must not become a digest",
	}); err != nil {
		t.Fatalf("expired replyCardListItemOf: %v", err)
	} else if got.ExpiredTS == nil || *got.ExpiredTS != expiredAt || got.Answer != nil || got.AnsweredTS != nil {
		t.Fatalf("expired list item = %#v", got)
	}
}

func TestReplyCardOptionWording(t *testing.T) {
	card := ReplyCard{
		Options:          []ReplyCardOption{{Text: "first"}, {Text: "second"}, {Text: "third"}},
		AnswerOptionIdxs: []int{2, 0, 99, -1, 0},
	}
	got := replyCardOptionWording(card)
	want := []string{"third", "first", "first"}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("replyCardOptionWording = %#v, want %#v", got, want)
	}
	if got := replyCardOptionWording(ReplyCard{AnswerOptionIdxs: []int{0}}); got == nil || len(got) != 0 {
		t.Fatalf("replyCardOptionWording with no options = %#v, want empty", got)
	}
}

func TestHandleListReplyCardsApiReplyCardsGet(t *testing.T) {
	t.Run("a station holding no card answers an empty waiting pane", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		apiWantValue(t, "waiting pane", any(apiTestReplyCardPane(t, h, owner, "")), any([]any{}))
		dashboard.wantFrames()
	})

	t.Run("a card about a task carries the task and its acting executor on the row and on the card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiTestTwoStepTask(t, api, h, owner)
		asker := apiTestAgentToken(t, api, "joey", "")
		cardID := apiTestOpenReplyCard(t, h, asker,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":null,"about_task_id":"T-1"}`)

		apiWantValue(t, "waiting pane", any(apiTestReplyCardPane(t, h, owner, "")), any([]any{
			map[string]any{
				"id":               cardID,
				"from":             "joey",
				"kind":             "decision",
				"summary":          "出貨路線",
				"status":           "waiting",
				"created_ts":       apiAnyNumber,
				"answered_ts":      nil,
				"expired_ts":       nil,
				"answer":           nil,
				"task":             map[string]any{"id": "T-1", "type_key": "", "title": "Ship it", "status": "in_progress", "priority": "mid", "due_ts": nil, "due_soon_lead_minutes": nil},
				"task_executor":    "kip",
				"snoozed_until_ts": nil,
			},
		}))
		status, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, card)
		}
		apiWantBody(t, card, map[string]any{
			"id":               cardID,
			"from":             "joey",
			"kind":             "decision",
			"summary":          "出貨路線",
			"body":             "",
			"options":          []any{map[string]any{"text": "走 A", "ai_pick": false}},
			"select_mode":      "single",
			"status":           "waiting",
			"created_ts":       apiAnyNumber,
			"attachments":      []any{},
			"answered_ts":      nil,
			"expired_ts":       nil,
			"chat_message_id":  apiAnyString,
			"answer":           nil,
			"task":             map[string]any{"id": "T-1", "type_key": "", "title": "Ship it", "status": "in_progress", "priority": "mid", "due_ts": nil, "due_soon_lead_minutes": nil},
			"task_executor":    "kip",
			"snoozed_until_ts": nil,
		})
	})

	t.Run("the waiting pane leads with the longest-waiting card and carries no body or options", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		first := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","body":"客戶議價","options":[{"text":"漲","ai_pick":true},{"text":"不漲"}],"linked_task":null}`)
		second := apiTestOpenReplyCard(t, h, admin,
			`{"kind":"action","summary":"請批出貨","select_mode":"multi","options":[{"text":"甲"},{"text":"乙"},{"text":"丙"}],"linked_task":null}`)
		dashboard := apiTestListen(t, api, "")

		apiWantValue(t, "waiting pane", any(apiTestReplyCardPane(t, h, owner, "")), any([]any{
			map[string]any{
				"id":               first,
				"from":             apiTestPlainAgentID,
				"kind":             "decision",
				"summary":          "要不要漲價",
				"status":           "waiting",
				"created_ts":       apiAnyNumber,
				"answered_ts":      nil,
				"expired_ts":       nil,
				"answer":           nil,
				"task":             nil,
				"task_executor":    "",
				"snoozed_until_ts": nil,
			},
			map[string]any{
				"id":               second,
				"from":             "mira",
				"kind":             "action",
				"summary":          "請批出貨",
				"status":           "waiting",
				"created_ts":       apiAnyNumber,
				"answered_ts":      nil,
				"expired_ts":       nil,
				"answer":           nil,
				"task":             nil,
				"task_executor":    "",
				"snoozed_until_ts": nil,
			},
		}))
		dashboard.wantFrames()
	})

	t.Run("a positive limit keeps the pane's first rows", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		first := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":null}`)

		apiWantValue(t, "waiting pane", any(apiTestReplyCardPane(t, h, owner, "?limit=1")), any([]any{
			map[string]any{
				"id":               first,
				"from":             apiTestPlainAgentID,
				"kind":             "decision",
				"summary":          "要不要漲價",
				"status":           "waiting",
				"created_ts":       apiAnyNumber,
				"answered_ts":      nil,
				"expired_ts":       nil,
				"answer":           nil,
				"task":             nil,
				"task_executor":    "",
				"snoozed_until_ts": nil,
			},
		}))
	})

	t.Run("opened_by narrows the pane before the limit truncates it", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		second := apiTestOpenReplyCard(t, h, admin,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":null}`)
		third := apiTestOpenReplyCard(t, h, admin,
			`{"kind":"action","summary":"請批退款","options":[{"text":"退"}],"linked_task":null}`)
		apiTestOpenReplyCard(t, h, admin,
			`{"kind":"decision","summary":"要不要加班","options":[{"text":"加"}],"linked_task":null}`)

		apiWantValue(t, "waiting pane",
			any(apiTestReplyCardPane(t, h, owner, "?opened_by=mira&limit=2")), any([]any{
				map[string]any{
					"id":               second,
					"from":             "mira",
					"kind":             "decision",
					"summary":          "要不要出貨",
					"status":           "waiting",
					"created_ts":       apiAnyNumber,
					"answered_ts":      nil,
					"expired_ts":       nil,
					"answer":           nil,
					"task":             nil,
					"task_executor":    "",
					"snoozed_until_ts": nil,
				},
				map[string]any{
					"id":               third,
					"from":             "mira",
					"kind":             "action",
					"summary":          "請批退款",
					"status":           "waiting",
					"created_ts":       apiAnyNumber,
					"answered_ts":      nil,
					"expired_ts":       nil,
					"answer":           nil,
					"task":             nil,
					"task_executor":    "",
					"snoozed_until_ts": nil,
				},
			}))
	})

	t.Run("an empty opened_by is not a filter and the whole pane comes back", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		admin := apiTestAgentToken(t, api, "mira", "")
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		first := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		second := apiTestOpenReplyCard(t, h, admin,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":null}`)

		for _, query := range []string{"?opened_by=", "?opened_by=%20"} {
			apiWantValue(t, "waiting pane "+query,
				any(apiTestReplyCardPane(t, h, owner, query)), any([]any{
					map[string]any{
						"id":               first,
						"from":             apiTestPlainAgentID,
						"kind":             "decision",
						"summary":          "要不要漲價",
						"status":           "waiting",
						"created_ts":       apiAnyNumber,
						"answered_ts":      nil,
						"expired_ts":       nil,
						"answer":           nil,
						"task":             nil,
						"task_executor":    "",
						"snoozed_until_ts": nil,
					},
					map[string]any{
						"id":               second,
						"from":             "mira",
						"kind":             "decision",
						"summary":          "要不要出貨",
						"status":           "waiting",
						"created_ts":       apiAnyNumber,
						"answered_ts":      nil,
						"expired_ts":       nil,
						"answer":           nil,
						"task":             nil,
						"task_executor":    "",
						"snoozed_until_ts": nil,
					},
				}))
		}
	})

	t.Run("an opened_by nobody carries answers an empty pane rather than an error", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)

		apiWantValue(t, "waiting pane",
			any(apiTestReplyCardPane(t, h, owner, "?opened_by=nobody")), any([]any{}))
	})

	t.Run("the answered pane leads with the newest answer and digests every circled option", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		single := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"},{"text":"不漲"}],"linked_task":null}`)
		multi := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"action","summary":"請批出貨","select_mode":"multi","options":[{"text":"甲"},{"text":"乙"},{"text":"丙"}],"linked_task":null}`)
		apiJSON(t, h, "POST", "/api/reply-cards/"+single+"/answer", owner, `{"option_idxs":[0],"text":"就漲"}`)
		apiJSON(t, h, "POST", "/api/reply-cards/"+multi+"/answer", owner, `{"option_idxs":[2,0]}`)

		apiWantValue(t, "answered pane", any(apiTestReplyCardPane(t, h, owner, "?status=answered")), any([]any{
			map[string]any{
				"id":          multi,
				"from":        apiTestPlainAgentID,
				"kind":        "action",
				"summary":     "請批出貨",
				"status":      "answered",
				"created_ts":  apiAnyNumber,
				"answered_ts": apiAnyNumber,
				"expired_ts":  nil,
				"answer": map[string]any{
					"option_idxs": []any{0, 2},
					"options":     []any{"甲", "丙"},
					"text":        "",
					"attachments": 0,
				},
				"task":             nil,
				"task_executor":    "",
				"snoozed_until_ts": nil,
			},
			map[string]any{
				"id":          single,
				"from":        apiTestPlainAgentID,
				"kind":        "decision",
				"summary":     "要不要漲價",
				"status":      "answered",
				"created_ts":  apiAnyNumber,
				"answered_ts": apiAnyNumber,
				"expired_ts":  nil,
				"answer": map[string]any{
					"option_idxs": []any{0},
					"options":     []any{"漲"},
					"text":        "就漲",
					"attachments": 0,
				},
				"task":             nil,
				"task_executor":    "",
				"snoozed_until_ts": nil,
			},
		}))
	})

	t.Run("an answer longer than the preview is truncated on the digest with an ellipsis", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		card := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		apiJSON(t, h, "POST", "/api/reply-cards/"+card+"/answer", owner,
			`{"text":"`+strings.Repeat("字", 201)+`"}`)

		apiWantValue(t, "answered pane", any(apiTestReplyCardPane(t, h, owner, "?status=answered")), any([]any{
			map[string]any{
				"id":          card,
				"from":        apiTestPlainAgentID,
				"kind":        "decision",
				"summary":     "要不要漲價",
				"status":      "answered",
				"created_ts":  apiAnyNumber,
				"answered_ts": apiAnyNumber,
				"expired_ts":  nil,
				"answer": map[string]any{
					"option_idxs": nil,
					"options":     []any{},
					"text":        strings.Repeat("字", 200) + "…",
					"attachments": 0,
				},
				"task":             nil,
				"task_executor":    "",
				"snoozed_until_ts": nil,
			},
		}))
	})

	t.Run("the expired pane carries the retired card keyed off its expiry stamp", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		card := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		apiJSON(t, h, "POST", "/api/reply-cards/"+card+"/expire", agent, `{}`)

		apiWantValue(t, "expired pane", any(apiTestReplyCardPane(t, h, owner, "?status=expired")), any([]any{
			map[string]any{
				"id":               card,
				"from":             apiTestPlainAgentID,
				"kind":             "decision",
				"summary":          "要不要漲價",
				"status":           "expired",
				"created_ts":       apiAnyNumber,
				"answered_ts":      nil,
				"expired_ts":       apiAnyNumber,
				"answer":           nil,
				"task":             nil,
				"task_executor":    "",
				"snoozed_until_ts": nil,
			},
		}))
		apiWantValue(t, "waiting pane", any(apiTestReplyCardPane(t, h, owner, "")), any([]any{}))
	})

	t.Run("a row naming a task carries the task's status, priority and due date as they are now, on the row and on the card", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiTestTwoStepTask(t, api, h, owner)
		asker := apiTestAgentToken(t, api, "joey", "")
		cardID := apiTestOpenReplyCard(t, h, asker,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":null,"about_task_id":"T-1"}`)
		if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/priority", owner, `{"priority":"high"}`); status != 200 {
			t.Fatalf("set priority: %d %v", status, data)
		}
		if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/due", owner,
			`{"due_ts":1790000000,"due_soon_lead_minutes":90}`); status != 200 {
			t.Fatalf("set due: %d %v", status, data)
		}
		wantTask := map[string]any{
			"id": "T-1", "type_key": "", "title": "Ship it", "status": "in_progress",
			"priority": "high", "due_ts": 1790000000, "due_soon_lead_minutes": 90,
		}

		rows := apiTestReplyCardPane(t, h, owner, "")
		if len(rows) != 1 {
			t.Fatalf("waiting pane = %v, want one row", rows)
		}
		apiWantValue(t, "row.task", rows[0].(map[string]any)["task"], any(wantTask))
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.task", card["task"], any(wantTask))

		if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/due", owner, `{"due_ts":null}`); status != 200 {
			t.Fatalf("clear due: %d %v", status, data)
		}
		_, card = apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.task", card["task"], any(map[string]any{
			"id": "T-1", "type_key": "", "title": "Ship it", "status": "in_progress",
			"priority": "high", "due_ts": nil, "due_soon_lead_minutes": nil,
		}))

		if status, data := apiJSON(t, h, "POST", "/api/tasks/T-1/force-done", owner, `{"reason":"shipped"}`); status != 200 {
			t.Fatalf("force done: %d %v", status, data)
		}
		_, card = apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.task.status", card["task"].(map[string]any)["status"], any("done"))
	})

	t.Run("a snoozed card keeps its oldest-first place in the waiting pane with its time, and a limit still cuts after that order", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		first := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		second := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":null}`)
		until := apiTestNow() + 3600
		apiTestSnooze(t, h, owner, first, until)
		row := func(id, summary string, snoozed any) map[string]any {
			return map[string]any{
				"id": id, "from": apiTestPlainAgentID, "kind": "decision", "summary": summary,
				"status": "waiting", "created_ts": apiAnyNumber, "answered_ts": nil, "expired_ts": nil,
				"answer": nil, "task": nil, "task_executor": "", "snoozed_until_ts": snoozed,
			}
		}

		apiWantValue(t, "waiting pane", any(apiTestReplyCardPane(t, h, owner, "")), any([]any{
			row(first, "要不要漲價", until),
			row(second, "要不要出貨", nil),
		}))
		apiWantValue(t, "limited pane", any(apiTestReplyCardPane(t, h, owner, "?limit=1")), any([]any{
			row(first, "要不要漲價", until),
		}))
	})

	t.Run("a snooze the clock has passed reads as none, on the row, the card and the count", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		stored, err := d.GetReplyCard(cardID)
		if err != nil || stored == nil {
			t.Fatalf("GetReplyCard: %v %v", stored, err)
		}
		stored.SnoozedUntilTS = 1700000000
		if err := d.PutReplyCard(*stored); err != nil {
			t.Fatalf("PutReplyCard: %v", err)
		}

		rows := apiTestReplyCardPane(t, h, owner, "")
		if len(rows) != 1 {
			t.Fatalf("waiting pane = %v, want one row", rows)
		}
		apiWantValue(t, "row.snoozed_until_ts", rows[0].(map[string]any)["snoozed_until_ts"], nil)
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.snoozed_until_ts", card["snoozed_until_ts"], nil)
		_, counts := apiJSON(t, h, "GET", "/api/reply-cards/count", owner, "")
		apiWantBody(t, counts, map[string]any{"waiting": 1, "answered": 0, "expired": 0, "waiting_next_change_ts": nil})
	})

	t.Run("a status outside the three panes answers 400", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/reply-cards?status=settled", owner, "")
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "status must be 'waiting', 'answered' or 'expired'")
		dashboard.wantFrames()
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/reply-cards", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})
}

func TestHandleReplyCardCountApiReplyCardsCountGet(t *testing.T) {
	t.Run("a station holding no card answers three zeroes", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/reply-cards/count", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"waiting": 0, "answered": 0, "expired": 0, "waiting_next_change_ts": nil})
		dashboard.wantFrames()
	})

	t.Run("each of the three panes is counted separately", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		answered := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		expired := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":null}`)
		apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"還在等","options":[{"text":"等"}],"linked_task":null}`)
		apiJSON(t, h, "POST", "/api/reply-cards/"+answered+"/answer", owner, `{"option_idxs":[0]}`)
		apiJSON(t, h, "POST", "/api/reply-cards/"+expired+"/expire", agent, `{}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/reply-cards/count", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"waiting": 1, "answered": 1, "expired": 1, "waiting_next_change_ts": nil})
		dashboard.wantFrames()
	})

	t.Run("a snoozed card leaves the waiting count and the earliest snooze end is the next change", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		later := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		sooner := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要出貨","options":[{"text":"出"}],"linked_task":null}`)
		apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"還在等","options":[{"text":"等"}],"linked_task":null}`)
		now := apiTestNow()
		apiTestSnooze(t, h, owner, later, now+7200)
		apiTestSnooze(t, h, owner, sooner, now+3600)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/reply-cards/count", owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"waiting": 1, "answered": 0, "expired": 0, "waiting_next_change_ts": now + 3600})
		dashboard.wantFrames()
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/reply-cards/count", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})
}

func TestHandleGetReplyCardApiReplyCardsCardIdGet(t *testing.T) {
	t.Run("a waiting card is served in full with its body, options and chat anchor", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		statusCode, created := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要漲價","body":"客戶議價","options":[{"text":"漲","ai_pick":true},{"text":"不漲"}],"linked_task":null}`)
		if statusCode != 200 {
			t.Fatalf("open card: %d %v", statusCode, created)
		}
		cardID, _ := created["id"].(string)
		messageID, _ := created["chat_message_id"].(string)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":      cardID,
			"from":    apiTestPlainAgentID,
			"kind":    "decision",
			"summary": "要不要漲價",
			"body":    "客戶議價",
			"options": []any{
				map[string]any{"text": "漲", "ai_pick": true},
				map[string]any{"text": "不漲", "ai_pick": false},
			},
			"select_mode":      "single",
			"status":           "waiting",
			"created_ts":       apiAnyNumber,
			"attachments":      []any{},
			"answered_ts":      nil,
			"expired_ts":       nil,
			"chat_message_id":  messageID,
			"answer":           nil,
			"task":             nil,
			"task_executor":    "",
			"snoozed_until_ts": nil,
		})
		dashboard.wantFrames()
	})

	t.Run("an answered card carries the stored answer beside the original wording", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		statusCode, created := apiJSON(t, h, "POST", "/api/reply-cards", agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"},{"text":"不漲"}],"linked_task":null}`)
		if statusCode != 200 {
			t.Fatalf("open card: %d %v", statusCode, created)
		}
		cardID, _ := created["id"].(string)
		messageID, _ := created["chat_message_id"].(string)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[1],"text":"先撐著"}`)

		status, data := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":      cardID,
			"from":    apiTestPlainAgentID,
			"kind":    "decision",
			"summary": "要不要漲價",
			"body":    "",
			"options": []any{
				map[string]any{"text": "漲", "ai_pick": false},
				map[string]any{"text": "不漲", "ai_pick": false},
			},
			"select_mode":     "single",
			"status":          "answered",
			"created_ts":      apiAnyNumber,
			"attachments":     []any{},
			"answered_ts":     apiAnyNumber,
			"expired_ts":      nil,
			"chat_message_id": messageID,
			"answer": map[string]any{
				"option_idxs": []any{1},
				"text":        "先撐著",
				"attachments": []any{},
			},
			"task":             nil,
			"task_executor":    "",
			"snoozed_until_ts": nil,
		})
	})

	t.Run("an unknown card id answers 404", func(t *testing.T) {
		_, h, _, owner := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/reply-cards/rc-ghost", owner, "")
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "reply card 'rc-ghost' not found")
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		_, h, _, _ := newAPITestServer(t)

		status, data := apiJSON(t, h, "GET", "/api/reply-cards/rc-ghost", "", "")
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
	})
}

func TestApplyReplyCardAnswer(t *testing.T) {
	t.Run("an answer is normalized, persisted, fanned, and returned as a transition receipt", func(t *testing.T) {
		api, _, d, owner := newAPITestServer(t)
		card := ReplyCard{
			ID: "rc-1", FromMember: "kip", Kind: replyCardKindAction,
			Summary: "choose routes", Options: []ReplyCardOption{
				{Text: "first"}, {Text: "second"}, {Text: "third"},
			}, SelectMode: "multi", Status: "waiting", CreatedTS: 12,
			ChatMessageID: "c-1",
		}
		if err := d.PutReplyCard(card); err != nil {
			t.Fatalf("PutReplyCard: %v", err)
		}
		dashboard := apiTestListen(t, api, "")

		var req *http.Request
		taskTestUnderCaller(t, api, d, owner, func(r *http.Request) {
			req = r
			r.Body = io.NopCloser(strings.NewReader(`{"option_idxs":[2,0,2],"text":" approved "}`))
		})
		rec := httptest.NewRecorder()
		api.applyReplyCardAnswer(rec, req, card, firstAnswerGate)
		if rec.Code != http.StatusOK {
			t.Fatalf("applyReplyCardAnswer status = %d, want 200 (%s)", rec.Code, rec.Body.String())
		}
		apiWantBody(t, apiTestDecodeJSONBody(t, rec), map[string]any{
			"id": "rc-1", "status": "answered", "answered_ts": apiAnyNumber,
			"expired_ts": nil,
			"answer": map[string]any{
				"option_idxs": []any{0, 2}, "text": "approved", "attachments": []any{},
			},
			"task_id": "", "step_id": "",
		})

		stored, err := d.GetReplyCard(card.ID)
		if err != nil || stored == nil {
			t.Fatalf("GetReplyCard: %#v, %v", stored, err)
		}
		if stored.Status != "answered" || stored.AnsweredTS <= 0 || stored.ExpiredTS != 0 ||
			!reflect.DeepEqual(stored.AnswerOptionIdxs, []int{0, 2}) ||
			stored.AnswerText != "approved" || len(stored.AnswerAttachments) != 0 {
			t.Fatalf("stored answer = %#v", stored)
		}
		dashboard.wantFrames(apiTestReplyCardFrame(1, "rc-1", "kip", "answered", "owner"))
	})

	t.Run("an empty answer returns a validation error and leaves the card waiting", func(t *testing.T) {
		api, _, d, owner := newAPITestServer(t)
		card := ReplyCard{
			ID: "rc-1", FromMember: "kip", Kind: replyCardKindDecision,
			Summary: "choose", Options: []ReplyCardOption{{Text: "yes"}},
			SelectMode: "single", Status: "waiting", CreatedTS: 12,
		}
		if err := d.PutReplyCard(card); err != nil {
			t.Fatalf("PutReplyCard: %v", err)
		}
		dashboard := apiTestListen(t, api, "")
		var req *http.Request
		taskTestUnderCaller(t, api, d, owner, func(r *http.Request) {
			req = r
			r.Body = io.NopCloser(strings.NewReader(`{"option_idxs":[]}`))
		})
		rec := httptest.NewRecorder()
		api.applyReplyCardAnswer(rec, req, card, firstAnswerGate)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("applyReplyCardAnswer status = %d, want 400 (%s)", rec.Code, rec.Body.String())
		}
		apiWantError(t, apiTestDecodeJSONBody(t, rec), "validation_error",
			"answer must carry an option, text, or an attachment")
		dashboard.wantFrames()
		stored, err := d.GetReplyCard(card.ID)
		if err != nil || stored == nil {
			t.Fatalf("GetReplyCard: %#v, %v", stored, err)
		}
		if stored.Status != "waiting" || stored.AnsweredTS != 0 || stored.AnswerText != "" ||
			stored.AnswerOptionIdxs != nil || len(stored.AnswerAttachments) != 0 {
			t.Fatalf("card changed after invalid answer = %#v", stored)
		}
	})

	t.Run("an attachment carrying inline data_b64 answers 400 naming the upload route and stores nothing", func(t *testing.T) {
		api, _, d, owner := newAPITestServer(t)
		card := ReplyCard{
			ID: "rc-1", FromMember: "kip", Kind: replyCardKindDecision,
			Summary: "choose", Options: []ReplyCardOption{{Text: "yes"}},
			SelectMode: "single", Status: "waiting", CreatedTS: 12,
		}
		if err := d.PutReplyCard(card); err != nil {
			t.Fatalf("PutReplyCard: %v", err)
		}
		dashboard := apiTestListen(t, api, "")
		var req *http.Request
		taskTestUnderCaller(t, api, d, owner, func(r *http.Request) {
			req = r
			r.Body = io.NopCloser(strings.NewReader(
				`{"text":"go","attachments":[{"filename":"answer.txt","data_b64":"aGVsbG8="}]}`))
		})
		rec := httptest.NewRecorder()
		api.applyReplyCardAnswer(rec, req, card, firstAnswerGate)
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("applyReplyCardAnswer status = %d, want 400 (%s)", rec.Code, rec.Body.String())
		}
		apiWantError(t, apiTestDecodeJSONBody(t, rec), "validation_error",
			"an answer attachment must reference an uploaded file by id; inline data_b64 is not "+
				"accepted here (upload it first via POST /api/chat/attachments or ocagent upload, "+
				"then send its id)")
		dashboard.wantFrames()
		if blobs := dalStoredBlobIDs(t, d); len(blobs) != 0 {
			t.Fatalf("a refused answer stored blobs %v", blobs)
		}
		stored, err := d.GetReplyCard(card.ID)
		if err != nil || stored == nil || stored.Status != "waiting" {
			t.Fatalf("card after refused answer = %#v, %v", stored, err)
		}
	})
}

func TestReleaseCardHold(t *testing.T) {
	t.Run("settling a held card restores its step and task and publishes the task state", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		task := dalTestTask("T-1")
		task.Status = "waiting_owner"
		task.WaitingReason = ""
		task.ClosedTS = 0
		step := dalTestStep("ts-1", task.ID)
		step.Status = "waiting_owner"
		step.ReplyCardID = "rc-1"
		card := ReplyCard{ID: "rc-1", FromMember: "kip", Kind: "decision", Status: "waiting", TaskID: task.ID, TaskStepID: step.ID}
		if err := d.PutTask(task); err != nil {
			t.Fatalf("PutTask: %v", err)
		}
		if err := d.PutTaskStep(step); err != nil {
			t.Fatalf("PutTaskStep: %v", err)
		}
		if err := d.PutReplyCard(card); err != nil {
			t.Fatalf("PutReplyCard: %v", err)
		}
		dashboard := apiTestListen(t, api, "")
		executor := apiTestListen(t, api, task.ExecutorID)

		_, rel, err := api.settleReplyCard(card.ID, nowSecs(), nil, func(cur *ReplyCard, _ func(string) (*Task, error)) error {
			cur.Status = "answered"
			return nil
		})
		if err != nil {
			t.Fatalf("settleReplyCard: %v", err)
		}
		api.announceCardHoldRelease(rel, "owner")
		steps, err := d.ListTaskSteps(task.ID)
		if err != nil {
			t.Fatalf("ListTaskSteps: %v", err)
		}
		if len(steps) != 1 || steps[0].Status != "in_progress" || steps[0].ReplyCardID != "rc-1" {
			t.Fatalf("released step = %#v", steps)
		}
		stored, err := d.GetTask(task.ID)
		if err != nil || stored == nil {
			t.Fatalf("GetTask: %#v, %v", stored, err)
		}
		if stored.Status != "in_progress" || stored.UpdatedTS <= task.UpdatedTS || stored.ClosedTS != 0 {
			t.Fatalf("released task = %#v", stored)
		}
		frame := map[string]any{
			"seq": 1, "topic": "task", "op": "patch",
			"data": map[string]any{
				"entity": "task", "key": "owner::T-1", "epoch": 1, "deleted": false,
				"payload": map[string]any{"id": "T-1", "priority": "high", "status": "in_progress"},
			},
			"ts": apiAnyNumber, "trigger": "owner",
		}
		dashboard.wantFrames(frame)
		executor.wantFrames(frame)
	})

	t.Run("a terminal task remains closed when its orphaned card is settled", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		task := dalTestTask("T-1")
		task.Status = "done"
		task.ClosedTS = 30
		step := dalTestStep("ts-1", task.ID)
		step.Status = "waiting_owner"
		step.ReplyCardID = "rc-1"
		card := ReplyCard{ID: "rc-1", FromMember: "kip", Kind: "decision", Status: "waiting", TaskID: task.ID, TaskStepID: step.ID}
		if err := d.PutTask(task); err != nil {
			t.Fatalf("PutTask: %v", err)
		}
		if err := d.PutTaskStep(step); err != nil {
			t.Fatalf("PutTaskStep: %v", err)
		}
		if err := d.PutReplyCard(card); err != nil {
			t.Fatalf("PutReplyCard: %v", err)
		}
		_, rel, err := api.settleReplyCard(card.ID, nowSecs(), nil, func(cur *ReplyCard, _ func(string) (*Task, error)) error {
			cur.Status = "answered"
			return nil
		})
		if err != nil {
			t.Fatalf("settleReplyCard: %v", err)
		}
		api.announceCardHoldRelease(rel, "owner")
		storedTask, err := d.GetTask(task.ID)
		if err != nil || storedTask == nil {
			t.Fatalf("GetTask: %#v, %v", storedTask, err)
		}
		if !reflect.DeepEqual(*storedTask, task) {
			t.Fatalf("terminal task changed: got %#v, want %#v", *storedTask, task)
		}
		storedSteps, err := d.ListTaskSteps(task.ID)
		if err != nil {
			t.Fatalf("ListTaskSteps: %v", err)
		}
		if len(storedSteps) != 1 || !reflect.DeepEqual(storedSteps[0], step) {
			t.Fatalf("terminal task step changed: got %#v, want %#v", storedSteps, step)
		}
	})
}

// TestAnsweringACardAnnouncesOnlyAfterTheWriteLands pins the ORDER the answer
// route keeps: plan, write, and only then fan out. A delta sent for a write
// that then rolls back tells every reader the task resumed when it did not,
// and nothing later corrects it — the card is still waiting, so no second
// answer ever re-publishes.
func TestAnsweringACardAnnouncesOnlyAfterTheWriteLands(t *testing.T) {
	seed := func(t *testing.T) (*apiServer, *DAL, Task, TaskStep) {
		t.Helper()
		api, _, d, _ := newAPITestServer(t)
		task := dalTestTask("T-1")
		task.Status = TaskStatusWaitingOwner
		task.WaitingReason = ""
		task.ClosedTS = 0
		step := dalTestStep("ts-1", task.ID)
		step.Status = StepStatusWaitingOwner
		step.ReplyCardID = "rc-1"
		card := ReplyCard{
			ID: "rc-1", FromMember: "kip", Kind: "decision",
			Status: replyCardStatusWaiting, TaskID: task.ID, TaskStepID: step.ID,
		}
		for _, w := range []func() error{
			func() error { return d.PutTask(task) },
			func() error { return d.PutTaskStep(step) },
			func() error { return d.PutReplyCard(card) },
		} {
			if err := w(); err != nil {
				t.Fatalf("seed: %v", err)
			}
		}
		return api, d, task, step
	}

	t.Run("a task write that fails fans nothing out", func(t *testing.T) {
		api, d, task, step := seed(t)
		// Fail the WRITE and only the write: reads stay intact, so the release
		// is planned in full and the route reaches the announce. Dropping the
		// table instead would fail the planning read first, and the mutant that
		// announces early would never be reached.
		if _, err := d.wdb.Exec(
			`CREATE TRIGGER refuse_task_update BEFORE UPDATE ON task
			 BEGIN SELECT RAISE(FAIL, 'the task write fails'); END`); err != nil {
			t.Fatalf("create trigger: %v", err)
		}
		dashboard := apiTestListen(t, api, "")
		executor := apiTestListen(t, api, task.ExecutorID)

		rec := answerCard(t, api, "rc-1", map[string]any{"text": "go"})

		if rec.Code != http.StatusInternalServerError {
			t.Fatalf("a settle that cannot be written must fail the request: %d %s",
				rec.Code, rec.Body.String())
		}
		dashboard.wantFrames()
		executor.wantFrames()
		storedCard, err := d.GetReplyCard("rc-1")
		if err != nil || storedCard == nil {
			t.Fatalf("card: %#v, %v", storedCard, err)
		}
		if storedCard.Status != replyCardStatusWaiting {
			t.Fatalf("a rolled-back settle leaves the card waiting, got %s", storedCard.Status)
		}
		stored, err := d.GetTask(task.ID)
		if err != nil || stored == nil {
			t.Fatalf("task: %#v, %v", stored, err)
		}
		if stored.Status != TaskStatusWaitingOwner || stored.UpdatedTS != task.UpdatedTS {
			t.Fatalf("a rolled-back settle leaves the task as it was, got %#v", stored)
		}
		steps, err := d.ListTaskSteps(task.ID)
		if err != nil {
			t.Fatalf("ListTaskSteps: %v", err)
		}
		if len(steps) != 1 || steps[0].Status != StepStatusWaitingOwner {
			t.Fatalf("a rolled-back settle leaves the step held, got %#v", steps)
		}
		_ = step
	})

	// The negative case above is only evidence if this path fans anything at
	// all when the write does land.
	t.Run("a settle that lands fans the task delta", func(t *testing.T) {
		api, d, task, _ := seed(t)
		dashboard := apiTestListen(t, api, "")

		rec := answerCard(t, api, "rc-1", map[string]any{"text": "go"})

		if rec.Code != http.StatusOK {
			t.Fatalf("answer: %d %s", rec.Code, rec.Body.String())
		}
		dashboard.wantFrames(
			map[string]any{
				"seq": 1, "topic": "reply_card", "op": "patch",
				"data": map[string]any{
					"entity": "reply_card", "key": "owner::rc-1", "epoch": 1, "deleted": false,
					"payload": map[string]any{"id": "rc-1", "from": "kip", "status": replyCardStatusAnswered, "task_executor": ""},
				},
				"ts": apiAnyNumber, "trigger": "owner",
			},
			map[string]any{
				"seq": 2, "topic": "task", "op": "patch",
				"data": map[string]any{
					"entity": "task", "key": "owner::T-1", "epoch": 2, "deleted": false,
					"payload": map[string]any{"id": "T-1", "priority": "high", "status": TaskStatusInProgress},
				},
				"ts": apiAnyNumber, "trigger": "owner",
			},
		)
		stored, err := d.GetTask(task.ID)
		if err != nil || stored == nil {
			t.Fatalf("task: %#v, %v", stored, err)
		}
		if stored.Status != TaskStatusInProgress {
			t.Fatalf("a landed settle resumes the task, got %s", stored.Status)
		}
	})
}

// TestAnsweringACardStoresItsInlineAttachment guards the CALLSITE, not the DAL
// function: settling the card moved the answer's blobs onto the transaction
// that also releases the step and the task, and nothing in this package ever
// sent an answer carrying inline bytes, so the callsite could stop passing them
// and every test still passed.
func TestExpireWaitingCards(t *testing.T) {
	t.Run("the sweep expires only selected waiting cards and publishes their terminal state", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		cards := []ReplyCard{
			{ID: "rc-target", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 10},
			{ID: "rc-other", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 11},
			{ID: "rc-answered", FromMember: "mira", Kind: "decision", Status: "answered", CreatedTS: 12},
		}
		for _, card := range cards {
			if err := d.PutReplyCard(card); err != nil {
				t.Fatalf("PutReplyCard(%q): %v", card.ID, err)
			}
		}
		dashboard := apiTestListen(t, api, "")
		initiator := apiTestListen(t, api, "mira")

		count, err := api.expireWaitingCards(func(card ReplyCard) bool {
			return card.ID == "rc-target"
		}, 42, "sweep")
		if err != nil {
			t.Fatalf("expireWaitingCards: %v", err)
		}
		if count != 1 {
			t.Fatalf("expired count = %d, want 1", count)
		}
		got, err := d.ListReplyCards()
		if err != nil {
			t.Fatalf("ListReplyCards: %v", err)
		}
		want := []ReplyCard{
			{ID: "rc-target", FromMember: "mira", Kind: "decision", SelectMode: "single", Status: "expired", CreatedTS: 10, ExpiredTS: 42, AnswerAttachments: []any{}, Attachments: []any{}, Options: []ReplyCardOption{}},
			{ID: "rc-other", FromMember: "mira", Kind: "decision", SelectMode: "single", Status: "waiting", CreatedTS: 11, AnswerAttachments: []any{}, Attachments: []any{}, Options: []ReplyCardOption{}},
			{ID: "rc-answered", FromMember: "mira", Kind: "decision", SelectMode: "single", Status: "answered", CreatedTS: 12, AnswerAttachments: []any{}, Attachments: []any{}, Options: []ReplyCardOption{}},
		}
		if !reflect.DeepEqual(got, want) {
			t.Fatalf("reply cards after sweep = %#v, want %#v", got, want)
		}
		frame := apiTestReplyCardFrame(1, "rc-target", "mira", "expired", "sweep")
		dashboard.wantFrames(frame)
		initiator.wantFrames(frame)
	})
}

func TestExpireWaitingCardsForTask(t *testing.T) {
	t.Run("cards bound to or naming the task expire while cards for other tasks remain waiting", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		cards := []ReplyCard{
			{ID: "rc-task", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 10, TaskID: "T-1", TaskStepID: "ts-1"},
			{ID: "rc-other", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 11, TaskID: "T-2", TaskStepID: "ts-2"},
			{ID: "rc-plain", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 12},
			{ID: "rc-about", FromMember: "joey", Kind: "decision", Status: "waiting", CreatedTS: 13, TaskID: "T-1"},
		}
		for _, card := range cards {
			if err := d.PutReplyCard(card); err != nil {
				t.Fatalf("PutReplyCard(%q): %v", card.ID, err)
			}
		}
		dashboard := apiTestListen(t, api, "")

		count, err := api.expireWaitingCardsForTask("T-1", 42, "reassign")
		if err != nil {
			t.Fatalf("expireWaitingCardsForTask: %v", err)
		}
		if count != 2 {
			t.Fatalf("expired count = %d, want 2", count)
		}
		got, err := d.ListReplyCards()
		if err != nil {
			t.Fatalf("ListReplyCards: %v", err)
		}
		if got[0].Status != "expired" || got[0].ExpiredTS != 42 || got[1].Status != "waiting" || got[2].Status != "waiting" ||
			got[3].Status != "expired" || got[3].ExpiredTS != 42 {
			t.Fatalf("cards after task sweep = %#v", got)
		}
		dashboard.wantFrames(
			apiTestReplyCardFrame(1, "rc-task", "mira", "expired", "reassign"),
			apiTestReplyCardFrame(2, "rc-about", "joey", "expired", "reassign"))
	})

	t.Run("an empty task id is rejected before any card is selected", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		_, err := api.expireWaitingCardsForTask("", 42, "reassign")
		if err == nil || err.Error() != "expireWaitingCardsForTask: blank task id" {
			t.Fatalf("empty task id error = %v", err)
		}
	})
}

func TestExpireWaitingCardsFromMember(t *testing.T) {
	t.Run("cards opened by the dismissed member expire while other authors remain waiting", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		cards := []ReplyCard{
			{ID: "rc-member", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 10},
			{ID: "rc-other", FromMember: "kip", Kind: "decision", Status: "waiting", CreatedTS: 11},
			{ID: "rc-answered", FromMember: "mira", Kind: "decision", Status: "answered", CreatedTS: 12},
		}
		for _, card := range cards {
			if err := d.PutReplyCard(card); err != nil {
				t.Fatalf("PutReplyCard(%q): %v", card.ID, err)
			}
		}
		dashboard := apiTestListen(t, api, "")
		initiator := apiTestListen(t, api, "mira")

		count, err := api.expireWaitingCardsByAuthor("mira", 42, "dismiss")
		if err != nil {
			t.Fatalf("expireWaitingCardsFromMember: %v", err)
		}
		if count != 1 {
			t.Fatalf("expired count = %d, want 1", count)
		}
		got, err := d.ListReplyCards()
		if err != nil {
			t.Fatalf("ListReplyCards: %v", err)
		}
		if got[0].Status != "expired" || got[0].ExpiredTS != 42 || got[1].Status != "waiting" || got[2].Status != "answered" {
			t.Fatalf("cards after member sweep = %#v", got)
		}
		frame := apiTestReplyCardFrame(1, "rc-member", "mira", "expired", "dismiss")
		dashboard.wantFrames(frame)
		initiator.wantFrames(frame)
	})

	t.Run("an empty member id is rejected before any card is selected", func(t *testing.T) {
		api, _, _, _ := newAPITestServer(t)
		_, err := api.expireWaitingCardsByAuthor("", 42, "dismiss")
		if err == nil || err.Error() != "expireWaitingCardsFromMember: blank member id" {
			t.Fatalf("empty member id error = %v", err)
		}
	})
}

func TestReconcileOrphanReplyCardsOnBoot(t *testing.T) {
	t.Run("waiting cards bound to or naming closed or missing tasks expire while live and unbound cards remain", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		closed := dalTestTask("T-closed")
		closed.Status = "done"
		live := dalTestTask("T-live")
		live.Status = "in_progress"
		for _, task := range []Task{closed, live} {
			if err := d.PutTask(task); err != nil {
				t.Fatalf("PutTask(%q): %v", task.ID, err)
			}
		}
		cards := []ReplyCard{
			{ID: "rc-closed", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 10, TaskID: "T-closed", TaskStepID: "ts-closed"},
			{ID: "rc-missing", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 11, TaskID: "T-missing", TaskStepID: "ts-missing"},
			{ID: "rc-live", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 12, TaskID: "T-live", TaskStepID: "ts-live"},
			{ID: "rc-plain", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 13},
			{ID: "rc-about-closed", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 14, TaskID: "T-closed"},
			{ID: "rc-about-live", FromMember: "mira", Kind: "decision", Status: "waiting", CreatedTS: 15, TaskID: "T-live"},
		}
		for _, card := range cards {
			if err := d.PutReplyCard(card); err != nil {
				t.Fatalf("PutReplyCard(%q): %v", card.ID, err)
			}
		}
		dashboard := apiTestListen(t, api, "")
		initiator := apiTestListen(t, api, "mira")

		count, err := api.reconcileOrphanReplyCardsOnBoot()
		if err != nil {
			t.Fatalf("reconcileOrphanReplyCardsOnBoot: %v", err)
		}
		if count != 3 {
			t.Fatalf("reconciled count = %d, want 3", count)
		}
		got, err := d.ListReplyCards()
		if err != nil {
			t.Fatalf("ListReplyCards: %v", err)
		}
		if got[0].Status != "expired" || got[0].ExpiredTS <= 0 || got[1].Status != "expired" || got[1].ExpiredTS <= 0 ||
			got[2].Status != "waiting" || got[3].Status != "waiting" ||
			got[4].Status != "expired" || got[4].ExpiredTS <= 0 || got[5].Status != "waiting" {
			t.Fatalf("cards after boot reconciliation = %#v", got)
		}
		closedAfter, err := d.GetTask("T-closed")
		if err != nil || closedAfter == nil {
			t.Fatalf("GetTask(T-closed): %#v, %v", closedAfter, err)
		}
		if !reflect.DeepEqual(*closedAfter, closed) {
			t.Fatalf("closed task changed: got %#v, want %#v", *closedAfter, closed)
		}
		liveAfter, err := d.GetTask("T-live")
		if err != nil || liveAfter == nil {
			t.Fatalf("GetTask(T-live): %#v, %v", liveAfter, err)
		}
		if !reflect.DeepEqual(*liveAfter, live) {
			t.Fatalf("live task changed: got %#v, want %#v", *liveAfter, live)
		}
		dashboard.wantFrames(
			apiTestReplyCardFrame(1, "rc-closed", "mira", "expired", "boot-reconcile"),
			apiTestReplyCardFrame(2, "rc-missing", "mira", "expired", "boot-reconcile"),
			apiTestReplyCardFrame(3, "rc-about-closed", "mira", "expired", "boot-reconcile"),
		)
		initiator.wantFrames(
			apiTestReplyCardFrame(1, "rc-closed", "mira", "expired", "boot-reconcile"),
			apiTestReplyCardFrame(2, "rc-missing", "mira", "expired", "boot-reconcile"),
			apiTestReplyCardFrame(3, "rc-about-closed", "mira", "expired", "boot-reconcile"),
		)
	})
}

func TestHandleAnswerReplyCardApiReplyCardsCardIdAnswerPost(t *testing.T) {
	openSingle := func(t *testing.T, h http.Handler, token string) string {
		t.Helper()
		return apiTestOpenReplyCard(t, h, token,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"},{"text":"不漲"}],"linked_task":null}`)
	}
	wantWaiting := func(t *testing.T, h http.Handler, owner, cardID string) {
		t.Helper()
		_, data := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", data["status"], "waiting")
		apiWantValue(t, "card.answer", data["answer"], nil)
		apiWantValue(t, "card.answered_ts", data["answered_ts"], nil)
	}

	t.Run("a first answer flips the card to answered and fans the delta to the owner and the asker", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)
		bystander := apiTestListen(t, api, "mira")
		wantPushed := apiTestWebPushSink(t, api)

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner,
			`{"option_idxs":[0],"text":"就漲","reply_excerpt":"  要不要\n漲價 \n"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		wantAnswer := map[string]any{
			"option_idxs":   []any{0},
			"text":          "就漲",
			"reply_excerpt": "要不要\n漲價",
			"attachments":   []any{},
		}
		apiWantBody(t, data, map[string]any{
			"id":          cardID,
			"status":      "answered",
			"answered_ts": apiAnyNumber,
			"expired_ts":  nil,
			"answer":      wantAnswer,
			"task_id":     "",
			"step_id":     "",
		})
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.answer", card["answer"], wantAnswer)
		frame := apiTestReplyCardFrame(3, cardID, apiTestPlainAgentID, "answered", "owner")
		dashboard.wantFrames(frame)
		asker.wantFrames(frame)
		bystander.wantFrames()
		wantPushed()
	})

	t.Run("answering a card that only names a task settles it without touching the task or its steps", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		apiTestTwoStepTask(t, api, h, owner)
		asker := apiTestAgentToken(t, api, "joey", "")
		cardID := apiTestOpenReplyCard(t, h, asker,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":null,"about_task_id":"T-1"}`)
		before, err := d.GetTask("T-1")
		if err != nil {
			t.Fatalf("GetTask: %v", err)
		}
		dashboard := apiTestListen(t, api, "")
		executor := apiTestListen(t, api, "kip")
		author := apiTestListen(t, api, "joey")
		bystander := apiTestListen(t, api, "mira")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[0]}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":          cardID,
			"status":      "answered",
			"answered_ts": apiAnyNumber,
			"expired_ts":  nil,
			"answer":      map[string]any{"option_idxs": []any{0}, "text": "", "attachments": []any{}},
			"task_id":     "",
			"step_id":     "",
		})
		after, err := d.GetTask("T-1")
		if err != nil {
			t.Fatalf("GetTask: %v", err)
		}
		if after.Status != before.Status || after.UpdatedTS != before.UpdatedTS {
			t.Fatalf("task moved: status %q→%q updated_ts %v→%v",
				before.Status, after.Status, before.UpdatedTS, after.UpdatedTS)
		}
		apiTestWantStepStatuses(t, d, "T-1", StepStatusInProgress, StepStatusPending)
		frame := apiTestAboutCardFrame(cardID, "joey", "answered", "owner", "kip")
		dashboard.wantFrames(frame)
		executor.wantFrames(frame)
		author.wantFrames(frame)
		bystander.wantFrames()
	})

	t.Run("the circled options are stored deduped and ascending, and a whitespace-only excerpt is stored as none", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"action","summary":"請批出貨","select_mode":"multi","options":[{"text":"甲"},{"text":"乙"},{"text":"丙"}],"linked_task":null}`)

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner,
			`{"option_idxs":[2,0,2],"reply_excerpt":" \n "}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":          cardID,
			"status":      "answered",
			"answered_ts": apiAnyNumber,
			"expired_ts":  nil,
			"answer": map[string]any{
				"option_idxs": []any{0, 2},
				"text":        "",
				"attachments": []any{},
			},
			"task_id": "",
			"step_id": "",
		})
	})

	t.Run("an answer carrying no option, no text and no attachment answers 400 and leaves the card waiting, even with a quoted passage", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		dashboard := apiTestListen(t, api, "")
		wantPushed := apiTestWebPushSink(t, api)

		for _, body := range []string{
			`{"option_idxs":[]}`,
			`{"reply_excerpt":"要不要"}`,
			`{"reply_excerpt":"   "}`,
		} {
			status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, body)
			if status != 400 {
				t.Fatalf("%s: want 400, got %d (%v)", body, status, data)
			}
			apiWantError(t, data, "validation_error", "answer must carry an option, text, or an attachment")
		}
		dashboard.wantFrames()
		wantPushed()
		wantWaiting(t, h, owner, cardID)
	})

	t.Run("an answer naming an uploaded file stores that file's reference and releases the step in the same write", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		task := dalTestTask("T-1")
		task.Status = TaskStatusWaitingOwner
		task.WaitingReason = ""
		task.ClosedTS = 0
		step := dalTestStep("ts-1", task.ID)
		step.Status = StepStatusWaitingOwner
		step.ReplyCardID = "rc-1"
		card := ReplyCard{
			ID: "rc-1", FromMember: "kip", Kind: "decision",
			Status: replyCardStatusWaiting, TaskID: task.ID, TaskStepID: step.ID,
		}
		name := "answer.txt"
		for _, w := range []func() error{
			func() error { return d.PutTask(task) },
			func() error { return d.PutTaskStep(step) },
			func() error { return d.PutReplyCard(card) },
			func() error {
				return d.PutChatAttachment(ChatAttachment{
					ID: "att-000000000001", Mime: "text/plain", Data: []byte("hello"), Filename: &name,
				})
			},
		} {
			if err := w(); err != nil {
				t.Fatalf("seed: %v", err)
			}
		}

		rec := answerCard(t, api, "rc-1", map[string]any{
			"text":        "go",
			"attachments": []map[string]any{{"id": "att-000000000001"}},
		})

		if rec.Code != http.StatusOK {
			t.Fatalf("answer: %d %s", rec.Code, rec.Body.String())
		}
		stored, err := d.GetReplyCard("rc-1")
		if err != nil || stored == nil {
			t.Fatalf("card: %#v, %v", stored, err)
		}
		if !reflect.DeepEqual(stored.AnswerAttachments, []any{
			map[string]any{"id": "att-000000000001", "mime": "text/plain", "filename": "answer.txt"},
		}) {
			t.Fatalf("stored answer attachments = %#v", stored.AnswerAttachments)
		}
		if blobs := dalStoredBlobIDs(t, d); !reflect.DeepEqual(blobs, []string{"att-000000000001"}) {
			t.Fatalf("blobs after the answer = %v", blobs)
		}
		if got, err := d.GetTask("T-1"); err != nil || got == nil ||
			got.Status != TaskStatusInProgress {
			t.Fatalf("task after an answer with an attachment = %#v, %v", got, err)
		}
	})

	t.Run("an answer naming a file id that was never uploaded answers 400 and leaves the card waiting", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner,
			`{"text":"see this","attachments":[{"id":"att-nosuchblob"}]}`)

		if status != http.StatusBadRequest {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "attachment 'att-nosuchblob' not found")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": an attachment deleted after the handler read it answers 400 and leaves the card waiting", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			api, h, _, owner := newAPITestServerOn(t, d)
			agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
			cardID := openSingle(t, h, agent)
			_, uploaded := apiJSON(t, h, "POST", "/api/chat/attachments", owner,
				`{"filename":"report.txt","data_b64":"aGVsbG8="}`)
			attachmentID, _ := uploaded["id"].(string)
			hook.execAfterRead(t, attachmentStorePathFor(path), "FROM attachment WHERE id",
				`UPDATE attachment SET deleted_ts = 1 WHERE id = ?`, attachmentID)

			status, data := windowJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner,
				`{"text":"see this","attachments":[{"id":"`+attachmentID+`"}]}`)

			hook.wantFiredOnce(t)
			if status != http.StatusBadRequest {
				t.Fatalf("want 400, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error", "attachment '"+attachmentID+"' not found")
			wantWaiting(t, h, owner, cardID)
		})
	}

	t.Run("an excerpt over 1000 characters answers 400 and leaves the card waiting; one at the limit is stored whole", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		over := strings.Repeat("漲", 1001)
		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner,
			`{"text":"就漲","reply_excerpt":" `+over+` "}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"reply_excerpt is 1001 chars, over the 1000-char limit — it is refused rather than "+
				"shortened; quote a shorter piece of the card")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)

		atLimit := strings.Repeat("漲", 1000)
		status, data = apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner,
			`{"text":"就漲","reply_excerpt":"`+atLimit+`"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":          cardID,
			"status":      "answered",
			"answered_ts": apiAnyNumber,
			"expired_ts":  nil,
			"answer": map[string]any{
				"option_idxs":   nil,
				"text":          "就漲",
				"reply_excerpt": atLimit,
				"attachments":   []any{},
			},
			"task_id": "",
			"step_id": "",
		})
	})

	t.Run("an option index the card does not have answers 400 and leaves the card waiting", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[5]}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error", "option_idxs out of range")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)
	})

	t.Run("a second index on a single-select card answers 400 and leaves the card waiting", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[0,1]}`)
		if status != 400 {
			t.Fatalf("want 400, got %d (%v)", status, data)
		}
		apiWantError(t, data, "validation_error",
			"this card is single-select: option_idxs may carry at most one index")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)
	})

	t.Run("a card that is already answered answers 409 and keeps the first answer", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[0],"text":"就漲"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[1]}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is already answered — revise it via PUT (Change my decision)")
		dashboard.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.answer", card["answer"], map[string]any{
			"option_idxs": []any{0},
			"text":        "就漲",
			"attachments": []any{},
		})
	})

	t.Run("a card that already expired answers 409 and stays expired", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[0]}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is expired — a terminal state; the member opens a new card if the question still matters")
		dashboard.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", card["status"], "expired")
		apiWantValue(t, "card.answer", card["answer"], nil)
	})

	t.Run("an unknown card id answers 404", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/rc-ghost/answer", owner, `{"option_idxs":[0]}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "reply card 'rc-ghost' not found")
		dashboard.wantFrames()
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", agent, `{"option_idxs":[0]}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)
	})

	t.Run("a snoozed card can be answered, and the answer drops the snooze", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		apiTestSnooze(t, h, owner, cardID, apiTestNow()+3600)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[0]}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		dashboard.wantFrames(apiTestAboutCardFrame(cardID, apiTestPlainAgentID, "answered", "owner", ""))
		stored, err := d.GetReplyCard(cardID)
		if err != nil || stored == nil {
			t.Fatalf("GetReplyCard: %v %v", stored, err)
		}
		if stored.SnoozedUntilTS != 0 {
			t.Fatalf("stored snoozed_until_ts = %v, want 0", stored.SnoozedUntilTS)
		}
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openSingle(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", "", `{"option_idxs":[0]}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)
	})
}

func TestHandleReanswerReplyCardApiReplyCardsCardIdAnswerPut(t *testing.T) {
	openAnswered := func(t *testing.T, h http.Handler, agent, owner string) string {
		t.Helper()
		cardID := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"},{"text":"不漲"}],"linked_task":null}`)
		if status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner,
			`{"option_idxs":[0],"text":"就漲","reply_excerpt":"漲價"}`); status != 200 {
			t.Fatalf("first answer: %d %v", status, data)
		}
		return cardID
	}

	t.Run("re-deciding a card about a task fans the delta to the task's executor as well as the author", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiTestTwoStepTask(t, api, h, owner)
		asker := apiTestAgentToken(t, api, "joey", "")
		cardID := apiTestOpenReplyCard(t, h, asker,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"},{"text":"走 B"}],"linked_task":null,"about_task_id":"T-1"}`)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[0]}`)
		executor := apiTestListen(t, api, "kip")
		author := apiTestListen(t, api, "joey")
		bystander := apiTestListen(t, api, "mira")

		if status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[1]}`); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		frame := apiTestAboutCardFrame(cardID, "joey", "answered", "owner", "kip")
		executor.wantFrames(frame)
		author.wantFrames(frame)
		bystander.wantFrames()
	})

	t.Run("a revision replaces the stored answer and keeps the card answered", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openAnswered(t, h, agent, owner)
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)
		bystander := apiTestListen(t, api, "mira")
		wantPushed := apiTestWebPushSink(t, api)

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/answer", owner,
			`{"text":"改主意","reply_excerpt":"要不要"}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":          cardID,
			"status":      "answered",
			"answered_ts": apiAnyNumber,
			"expired_ts":  nil,
			"answer": map[string]any{
				"option_idxs":   nil,
				"text":          "改主意",
				"reply_excerpt": "要不要",
				"attachments":   []any{},
			},
			"task_id": "",
			"step_id": "",
		})
		frame := apiTestReplyCardFrame(4, cardID, apiTestPlainAgentID, "answered", "owner")
		dashboard.wantFrames(frame)
		asker.wantFrames(frame)
		bystander.wantFrames()
		wantPushed()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.answer", card["answer"], map[string]any{
			"option_idxs":   nil,
			"text":          "改主意",
			"reply_excerpt": "要不要",
			"attachments":   []any{},
		})

		if status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/answer", owner,
			`{"text":"再改"}`); status != 200 {
			t.Fatalf("second revision: want 200, got %d (%v)", status, data)
		}
		_, card = apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.answer after a revision quoting nothing", card["answer"], map[string]any{
			"option_idxs": nil,
			"text":        "再改",
			"attachments": []any{},
		})
	})

	t.Run("a card still waiting answers 409 and stays waiting", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/answer", owner, `{"text":"改主意"}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is not answered yet — answer it via POST")
		dashboard.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", card["status"], "waiting")
		apiWantValue(t, "card.answer", card["answer"], nil)
	})

	t.Run("an expired card answers 409 and cannot be re-decided", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := apiTestOpenReplyCard(t, h, agent,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/answer", owner, `{"text":"改主意"}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is expired — a terminal state; it cannot be re-decided")
		dashboard.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", card["status"], "expired")
		apiWantValue(t, "card.answer", card["answer"], nil)
	})

	t.Run("an unknown card id answers 404", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/rc-ghost/answer", owner, `{"text":"改主意"}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "reply card 'rc-ghost' not found")
		dashboard.wantFrames()
	})

	t.Run("an authenticated agent identity answers 403 because this row requires admin_agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openAnswered(t, h, agent, owner)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/answer", agent, `{"text":"改主意"}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.answer", card["answer"], map[string]any{
			"option_idxs":   []any{0},
			"text":          "就漲",
			"reply_excerpt": "漲價",
			"attachments":   []any{},
		})
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openAnswered(t, h, agent, owner)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/answer", "", `{"text":"改主意"}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.answer", card["answer"], map[string]any{
			"option_idxs":   []any{0},
			"text":          "就漲",
			"reply_excerpt": "漲價",
			"attachments":   []any{},
		})
	})
}

func TestCallerMayExpireCard(t *testing.T) {
	t.Run("the owner and admin agent may expire a card opened by another member", func(t *testing.T) {
		api, _, d, owner := newAPITestServer(t)
		card := ReplyCard{ID: "rc-1", FromMember: "kip"}
		for _, tc := range []struct {
			name  string
			token string
		}{
			{name: "owner", token: owner},
			{name: "admin agent", token: apiTestAgentToken(t, api, "mira", "")},
		} {
			t.Run(tc.name, func(t *testing.T) {
				taskTestUnderCaller(t, api, d, tc.token, func(r *http.Request) {
					if !api.callerMayExpireCard(r, card) {
						t.Fatalf("callerMayExpireCard(%q) = false, want true", tc.name)
					}
				})
			})
		}
	})

	t.Run("a plain agent may expire only a card it opened", func(t *testing.T) {
		api, _, d, _ := newAPITestServer(t)
		token := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		for _, tc := range []struct {
			name     string
			from     string
			wantPass bool
		}{
			{name: "own card", from: apiTestPlainAgentID, wantPass: true},
			{name: "another member card", from: "mira", wantPass: false},
		} {
			t.Run(tc.name, func(t *testing.T) {
				taskTestUnderCaller(t, api, d, token, func(r *http.Request) {
					got := api.callerMayExpireCard(r, ReplyCard{ID: "rc-1", FromMember: tc.from})
					if got != tc.wantPass {
						t.Fatalf("callerMayExpireCard(from=%q) = %v, want %v", tc.from, got, tc.wantPass)
					}
				})
			})
		}
	})
}

func TestHandleExpireReplyCardApiReplyCardsCardIdExpirePost(t *testing.T) {
	openCard := func(t *testing.T, h http.Handler, token string) string {
		t.Helper()
		return apiTestOpenReplyCard(t, h, token,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"},{"text":"不漲"}],"linked_task":null}`)
	}
	wantWaiting := func(t *testing.T, h http.Handler, owner, cardID string) {
		t.Helper()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", card["status"], "waiting")
		apiWantValue(t, "card.expired_ts", card["expired_ts"], nil)
	}

	t.Run("the card's own author retires it and fans the expired delta", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)
		bystander := apiTestListen(t, api, "mira")
		wantPushed := apiTestWebPushSink(t, api)

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":          cardID,
			"status":      "expired",
			"answered_ts": nil,
			"expired_ts":  apiAnyNumber,
			"answer":      nil,
			"task_id":     "",
			"step_id":     "",
		})
		frame := apiTestReplyCardFrame(3, cardID, apiTestPlainAgentID, "expired", apiTestPlainAgentID)
		dashboard.wantFrames(frame)
		asker.wantFrames(frame)
		bystander.wantFrames()
		wantPushed()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", card["status"], "expired")
		apiWantValue(t, "card.answer", card["answer"], nil)
	})

	t.Run("the author retiring a card about a task fans the delta to the task's executor as well", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiTestTwoStepTask(t, api, h, owner)
		asker := apiTestAgentToken(t, api, "joey", "")
		cardID := apiTestOpenReplyCard(t, h, asker,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":null,"about_task_id":"T-1"}`)
		executor := apiTestListen(t, api, "kip")
		author := apiTestListen(t, api, "joey")
		bystander := apiTestListen(t, api, "mira")

		if status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", asker, `{}`); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		frame := apiTestAboutCardFrame(cardID, "joey", "expired", "joey", "kip")
		executor.wantFrames(frame)
		author.wantFrames(frame)
		bystander.wantFrames()
	})

	t.Run("the owner retiring a card that holds a task step sets the task going again and tells its executor", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		executor, steps := apiTestTwoStepTask(t, api, h, owner)
		cardID := apiTestOpenReplyCard(t, h, executor,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":{"task_id":"T-1","step_id":"`+steps[0]+`"}}`)
		listener := apiTestListen(t, api, "kip")

		if status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", owner, `{}`); status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		listener.wantFrames(apiTestAboutCardFrame(cardID, "kip", "expired", "owner", "kip"), map[string]any{
			"seq": apiAnyNumber, "topic": "task", "op": "patch",
			"data": map[string]any{
				"entity": "task", "key": "owner::T-1", "epoch": apiAnyNumber, "deleted": false,
				"payload": map[string]any{"id": "T-1", "priority": "mid", "status": "in_progress"},
			},
			"ts": apiAnyNumber, "trigger": "owner",
		})
		apiTestWantStepStatuses(t, d, "T-1", "in_progress", "pending")
	})

	t.Run("an admin agent retires a card it did not open", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		admin := apiTestAgentToken(t, api, "mira", "")
		cardID := openCard(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", admin, `{}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"id":          cardID,
			"status":      "expired",
			"answered_ts": nil,
			"expired_ts":  apiAnyNumber,
			"answer":      nil,
			"task_id":     "",
			"step_id":     "",
		})
		dashboard.wantFrames(apiTestReplyCardFrame(3, cardID, apiTestPlainAgentID, "expired", "mira"))
		apiWantValue(t, "waiting pane", any(apiTestReplyCardPane(t, h, owner, "")), any([]any{}))
	})

	t.Run("an agent that did not open the card answers 403 and leaves it waiting", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		admin := apiTestAgentToken(t, api, "mira", "")
		cardID := openCard(t, h, admin)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden",
			"only the card's own author (or the owner / an admin) may mark it expired")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)
	})

	t.Run("an already answered card answers 409 and keeps its answer", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[0],"text":"就漲"}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is already answered — only a waiting card can expire")
		dashboard.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", card["status"], "answered")
		apiWantValue(t, "card.answer", card["answer"], map[string]any{
			"option_idxs": []any{0},
			"text":        "就漲",
			"attachments": []any{},
		})
	})

	t.Run("an already expired card answers 409", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is already expired — only a waiting card can expire")
		dashboard.wantFrames()
	})

	t.Run("an unknown card id answers 404", func(t *testing.T) {
		api, h, _, _ := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/rc-ghost/expire", agent, `{}`)
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "reply card 'rc-ghost' not found")
		dashboard.wantFrames()
	})

	t.Run("an authenticated machine identity answers 403 because this row requires agent", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		machine := apiTestAgentToken(t, api, ServerSelfHost, "")
		cardID := openCard(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", machine, `{}`)
		if status != 403 {
			t.Fatalf("want 403, got %d (%v)", status, data)
		}
		apiWantError(t, data, "forbidden", "principal not permitted")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)
	})

	t.Run("a snoozed card can be retired, and the expiry drops the snooze", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		apiTestSnooze(t, h, owner, cardID, apiTestNow()+3600)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		dashboard.wantFrames(apiTestAboutCardFrame(cardID, apiTestPlainAgentID, "expired", apiTestPlainAgentID, ""))
		stored, err := d.GetReplyCard(cardID)
		if err != nil || stored == nil {
			t.Fatalf("GetReplyCard: %v %v", stored, err)
		}
		if stored.SnoozedUntilTS != 0 {
			t.Fatalf("stored snoozed_until_ts = %v, want 0", stored.SnoozedUntilTS)
		}
	})

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", "", `{}`)
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		wantWaiting(t, h, owner, cardID)
	})
}

// apiTestNow is whole seconds, so a snooze time built from it is a literal the
// server compares against its own later clock.
func apiTestNow() float64 { return float64(time.Now().Unix()) }

func apiTestSnoozeBody(until float64) string {
	return `{"snoozed_until_ts":` + strconv.FormatFloat(until, 'f', -1, 64) + `}`
}

func apiTestSnooze(t *testing.T, h http.Handler, owner, cardID string, until float64) {
	t.Helper()
	status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, apiTestSnoozeBody(until))
	if status != 200 {
		t.Fatalf("snooze %s: %d %v", cardID, status, data)
	}
}

func TestHandleSnoozeReplyCardApiReplyCardsCardIdSnoozePut(t *testing.T) {
	openCard := func(t *testing.T, h http.Handler, token string) string {
		t.Helper()
		return apiTestOpenReplyCard(t, h, token,
			`{"kind":"decision","summary":"要不要漲價","options":[{"text":"漲"}],"linked_task":null}`)
	}
	wantNotSnoozed := func(t *testing.T, h http.Handler, owner, cardID string) {
		t.Helper()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.snoozed_until_ts", card["snoozed_until_ts"], nil)
	}

	t.Run("the owner snoozes a card about a task: the time rides the receipt and the card, and only the owner cockpit hears it", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		apiTestTwoStepTask(t, api, h, owner)
		asker := apiTestAgentToken(t, api, "joey", "")
		cardID := apiTestOpenReplyCard(t, h, asker,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":null,"about_task_id":"T-1"}`)
		dashboard := apiTestListen(t, api, "")
		author := apiTestListen(t, api, "joey")
		executor := apiTestListen(t, api, "kip")
		until := apiTestNow() + 3600

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, apiTestSnoozeBody(until))
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": cardID, "snoozed_until_ts": until})
		dashboard.wantFrames(apiTestAboutCardFrame(cardID, "joey", "waiting", "owner", "kip"))
		author.wantFrames()
		executor.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", card["status"], "waiting")
		apiWantValue(t, "card.snoozed_until_ts", card["snoozed_until_ts"], until)
	})

	t.Run("a card holding a task step can be snoozed and the step and task keep waiting on the owner", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		executor, steps := apiTestTwoStepTask(t, api, h, owner)
		cardID := apiTestOpenReplyCard(t, h, executor,
			`{"kind":"decision","summary":"出貨路線","options":[{"text":"走 A"}],"linked_task":{"task_id":"T-1","step_id":"`+steps[0]+`"}}`)
		dashboard := apiTestListen(t, api, "")
		listener := apiTestListen(t, api, "kip")
		until := apiTestNow() + 86400

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, apiTestSnoozeBody(until))
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": cardID, "snoozed_until_ts": until})
		dashboard.wantFrames(apiTestAboutCardFrame(cardID, "kip", "waiting", "owner", "kip"))
		listener.wantFrames()
		apiTestWantStepStatuses(t, d, "T-1", "waiting_owner", "pending")
		task, err := d.GetTask("T-1")
		if err != nil {
			t.Fatalf("GetTask: %v", err)
		}
		if task.Status != TaskStatusWaitingOwner {
			t.Fatalf("task status = %q, want %q", task.Status, TaskStatusWaitingOwner)
		}
	})

	t.Run("a second snooze replaces the time, null brings the card back now, and null again is still 200", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		now := apiTestNow()
		apiTestSnooze(t, h, owner, cardID, now+3600)
		dashboard := apiTestListen(t, api, "")
		asker := apiTestListen(t, api, apiTestPlainAgentID)

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, apiTestSnoozeBody(now+10800))
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": cardID, "snoozed_until_ts": now + 10800})
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.snoozed_until_ts", card["snoozed_until_ts"], now+10800)

		status, data = apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, `{"snoozed_until_ts":null}`)
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": cardID, "snoozed_until_ts": nil})
		wantNotSnoozed(t, h, owner, cardID)
		_, counts := apiJSON(t, h, "GET", "/api/reply-cards/count", owner, "")
		apiWantBody(t, counts, map[string]any{"waiting": 1, "answered": 0, "expired": 0, "waiting_next_change_ts": nil})

		status, data = apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, `{"snoozed_until_ts":null}`)
		if status != 200 {
			t.Fatalf("unsnoozing a card that is not snoozed: want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": cardID, "snoozed_until_ts": nil})
		wantNotSnoozed(t, h, owner, cardID)
		frame := apiTestAboutCardFrame(cardID, apiTestPlainAgentID, "waiting", "owner", "")
		dashboard.wantFrames(frame, frame, frame)
		asker.wantFrames()
	})

	t.Run("a time up to 90 days ahead is accepted", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		until := apiTestNow() + 7776000

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, apiTestSnoozeBody(until))
		if status != 200 {
			t.Fatalf("want 200, got %d (%v)", status, data)
		}
		apiWantBody(t, data, map[string]any{"id": cardID, "snoozed_until_ts": until})
	})

	for _, tc := range []struct {
		name   string
		offset float64
	}{
		{"a time that is not later than now", 0},
		{"a time in the past", -60},
		{"a time more than 90 days ahead", 7776000 + 60},
	} {
		t.Run(tc.name+" answers 422 and leaves the card as it was", func(t *testing.T) {
			api, h, _, owner := newAPITestServer(t)
			agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
			cardID := openCard(t, h, agent)
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner,
				apiTestSnoozeBody(apiTestNow()+tc.offset))
			if status != 422 {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error",
				"snoozed_until_ts must be later than now and at most 90 days (7776000 seconds) ahead, "+
					"in epoch seconds; send null to bring the card back now")
			dashboard.wantFrames()
			wantNotSnoozed(t, h, owner, cardID)
		})
	}

	for _, tc := range []struct{ name, body, message string }{
		{"a body without snoozed_until_ts", `{}`, "field required: snoozed_until_ts"},
		{"an unknown key", `{"snoozed_until_ts":null,"id":"rc-1"}`,
			`invalid request body: unknown field "id". This tool does not accept it.`},
		{"a time sent as text", `{"snoozed_until_ts":"tomorrow"}`,
			`invalid request body: field "snoozed_until_ts" received a string, but it must be a number or null. ` +
				`Send the JSON value itself, not a quoted string.`},
	} {
		t.Run(tc.name+" answers 422 and leaves the card as it was", func(t *testing.T) {
			api, h, _, owner := newAPITestServer(t)
			agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
			cardID := openCard(t, h, agent)
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, tc.body)
			if status != 422 {
				t.Fatalf("want 422, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error", tc.message)
			dashboard.wantFrames()
			wantNotSnoozed(t, h, owner, cardID)
		})
	}

	t.Run("an answered card answers 409 and keeps its answer", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/answer", owner, `{"option_idxs":[0]}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, apiTestSnoozeBody(apiTestNow()+3600))
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is already answered — only a waiting card can be snoozed")
		dashboard.wantFrames()
		_, card := apiJSON(t, h, "GET", "/api/reply-cards/"+cardID, owner, "")
		apiWantValue(t, "card.status", card["status"], "answered")
		apiWantValue(t, "card.snoozed_until_ts", card["snoozed_until_ts"], nil)
	})

	t.Run("a card answered while the snooze is on its way answers 409", func(t *testing.T) {
		api, h, d, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		var status int
		var data map[string]any
		done := make(chan struct{})
		if err := d.inTx(func(tx *writeTx) error {
			queued := windowQueuedSoFar(d)
			go func() {
				defer close(done)
				status, data = apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, apiTestSnoozeBody(apiTestNow()+3600))
			}()
			windowAwaitQueued(t, d, queued)
			_, err := tx.Exec(`UPDATE reply_card SET status = 'answered' WHERE id = ?`, cardID)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		<-done
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is already answered — only a waiting card can be snoozed")
		wantNotSnoozed(t, h, owner, cardID)
	})

	t.Run("an expired card answers 409, even to an unsnooze", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		apiJSON(t, h, "POST", "/api/reply-cards/"+cardID+"/expire", agent, `{}`)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", owner, `{"snoozed_until_ts":null}`)
		if status != 409 {
			t.Fatalf("want 409, got %d (%v)", status, data)
		}
		apiWantError(t, data, "conflict",
			"reply card '"+cardID+"' is already expired — only a waiting card can be snoozed")
		dashboard.wantFrames()
	})

	t.Run("an unknown card id answers 404", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/rc-ghost/snooze", owner, apiTestSnoozeBody(apiTestNow()+3600))
		if status != 404 {
			t.Fatalf("want 404, got %d (%v)", status, data)
		}
		apiWantError(t, data, "not_found", "reply card 'rc-ghost' not found")
		dashboard.wantFrames()
	})

	for _, who := range []string{"mira", apiTestPlainAgentID} {
		t.Run("agent "+who+" answers 403 because this row requires the owner, even on a card it opened", func(t *testing.T) {
			api, h, _, owner := newAPITestServer(t)
			agent := apiTestAgentToken(t, api, who, "")
			cardID := openCard(t, h, agent)
			dashboard := apiTestListen(t, api, "")

			status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", agent, apiTestSnoozeBody(apiTestNow()+3600))
			if status != 403 {
				t.Fatalf("want 403, got %d (%v)", status, data)
			}
			apiWantError(t, data, "forbidden", "principal not permitted")
			dashboard.wantFrames()
			wantNotSnoozed(t, h, owner, cardID)
		})
	}

	t.Run("a request without a token answers 401", func(t *testing.T) {
		api, h, _, owner := newAPITestServer(t)
		agent := apiTestAgentToken(t, api, apiTestPlainAgentID, "")
		cardID := openCard(t, h, agent)
		dashboard := apiTestListen(t, api, "")

		status, data := apiJSON(t, h, "PUT", "/api/reply-cards/"+cardID+"/snooze", "", apiTestSnoozeBody(apiTestNow()+3600))
		if status != 401 {
			t.Fatalf("want 401, got %d (%v)", status, data)
		}
		apiWantError(t, data, "unauthorized", "missing credentials")
		dashboard.wantFrames()
		wantNotSnoozed(t, h, owner, cardID)
	})
}
