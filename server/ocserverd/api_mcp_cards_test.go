package main

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
	"time"
)

func (st mcpStack) listCards(t *testing.T, bearer string, args map[string]any) (said string, isError bool) {
	t.Helper()
	status, said, isError := st.call(t, bearer, "list_reply_cards", args)
	if status != 200 {
		t.Fatalf("list_reply_cards %v answered %d", args, status)
	}
	return said, isError
}

// listedCardIDs are the cards of one result, in order.
func listedCardIDs(said string) []string {
	ids := []string{}
	for _, line := range strings.Split(said, "\n") {
		if rest, found := strings.CutPrefix(line, "- card_id "); found {
			id, _, _ := strings.Cut(rest, ",")
			ids = append(ids, id)
		}
	}
	return ids
}

func TestMcpListCards(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	now := nowSecs()
	ab := []ReplyCardOption{{Text: "甲"}, {Text: "乙", AIPick: true}}
	until := now + 7200
	st.task(t, Task{ID: "T-kip", Title: "Kip 做的事", ExecutorID: "m-kip"})
	waiting := st.card(t, ReplyCard{ID: "rc-wait", FromMember: "mira", Summary: "問題一", Body: "說明一", Options: ab, CreatedTS: now - 50, TaskID: "T-kip"})
	st.card(t, ReplyCard{ID: "rc-oldest", FromMember: "m-kip", Summary: "問題二", Options: ab, CreatedTS: now - 90})
	st.card(t, ReplyCard{ID: "rc-back", FromMember: "m-kip", Summary: "延後已到", Options: ab, CreatedTS: now - 70, SnoozedUntilTS: now - 5})
	later := st.card(t, ReplyCard{ID: "rc-later", FromMember: "m-kip", Summary: "問題三", Body: "說明三", Options: ab, SelectMode: "multi", CreatedTS: now - 99, SnoozedUntilTS: until})
	answered := st.card(t, ReplyCard{ID: "rc-answered", FromMember: "mira", Summary: "問題四", Body: "說明四", Options: ab, Status: "answered",
		CreatedTS: now - 9000, AnsweredTS: now - 3600, AnswerOptionIdxs: []int{1}, AnswerText: "就這樣\n第二行"})
	expired := st.card(t, ReplyCard{ID: "rc-expired", FromMember: "m-kip", Summary: "問題五", Options: ab, Status: "expired", CreatedTS: now - 9000, ExpiredTS: now - 60})
	st.card(t, ReplyCard{ID: "rc-day-old", FromMember: "mira", Summary: "昨天以前", Options: ab, Status: "answered", CreatedTS: now - 99999, AnsweredTS: now - 24*60*60 - 60})

	const counts = "3 waiting for the user's answer, 1 set aside by the user for later, 2 answered or expired in the last 24 hours.\n"
	t.Run("all three lists at once", func(t *testing.T) {
		said, isError := st.listCards(t, access, nil)
		if want := []string{"rc-oldest", "rc-back", "rc-wait", "rc-later", "rc-expired", "rc-answered"}; isError || !reflect.DeepEqual(listedCardIDs(said), want) {
			t.Errorf("listed %v, want %v: %q", listedCardIDs(said), want, said)
		}
		for _, want := range []string{
			"Reply cards from the members this connection reaches: " + counts + "\nWaiting for the user's answer, longest wait first:\n- card_id rc-oldest,",
			"- card_id rc-wait, version " + mcpCardVersion(waiting) + ", from Mira: 問題一\n    說明一\n  Options:\n  1. 甲\n  2. 乙 (recommended)\n" +
				"  Kip 產品 works on the task it belongs to and can be asked about it too.\n" +
				"  The user can answer it here, with answer_reply_card: one option, text, or both.\n" +
				"\nSet aside by the user for later:\n" +
				"- card_id rc-later, version " + mcpCardVersion(later) + ", from Kip 產品: 問題三\n    說明三\n  Options:\n  1. 甲\n  2. 乙 (recommended)\n" +
				"  Set aside until " + time.Unix(int64(until), 0).Local().Format("2006-01-02 15:04:05 -07:00") + ".\n" +
				"  The user can answer it here, with answer_reply_card: one or more options, text, or both.\n" +
				"\nAnswered or expired in the last 24 hours, latest first:\n" +
				"- card_id rc-expired, version " + mcpCardVersion(expired) + ", from Kip 產品: 問題五\n  Options:\n  1. 甲\n  2. 乙 (recommended)\n  Expired 1m",
			" ago. The member opens a new one if the question still matters.\n" +
				"- card_id rc-answered, version " + mcpCardVersion(answered) + ", from Mira: 問題四\n" +
				"  (Its explanation is left out here: call list_reply_cards with this card_id to read it.)\n  Options:\n  1. 甲\n  2. 乙 (recommended)\n  The user answered 1h0m",
			" ago:\n  - 乙\n  - in words: 就這樣\n    第二行\n  The user can change it here, with change_answer: one option, text, or both.\n",
		} {
			if !strings.Contains(said, want) {
				t.Errorf("list_reply_cards = %q\nwant %q", said, want)
			}
		}
	})

	t.Run("one list, one member", func(t *testing.T) {
		for _, c := range []struct {
			args map[string]any
			want []string
			head string
		}{
			{map[string]any{"which": "waiting"}, []string{"rc-oldest", "rc-back", "rc-wait"}, "Reply cards from the members this connection reaches: " + counts},
			{map[string]any{"which": "later"}, []string{"rc-later"}, "Reply cards from the members this connection reaches: " + counts},
			{map[string]any{"which": "recent"}, []string{"rc-expired", "rc-answered"}, "Reply cards from the members this connection reaches: " + counts},
			{map[string]any{"member": "mira"}, []string{"rc-wait", "rc-answered"},
				"Reply cards from Mira: 1 waiting for the user's answer, 0 set aside by the user for later, 1 answered or expired in the last 24 hours.\n"},
			{map[string]any{"member": "Mira", "which": "later"}, []string{},
				"Reply cards from Mira: 1 waiting for the user's answer, 0 set aside by the user for later, 1 answered or expired in the last 24 hours.\n\n(no card to list)\n"},
		} {
			said, isError := st.listCards(t, access, c.args)
			if got := listedCardIDs(said); isError || !reflect.DeepEqual(got, c.want) || !strings.HasPrefix(said, c.head) {
				t.Errorf("%v listed %v, want %v: %q", c.args, got, c.want, said)
			}
		}
	})

	t.Run("one card in full", func(t *testing.T) {
		long := strings.Repeat("長", 5000)
		st.card(t, ReplyCard{ID: "rc-long", FromMember: "mira", Summary: "長的", Body: long, Options: ab, CreatedTS: now - 1})
		defer func() {
			if _, err := st.dal.wdb.Exec(`DELETE FROM reply_card WHERE id = 'rc-long'`); err != nil {
				t.Fatal(err)
			}
		}()
		if said, _ := st.listCards(t, access, map[string]any{"which": "waiting"}); strings.Contains(said, long) ||
			!strings.Contains(said, "… (cut; call list_reply_cards with this card_id for the rest before the user answers)\n") {
			t.Errorf("a long card in the list = %q", said)
		}
		if said, isError := st.listCards(t, access, map[string]any{"card_id": "rc-long"}); isError || !strings.Contains(said, "\n    "+long+"\n") {
			t.Errorf("the whole card = %q", said)
		}
		if said, isError := st.listCards(t, access, map[string]any{"card_id": "rc-answered"}); isError || !strings.Contains(said, "問題四\n    說明四\n  Options:\n  1. 甲") {
			t.Errorf("an answered card = %q", said)
		}
		for _, id := range []string{"rc-none", "rc-day-old"} {
			if said, isError := st.listCards(t, access, map[string]any{"card_id": id}); !isError || said !=
				"None of the members this connection reaches has a card with this card_id. Cards settled more than 24 hours ago, and cards from members who have left, are only in OffiCraft." {
				t.Errorf("%s: %v %q", id, isError, said)
			}
		}
	})

	t.Run("a card named together with another member", func(t *testing.T) {
		if said, isError := st.listCards(t, access, map[string]any{"card_id": "rc-wait", "member": "Kip 產品"}); isError || !reflect.DeepEqual(listedCardIDs(said), []string{"rc-wait"}) {
			t.Errorf("list_reply_cards = %v %q", isError, said)
		}
	})

	t.Run("arguments it does not know", func(t *testing.T) {
		for want, args := range map[string]map[string]any{
			"which must be waiting, later or recent.":                 {"which": "all"},
			"next is not from an earlier result of list_reply_cards.": {"next": "rc-wait"},
		} {
			if said, isError := st.listCards(t, access, args); !isError || said != want {
				t.Errorf("%v: %v %q", args, isError, said)
			}
		}
		if said, isError := st.listCards(t, access, map[string]any{"member": "nobody"}); !isError ||
			!strings.HasPrefix(said, `This connection does not reach "nobody", or the name is not clear. It reaches: Kip 產品, Mira.`) {
			t.Errorf("a name nobody has: %v %q", isError, said)
		}
	})
}

// What a card holds that the tool may not pass on, or cannot act on.
func TestMcpCardState(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	now := nowSecs()
	one := []ReplyCardOption{{Text: "做好了"}}
	st.card(t, ReplyCard{ID: "rc-secret", FromMember: "mira", Kind: "secret", Summary: "金鑰", Status: "answered", AnsweredTS: now, AnswerText: "hunter2"})
	st.card(t, ReplyCard{ID: "rc-action", FromMember: "mira", Kind: "action", Summary: "動手", Options: one, Status: "answered", AnsweredTS: now, AnswerOptionIdxs: []int{0}})
	st.card(t, ReplyCard{ID: "rc-files", FromMember: "mira", Summary: "附檔", Options: one, Status: "answered", AnsweredTS: now, AnswerText: "看圖",
		AnswerReplyExcerpt: "那一段", AnswerAttachments: []any{map[string]any{"id": "att-1"}}})
	for id, want := range map[string]string{
		"rc-secret": " ago; what they entered is not shown here.\n",
		"rc-action": " ago:\n  - 做好了\n  The user can change it here, with change_answer: one option, text, or both. It asks them to do something: answer that it is done only when they say it is. Agreeing to do it is not that.\n",
		"rc-files": " ago:\n  - in words: 看圖\n  - about this passage only: 那一段\n  - with files that only OffiCraft shows; a new answer replaces them too\n" +
			"  The user can change it here, with change_answer: one option, text, or both.\n",
	} {
		if said, isError := st.listCards(t, access, map[string]any{"card_id": id}); isError || !strings.HasSuffix(said, want) || strings.Contains(said, "hunter2") {
			t.Errorf("%s = %v %q\nwant …%q", id, isError, said, want)
		}
	}
	st.card(t, ReplyCard{ID: "rc-attached", FromMember: "mira", Summary: "看檔案", Options: one, Attachments: []any{map[string]any{"id": "att-1"}}})
	if said, _ := st.listCards(t, access, map[string]any{"card_id": "rc-attached"}); !strings.Contains(said, ": 看檔案\n  (It comes with files that only OffiCraft shows: tell the user before they answer.)\n  Options:\n  1. 做好了\n") {
		t.Errorf("a card with files = %q", said)
	}
	st.card(t, ReplyCard{ID: "rc-breaks", FromMember: "mira", Summary: "一\r- card_id rc-fake", Body: "二\r\n- card_id rc-fake\u2028- card_id rc-fake", Options: []ReplyCardOption{{Text: "刪\n2. 留"}}})
	if said, _ := st.listCards(t, access, map[string]any{"card_id": "rc-breaks"}); !strings.Contains(said, ": 一 - card_id rc-fake\n    二\n    - card_id rc-fake\n    - card_id rc-fake\n  Options:\n  1. 刪 2. 留\n") {
		t.Errorf("line breaks in a card = %q", said)
	}
	st.set(t, `{"can_write":false}`)
	if said, _ := st.listCards(t, access, map[string]any{"card_id": "rc-files"}); !strings.HasSuffix(said, "\n  The user changes this answer in OffiCraft: writing is off for this connection.\n") {
		t.Errorf("an answer with writing off = %q", said)
	}
	st.set(t, `{"can_read":false}`)

	// Without Read a call that does not know the card as it is learns nothing of it.
	st.set(t, `{"can_write":true}`)
	st.card(t, ReplyCard{ID: "rc-open", FromMember: "mira", Summary: "還沒回", Options: one})
	for tool, id := range map[string]string{"change_answer": "rc-open", "answer_reply_card": "rc-files"} {
		_, said, isError := st.call(t, access, tool, map[string]any{"card_id": id, "version": "guessed", "options": []int{1}})
		if !isError || !strings.HasPrefix(said, "The card has changed since it was read, or the version is not the one listed with it.") {
			t.Errorf("%s with a guessed version: %v %q", tool, isError, said)
		}
	}
	if said, isError := st.listCards(t, access, nil); !isError || !strings.HasPrefix(said, "Reading is off for this connection.") {
		t.Errorf("with reading off: %v %q", isError, said)
	}
}

// Members out of reach leave no trace: no card, no count, no name.
func TestMcpCardsReach(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.task(t, Task{ID: "T-kip", Title: "x", ExecutorID: "m-kip"})
	st.card(t, ReplyCard{ID: "rc-mira", FromMember: "mira", Summary: "Mira 的卡", TaskID: "T-kip"})
	kips := st.card(t, ReplyCard{ID: "rc-kip", FromMember: "m-kip", Summary: "要保密的卡", Options: []ReplyCardOption{{Text: "好"}}})
	if said, _ := st.listCards(t, access, nil); !strings.Contains(said, "2 waiting") || !strings.Contains(said, "Kip 產品 works on the task") {
		t.Fatalf("both in reach = %q", said)
	}

	st.set(t, `{"all_members":false,"member_ids":["mira"]}`)
	said, isError := st.listCards(t, access, nil)
	if isError || !strings.Contains(said, ": 1 waiting") || !reflect.DeepEqual(listedCardIDs(said), []string{"rc-mira"}) || strings.Contains(said, "Kip") || strings.Contains(said, "works on the task") {
		t.Errorf("only Mira in reach = %v %q", isError, said)
	}
	for tool, args := range map[string]map[string]any{
		"list_reply_cards":  {"card_id": "rc-kip"},
		"send_message":      {"member": "Mira", "message": "這張是什麼", "card_id": "rc-kip", "wait": false},
		"answer_reply_card": {"card_id": "rc-kip", "version": mcpCardVersion(kips), "options": []int{1}},
		"change_answer":     {"card_id": "rc-kip", "version": mcpCardVersion(kips), "options": []int{1}},
	} {
		if _, said, isError := st.call(t, access, tool, args); !isError || !strings.HasPrefix(said, "None of the members this connection reaches has a card with this card_id.") {
			t.Errorf("%s of a card out of reach: %v %q", tool, isError, said)
		}
	}
	if _, said, isError := st.call(t, access, "send_message", map[string]any{"member": "Kip 產品", "message": "x", "card_id": "rc-mira"}); !isError || !strings.Contains(said, "It reaches: Mira.") {
		t.Errorf("asking a member out of reach: %v %q", isError, said)
	}
	if got := append(st.messages(t, "mira"), st.messages(t, "m-kip")...); len(got) != 0 || !reflect.DeepEqual(st.storedCard(t, "rc-kip"), kips) {
		t.Errorf("stored %+v, card %+v", got, st.storedCard(t, "rc-kip"))
	}
}

func TestMcpListCardsInPages(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	now := nowSecs()
	want := []string{}
	for i := range 45 {
		c := ReplyCard{ID: fmt.Sprintf("rc-%02d", i), FromMember: "mira", Summary: fmt.Sprintf("第 %d 題", i), Body: strings.Repeat("說", 1400),
			Options: []ReplyCardOption{{Text: "好"}}, CreatedTS: now - 1000}
		if i >= 25 {
			c.Status, c.AnsweredTS = "answered", now-float64(i)-0.123456
		}
		st.card(t, c)
		want = append(want, c.ID)
	}
	got, args := []string{}, map[string]any{}
	for page, more := range []string{"\n25 more. Tell the user,", "\n5 more. Tell the user,", ""} {
		said, isError := st.listCards(t, access, args)
		if isError || !strings.Contains(said, ": 25 waiting") && page == 0 || (more != "") != strings.Contains(said, " more. ") || !strings.Contains(said, more) {
			t.Fatalf("page %d: %v %q", page, isError, said)
		}
		got = append(got, listedCardIDs(said)...)
		if page == 0 {
			if full := strings.Count(said, strings.Repeat("說", 1400)); full != 8 {
				t.Errorf("%d explanations on the first page, want 8", full)
			}
			// Cards that are answered meanwhile move no other card out of the walk.
			for _, id := range got[:3] {
				if _, err := st.dal.wdb.Exec(`UPDATE reply_card SET status = 'expired', expired_ts = ? WHERE id = ?`, now-90000, id); err != nil {
					t.Fatal(err)
				}
			}
		}
		_, rest, _ := strings.Cut(said, `next="`)
		next, _, _ := strings.Cut(rest, `"`)
		args = map[string]any{"next": next}
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("listed %v\nwant   %v", got, want)
	}
}

func TestMcpAskAboutCard(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.addMember(t, "m-ida", "Ida", KindStaff)
	st.task(t, Task{ID: "T-kip", Title: "x", ExecutorID: "m-kip"})
	cardMessage := st.says(t, "mira", wireOwnerID, "哪天搬？")
	card := st.card(t, ReplyCard{ID: "rc-1", FromMember: "mira", Summary: "哪天搬？", TaskID: "T-kip", ChatMessageID: cardMessage, SnoozedUntilTS: nowSecs() + 3600})
	ask := func(member, message string) (string, bool) {
		t.Helper()
		_, said, isError := st.call(t, access, "send_message", map[string]any{"member": member, "message": message, "card_id": "rc-1", "wait": false})
		return said, isError
	}
	for member, id := range map[string]string{"Mira": "mira", "Kip 產品": "m-kip"} {
		said, isError := ask(member, "為什麼是明天")
		if isError || !strings.HasPrefix(said, "Sent to "+member+" (offline: they see messages when they are back, so no reply comes now)."+
			" It names the card, which stays as it is: this was no answer.\n\nNo reply yet.") {
			t.Errorf("asking %s: %v %q", member, isError, said)
		}
		got := st.messages(t, id)
		if len(got) != 1 || got[0].Body != "為什麼是明天" || !reflect.DeepEqual(got[0].Meta, map[string]any{"via_mcp": "Claude", "reply_to": cardMessage}) {
			t.Errorf("%s was sent %+v", member, got)
		}
	}
	if said, isError := ask("Ida", "x"); !isError || said != "This card is not Ida's: ask Mira or Kip 產品. It can also be sent without card_id. Nothing was sent." || len(st.messages(t, "m-ida")) != 0 {
		t.Errorf("asking someone else: %v %q", isError, said)
	}
	if got := st.storedCard(t, "rc-1"); !reflect.DeepEqual(got, card) {
		t.Errorf("the card is now %+v", got)
	}

	// Without Read the refusal names nobody.
	st.set(t, `{"can_read":false}`)
	if said, isError := ask("Ida", "x"); !isError || said != "This card is not Ida's. It can also be sent without card_id. Nothing was sent." {
		t.Errorf("with reading off: %v %q", isError, said)
	}
	st.set(t, `{"can_read":true}`)

	st.set(t, `{"all_members":false,"member_ids":["mira","m-ida"]}`)
	if said, isError := ask("Ida", "x"); !isError || said != "This card is not Ida's: ask Mira. It can also be sent without card_id. Nothing was sent." {
		t.Errorf("with the executor out of reach: %v %q", isError, said)
	}
}

func TestMcpChangeAnswer(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	ab := []ReplyCardOption{{Text: "甲"}, {Text: "乙"}}
	change := func(id, version string, args map[string]any) (string, bool) {
		t.Helper()
		all := map[string]any{"card_id": id, "version": version}
		for k, v := range args {
			all[k] = v
		}
		_, said, isError := st.call(t, access, "change_answer", all)
		return said, isError
	}
	two := map[string]any{"options": []int{2}}

	t.Run("the new answer replaces the whole earlier one", func(t *testing.T) {
		given := st.card(t, ReplyCard{ID: "rc-1", FromMember: "mira", Options: ab, Status: "answered", AnsweredTS: nowSecs() - 60, AnswerOptionIdxs: []int{0}, AnswerText: "快點"})
		said, isError := change("rc-1", mcpCardVersion(given), two)
		got := st.storedCard(t, "rc-1")
		if want := "Changed the user's answer to Mira's card, which is now:\n- 乙\nMira is told. Tell the user that what was already done because of the earlier answer is not undone." +
			"\nIf the user wants another answer, call change_answer with version " + mcpCardVersion(got) + "."; isError || said != want {
			t.Errorf("change_answer = %v %q\nwant %q", isError, said, want)
		}
		if got.Status != "answered" || !reflect.DeepEqual(got.AnswerOptionIdxs, []int{1}) || got.AnswerText != "" || got.AnsweredVia != "Claude" || got.AnsweredTS <= given.AnsweredTS {
			t.Errorf("stored %+v", got)
		}

		// The version it answers with works; the one read before no longer does.
		if said, isError := change("rc-1", mcpCardVersion(given), two); !isError || said != "The card has changed since it was read, or the version is not the one listed with it. "+
			"Call list_reply_cards with its card_id, read the card out to the user again, and ask again. The answer was not changed." {
			t.Errorf("an old version: %v %q", isError, said)
		}
		if said, isError := change("rc-1", mcpCardVersion(got), map[string]any{"text": "先停下，等我重新決定"}); isError || st.storedCard(t, "rc-1").AnswerText != "先停下，等我重新決定" {
			t.Errorf("the version it gave: %v %q", isError, said)
		}
	})

	t.Run("the member hears of the new answer", func(t *testing.T) {
		given := st.card(t, ReplyCard{ID: "rc-heard", FromMember: "m-kip", Options: ab, Status: "answered", AnsweredTS: nowSecs() - 60, AnswerOptionIdxs: []int{0}})
		conn, err := st.api.hub.Connect("m-kip", "m-1")
		if err != nil {
			t.Fatal(err)
		}
		if said, isError := change("rc-heard", mcpCardVersion(given), two); isError {
			t.Fatalf("change_answer = %q", said)
		}
		heard := false
		for frame := conn.pop(); frame != nil; frame = conn.pop() {
			heard = heard || strings.Contains(string(frame), `"topic":"reply_card"`) && strings.Contains(string(frame), `"rc-heard"`)
		}
		if !heard {
			t.Error("the member who opened the card got no reply_card event")
		}
	})

	t.Run("a card that asks the user to do something", func(t *testing.T) {
		card := st.card(t, ReplyCard{ID: "rc-do", FromMember: "mira", Kind: "action", Options: ab, Status: "answered", AnsweredTS: nowSecs(), AnswerOptionIdxs: []int{0}})
		said, isError := change("rc-do", mcpCardVersion(card), two)
		if got := st.storedCard(t, "rc-do"); isError || !reflect.DeepEqual(got.AnswerOptionIdxs, []int{1}) {
			t.Errorf("%v %q, stored %+v", isError, said, got)
		}
	})

	t.Run("refused changes store nothing", func(t *testing.T) {
		now := nowSecs()
		for name, c := range map[string]struct {
			card ReplyCard
			args map[string]any
			want string
		}{
			"waiting":         {ReplyCard{Options: ab}, two, "This card has no answer yet: answer_reply_card answers it."},
			"expired":         {ReplyCard{Options: ab, Status: "expired", ExpiredTS: now}, two, "This card has expired. The member opens a new one if the question still matters."},
			"secret":          {ReplyCard{Kind: "secret", Status: "answered", AnsweredTS: now}, map[string]any{"text": "x"}, "This kind of card can only be answered in OffiCraft: the user does it there."},
			"two on a single": {ReplyCard{Options: ab, Status: "answered", AnsweredTS: now}, map[string]any{"options": []int{1, 2}}, "The answer does not fit the card: choose from its numbered options, no more than it takes, or give text."},
		} {
			c.card.ID, c.card.FromMember = "rc-x-"+strings.ReplaceAll(name, " ", "-"), "mira"
			card := st.card(t, c.card)
			if said, isError := change(card.ID, mcpCardVersion(card), c.args); !isError || said != c.want+" The answer was not changed." {
				t.Errorf("%s: %v %q", name, isError, said)
			}
			if got := st.storedCard(t, card.ID); !reflect.DeepEqual(got, card) {
				t.Errorf("%s stored %+v", name, got)
			}
		}
		given := st.card(t, ReplyCard{ID: "rc-off", FromMember: "mira", Options: ab, Status: "answered", AnsweredTS: now})
		st.set(t, `{"can_write":false}`)
		if said, isError := change("rc-off", mcpCardVersion(given), two); !isError || said != mcpWriteOff+" The answer was not changed." || !reflect.DeepEqual(st.storedCard(t, "rc-off"), given) {
			t.Errorf("writing off: %v %q", isError, said)
		}
	})
}

// A card the owner set aside is not brought up when they talk to the member.
func TestMcpConnectLeavesCardsForLater(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	st.card(t, ReplyCard{ID: "rc-later", FromMember: "mira", Summary: "之後再說", SnoozedUntilTS: nowSecs() + 3600})
	st.card(t, ReplyCard{ID: "rc-kip", FromMember: "m-kip", Summary: "Kip 的", SnoozedUntilTS: nowSecs() + 3600})
	_, said, isError := st.call(t, access, "connect_member", map[string]any{"member": "Mira"})
	if isError || strings.Contains(said, "之後再說") || !strings.Contains(said, "\nNo reply card waits for the user's answer.\n\nSet aside by the user for later: 1. list_reply_cards with which=later lists them.\n") {
		t.Errorf("connect_member = %v %q", isError, said)
	}
}

// A card that comes back from later while the user goes through the pages is
// still read out, in the list it was in on the first page.
func TestMcpCardsComeBackBetweenPages(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	now := nowSecs()
	for i := range 21 {
		st.card(t, ReplyCard{ID: fmt.Sprintf("rc-%02d", i), FromMember: "mira", CreatedTS: now - 100})
	}
	st.card(t, ReplyCard{ID: "rc-later", FromMember: "mira", CreatedTS: now - 200, SnoozedUntilTS: now + 3600})
	said, _ := st.listCards(t, access, nil)
	_, rest, _ := strings.Cut(said, `next="`)
	next, _, _ := strings.Cut(rest, `"`)
	if _, err := st.dal.wdb.Exec(`UPDATE reply_card SET snoozed_until_ts = ? WHERE id = 'rc-later'`, nowSecs()); err != nil {
		t.Fatal(err)
	}
	said, isError := st.listCards(t, access, map[string]any{"next": next})
	if got := listedCardIDs(said); isError || !reflect.DeepEqual(got, []string{"rc-20", "rc-later"}) {
		t.Errorf("the second page lists %v: %q", got, said)
	}
}

func TestMcpSetCardAside(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	aside := func(id string, args map[string]any) (string, bool) {
		t.Helper()
		all := map[string]any{"card_id": id}
		for k, v := range args {
			all[k] = v
		}
		_, said, isError := st.call(t, access, "set_card_aside", all)
		return said, isError
	}
	at := func(ts float64) string { return time.Unix(int64(ts), 0).Format("2006-01-02 15:04") }

	t.Run("until a time on the clock, moved by hours, and back", func(t *testing.T) {
		st.card(t, ReplyCard{ID: "rc-1", FromMember: "mira", Summary: "哪一天？", Options: []ReplyCardOption{{Text: "甲"}}})
		conn, err := st.api.hub.Connect("mira", "m-1")
		if err != nil {
			t.Fatal(err)
		}
		tomorrow := time.Now().AddDate(0, 0, 1).Truncate(time.Minute)
		said, isError := aside("rc-1", map[string]any{"until": tomorrow.Format("2006-01-02 15:04")})
		if got := st.storedCard(t, "rc-1"); isError || got.SnoozedUntilTS != float64(tomorrow.Unix()) || got.Status != "waiting" ||
			!strings.HasPrefix(said, "Set Mira's card aside until "+tomorrow.Format("2006-01-02 15:04:05 -07:00")+"; it is now "+time.Now().Format("2006-01-02 ")) ||
			!strings.HasSuffix(said, ". It then waits for the user's answer again.") {
			t.Errorf("until: %v %q, stored %+v", isError, said, got)
		}
		if said, _ := st.listCards(t, access, map[string]any{"which": "later"}); !strings.Contains(said, "哪一天？") {
			t.Errorf("it is not in the list for later: %q", said)
		}
		for frame := conn.pop(); frame != nil; frame = conn.pop() {
			if strings.Contains(string(frame), `"rc-1"`) {
				t.Errorf("the member was told: %s", frame)
			}
		}

		before := nowSecs()
		if said, isError := aside("rc-1", map[string]any{"in_hours": 1.5}); isError {
			t.Errorf("in_hours: %q", said)
		}
		if got := st.storedCard(t, "rc-1").SnoozedUntilTS; got < before+5400 || got > nowSecs()+5400 {
			t.Errorf("in 1.5 hours is stored as %f, called at %f", got, before)
		}
		if said, isError := aside("rc-1", map[string]any{"in_hours": 0}); isError || said != "Mira's card waits for the user's answer again." || st.storedCard(t, "rc-1").SnoozedUntilTS != 0 {
			t.Errorf("back: %v %q", isError, said)
		}
	})

	t.Run("the other kinds of card", func(t *testing.T) {
		for _, kind := range []string{"secret", "action"} {
			st.card(t, ReplyCard{ID: "rc-" + kind, Kind: kind, FromMember: "mira", Summary: "Q"})
			if said, isError := aside("rc-"+kind, map[string]any{"in_hours": 1}); isError || st.storedCard(t, "rc-"+kind).SnoozedUntilTS == 0 {
				t.Errorf("%s: %v %q", kind, isError, said)
			}
		}
	})

	t.Run("refused, and nothing stored", func(t *testing.T) {
		now := nowSecs()
		badTime := "Give either until, as YYYY-MM-DD HH:MM, or in_hours. The time must be later than now and at most 90 days ahead; it is now "
		for name, c := range map[string]struct {
			card ReplyCard
			args map[string]any
			want string
		}{
			"no time":          {ReplyCard{}, nil, badTime},
			"both":             {ReplyCard{}, map[string]any{"until": at(now + 7200), "in_hours": 2}, badTime},
			"past":             {ReplyCard{}, map[string]any{"until": at(now - 7200)}, badTime},
			"negative":         {ReplyCard{}, map[string]any{"in_hours": -1}, badTime},
			"over 90 days":     {ReplyCard{}, map[string]any{"in_hours": 90*24 + 1}, badTime},
			"not a time":       {ReplyCard{}, map[string]any{"until": "tomorrow"}, badTime},
			"answered":         {ReplyCard{Status: "answered", AnsweredTS: now}, map[string]any{"in_hours": 1}, "This card no longer waits for an answer: it is answered."},
			"expired":          {ReplyCard{Status: "expired", ExpiredTS: now}, map[string]any{"in_hours": 1}, "This card no longer waits for an answer: it is expired."},
			"out of its reach": {ReplyCard{FromMember: "m-gone"}, map[string]any{"in_hours": 1}, mcpCardGone},
		} {
			c.card.ID = "rc-x-" + strings.ReplaceAll(name, " ", "-")
			if c.card.FromMember == "" {
				c.card.FromMember = "mira"
			}
			card := st.card(t, c.card)
			if said, isError := aside(card.ID, c.args); !isError || !strings.HasPrefix(said, c.want) || !strings.HasSuffix(said, " Nothing was changed.") {
				t.Errorf("%s: %v %q", name, isError, said)
			}
			if got := st.storedCard(t, card.ID); !reflect.DeepEqual(got, card) {
				t.Errorf("%s stored %+v", name, got)
			}
		}
		if said, isError := aside("rc-none", map[string]any{"in_hours": 1}); !isError || said != mcpCardGone+" Nothing was changed." {
			t.Errorf("no such card: %v %q", isError, said)
		}
		card := st.card(t, ReplyCard{ID: "rc-off", FromMember: "mira"})
		st.set(t, `{"can_write":false}`)
		if said, isError := aside("rc-off", map[string]any{"in_hours": 1}); !isError || said != mcpWriteOff+" Nothing was changed." || !reflect.DeepEqual(st.storedCard(t, "rc-off"), card) {
			t.Errorf("writing off: %v %q", isError, said)
		}
	})
}

func TestMcpExpireCard(t *testing.T) {
	st := newMcpStack(t)
	access, _ := st.connect(t, "Claude")
	expire := func(card ReplyCard) (string, bool) {
		t.Helper()
		_, said, isError := st.call(t, access, "expire_reply_card", map[string]any{"card_id": card.ID, "version": mcpCardVersion(card)})
		return said, isError
	}

	t.Run("any waiting card, and the member is told", func(t *testing.T) {
		conn, err := st.api.hub.Connect("mira", "m-1")
		if err != nil {
			t.Fatal(err)
		}
		for _, kind := range []string{"decision", "action", "secret"} {
			card := st.card(t, ReplyCard{ID: "rc-" + kind, Kind: kind, FromMember: "mira", Summary: "Q", SnoozedUntilTS: nowSecs() + 3600})
			before := nowSecs()
			said, isError := expire(card)
			if want := "Marked Mira's card expired, without an answer. Mira is told. The member opens a new one if the question still matters."; isError || said != want {
				t.Errorf("%s: %v %q, want %q", kind, isError, said, want)
			}
			if got := st.storedCard(t, card.ID); got.Status != "expired" || got.ExpiredTS < before || got.AnsweredTS != 0 || got.SnoozedUntilTS != 0 {
				t.Errorf("%s stored %+v", kind, got)
			}
			heard := false
			for frame := conn.pop(); frame != nil; frame = conn.pop() {
				heard = heard || strings.Contains(string(frame), `"topic":"reply_card"`) && strings.Contains(string(frame), `"`+card.ID+`"`)
			}
			if !heard {
				t.Errorf("%s: the member got no reply_card event", kind)
			}
		}
	})

	t.Run("refused, and nothing stored", func(t *testing.T) {
		now := nowSecs()
		for name, c := range map[string]struct {
			card ReplyCard
			want string
		}{
			"answered":          {ReplyCard{Status: "answered", AnsweredTS: now}, "This card no longer waits for an answer: it is answered."},
			"a provided secret": {ReplyCard{Kind: "secret", Status: "answered", AnsweredTS: now, SecretProvidedTS: now}, "This card no longer waits for an answer: it is answered."},
			"expired":           {ReplyCard{Status: "expired", ExpiredTS: now}, "This card no longer waits for an answer: it is expired."},
			"out of its reach":  {ReplyCard{FromMember: "m-gone"}, mcpCardGone},
		} {
			c.card.ID = "rc-x-" + strings.ReplaceAll(name, " ", "-")
			if c.card.FromMember == "" {
				c.card.FromMember = "mira"
			}
			card := st.card(t, c.card)
			if said, isError := expire(card); !isError || said != c.want+" Nothing was changed." {
				t.Errorf("%s: %v %q", name, isError, said)
			}
			if got := st.storedCard(t, card.ID); !reflect.DeepEqual(got, card) {
				t.Errorf("%s stored %+v", name, got)
			}
		}
		card := st.card(t, ReplyCard{ID: "rc-off", FromMember: "mira"})
		if _, said, isError := st.call(t, access, "expire_reply_card", map[string]any{"card_id": "rc-off", "version": "0"}); !isError || said != mcpCardChanged+" Nothing was changed." {
			t.Errorf("another version: %v %q", isError, said)
		}
		st.set(t, `{"can_write":false}`)
		if said, isError := expire(card); !isError || said != mcpWriteOff+" Nothing was changed." || !reflect.DeepEqual(st.storedCard(t, "rc-off"), card) {
			t.Errorf("writing off: %v %q", isError, said)
		}
	})
}
