package main

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

type attachmentsStack struct {
	api   *apiServer
	h     http.Handler
	d     *DAL
	owner string
	mira  string
}

func newAttachmentsStack(t *testing.T) attachmentsStack {
	t.Helper()
	api, h, d, owner := newAPITestServer(t)
	return attachmentsStack{api, h, d, owner, apiTestAgentToken(t, api, seedMiraID, "")}
}

func (st attachmentsStack) file(t *testing.T, id, mime, name string) map[string]any {
	t.Helper()
	if err := st.d.PutChatAttachment(ChatAttachment{ID: id, Mime: mime, Filename: &name, Data: []byte("bytes of " + id)}); err != nil {
		t.Fatal(err)
	}
	return dalAttRef(id, mime, name)
}

func (st attachmentsStack) act(t *testing.T, action, token string, ids ...string) (int, map[string]any) {
	t.Helper()
	return apiJSON(t, st.h, "POST", "/api/attachments/"+action, token, `{"ids":["`+strings.Join(ids, `","`)+`"]}`)
}

func (st attachmentsStack) must(t *testing.T, action, token string, ids ...string) []any {
	t.Helper()
	status, data := st.act(t, action, token, ids...)
	if status != 200 {
		t.Fatalf("%s %v: %d %v", action, ids, status, data)
	}
	return data["attachments"].([]any)
}

func (st attachmentsStack) get(t *testing.T, target string) any {
	t.Helper()
	return st.getAs(t, st.owner, target)
}

func (st attachmentsStack) getAs(t *testing.T, token, target string) (data any) {
	t.Helper()
	rec := apiRequest(t, st.h, "GET", target, token, "")
	if err := json.Unmarshal(rec.Body.Bytes(), &data); err != nil || rec.Code != 200 {
		t.Fatalf("GET %s: %d %s", target, rec.Code, rec.Body)
	}
	return data
}

// usedEverywhere stores att-0123456789ab and puts it in a message from kip, in both sides
// of a reply card, and in the current and two earlier versions of a deliverable.
func (st attachmentsStack) usedEverywhere(t *testing.T) {
	t.Helper()
	ref := st.file(t, "att-0123456789ab", "application/pdf", "合約.pdf")
	opener := dalChatWithAtts("c-card", "kip", wireOwnerID, 200, ref)
	opener.Meta["reply_card_id"] = "rc-1"
	dalPutChats(t, st.d, dalChatWithAtts("c-1", "kip", wireOwnerID, 100, ref), opener)
	if err := st.d.PutReplyCard(ReplyCard{ID: "rc-1", FromMember: "kip", Kind: "decision", SelectMode: "single",
		Summary: "Sign it?", Status: replyCardStatusAnswered, CreatedTS: 200, AnsweredTS: 201, ChatMessageID: "c-card",
		Attachments: []any{ref}, AnswerAttachments: []any{ref}}); err != nil {
		t.Fatal(err)
	}
	dalPutTask(t, st.d, windowOpenTask("T-1"))
	art := TaskArtifact{ID: "ta-1", TaskID: "T-1", Kind: "file", AttachmentID: "att-0123456789ab", CreatedTS: 300, CreatedBy: "kip"}
	if err := st.d.PutTaskArtifact(art); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if replaced, err := st.d.ReplaceTaskArtifactMintingBlob(art, nil); err != nil || !replaced {
			t.Fatalf("%v %v", replaced, err)
		}
	}
}

func attachmentsTestDeleted(by string) map[string]any {
	return map[string]any{"ts": apiAnyNumber, "by": by, "restorable_until": apiAnyNumber}
}

func TestListAttachmentUses(t *testing.T) {
	st := newAttachmentsStack(t)
	st.usedEverywhere(t)
	st.file(t, "att-doc", "text/plain", "runbook.md")
	st.file(t, "att-doc-old", "text/plain", "old.md")
	dalCreateSharedDoc(t, st.d, dalTestSharedDoc("sd-1", "att-doc-old"))
	if err := st.d.ReplaceSharedDoc(SharedDocReplacement{ID: "sd-1", AttachmentID: "att-doc"}, nil); err != nil {
		t.Fatal(err)
	}
	st.file(t, "att-unused", "image/png", "")
	st.file(t, "att-link", linkTargetMime, "")
	gone := dalChatWithAtts("c-gone", wireOwnerID, seedMiraID, 400, st.file(t, "att-gone", "image/png", "p.png"))
	gone.DeletedTS = 500
	dalPutChats(t, st.d, gone)

	entry := func(id, filename, mime, reason, text string, more map[string]any) map[string]any {
		e := map[string]any{"id": id, "filename": filename, "mime": mime, "deletable": reason == "",
			"reason": reason, "reason_text": text,
			"chats": []any{}, "reply_cards": []any{}, "tasks": []any{}, "collection": []any{}}
		for k, v := range more {
			e[k] = v
		}
		return e
	}
	places := map[string]any{
		"chats": []any{map[string]any{"message_id": "c-1", "from": "kip", "from_name": "Kip",
			"to": "owner", "to_name": "", "ts": 100, "message_deleted": false}},
		"reply_cards": []any{
			map[string]any{"card_id": "rc-1", "summary": "Sign it?", "side": "question"},
			map[string]any{"card_id": "rc-1", "summary": "Sign it?", "side": "answer"}},
		"tasks": []any{
			map[string]any{"task_id": "T-1", "title": windowOpenTask("T-1").Title, "artifact_id": "ta-1", "version": "current"},
			map[string]any{"task_id": "T-1", "title": windowOpenTask("T-1").Title, "artifact_id": "ta-1", "version": "earlier"}},
	}
	inCollection := func(id, version string) map[string]any {
		return entry(id, map[string]string{"current": "runbook.md", "earlier": "old.md"}[version], "text/plain", "collection",
			"attachment '"+id+"' is in Collection: the owner must delete it there first, then it can be deleted here",
			map[string]any{"collection": []any{map[string]any{"doc_id": "sd-1", "name": "Runbook", "version": version}}})
	}
	want := []any{
		entry("att-0123456789ab", "合約.pdf", "application/pdf", "", "", places),
		inCollection("att-doc", "current"),
		inCollection("att-doc-old", "earlier"),
		entry("att-unused", "", "image/png", "", "", nil),
		entry("att-link", "", "text/uri-list", "link", "attachment 'att-link' is a link, not a file", nil),
		entry("ava-1", "", "", "avatar", "attachment 'ava-1' is an avatar: it is changed in the avatar settings", nil),
		entry("att-none", "", "", "not_found", "attachment 'att-none' not found", nil),
		entry("att-gone", "p.png", "image/png", "", "", map[string]any{"chats": []any{map[string]any{
			"message_id": "c-gone", "from": "owner", "from_name": "", "to": "mira", "to_name": "Mira", "ts": 400, "message_deleted": true}}}),
	}
	ids := []string{"att-0123456789ab", "att-doc", "att-doc-old", "att-unused", "att-link", "ava-1", "att-none", "att-gone", "att-0123456789ab"}
	apiWantValue(t, "uses", st.must(t, "uses", st.mira, ids...), want)

	st.must(t, "delete", st.owner, "att-0123456789ab")
	places["deleted"] = attachmentsTestDeleted("owner")
	apiWantValue(t, "uses of a deleted file", st.must(t, "uses", st.owner, "att-0123456789ab"),
		[]any{entry("att-0123456789ab", "合約.pdf", "application/pdf", "", "", places)})
}

func TestAttachmentActionsRefuseTheRequest(t *testing.T) {
	st := newAttachmentsStack(t)
	kip := apiTestAgentToken(t, st.api, apiTestPlainAgentID, "")
	many := make([]string, 101)
	for i := range many {
		many[i] = fmt.Sprintf("att-%d", i)
	}
	for _, action := range []string{"uses", "delete", "restore"} {
		t.Run(action, func(t *testing.T) {
			if status, data := st.act(t, action, kip, "att-0123456789ab"); status != 403 {
				t.Fatalf("an ordinary member: want 403, got %d %v", status, data)
			}
			status, data := apiJSON(t, st.h, "POST", "/api/attachments/"+action, st.owner, `{"ids":[]}`)
			if status != 422 {
				t.Fatalf("no ids: want 422, got %d", status)
			}
			apiWantError(t, data, "validation_error", "ids must name at least one attachment")
			status, data = st.act(t, action, st.owner, many...)
			if status != 422 {
				t.Fatalf("101 ids: want 422, got %d", status)
			}
			apiWantError(t, data, "validation_error", "ids may name at most 100 attachments, got 101")
		})
	}
	if got := st.must(t, "uses", st.owner, many[:100]...); len(got) != 100 {
		t.Fatalf("100 ids: got %d entries", len(got))
	}
}

func TestDeletedFilesAreMarkedWhereverTheyAppear(t *testing.T) {
	st := newAttachmentsStack(t)
	st.usedEverywhere(t)
	served := func(deleted map[string]any) map[string]any {
		att := map[string]any{"id": "att-0123456789ab", "url": "/api/chat/attachment/att-0123456789ab", "filename": "合約.pdf",
			"mime": "application/pdf", "is_image": false}
		if deleted != nil {
			att["deleted"] = deleted
		}
		return att
	}
	wantMark := func(t *testing.T, deleted map[string]any) {
		t.Helper()
		page := st.get(t, "/api/chat?with=kip").(map[string]any)["messages"].([]any)
		if len(page) != 2 {
			t.Fatalf("got %d messages", len(page))
		}
		for _, m := range page {
			apiWantValue(t, "chat", m.(map[string]any)["attachments"], []any{served(deleted)})
		}
		card := st.get(t, "/api/reply-cards/rc-1").(map[string]any)
		apiWantValue(t, "question", card["attachments"], []any{served(deleted)})
		apiWantValue(t, "answer", card["answer"].(map[string]any)["attachments"], []any{served(deleted)})
		gallery := st.get(t, "/api/chat/attachments?with=kip").([]any)
		if len(gallery) != 2 {
			t.Fatalf("got %d gallery rows", len(gallery))
		}
		for i, id := range []string{"c-card", "c-1"} {
			row := served(deleted)
			for k, v := range map[string]any{"message_id": id, "from": "kip", "from_name": "Kip", "to": "owner", "ts": apiAnyNumber} {
				row[k] = v
			}
			apiWantValue(t, "gallery", gallery[i], row)
		}
		current := map[string]any{"id": "ta-1", "kind": "file", "attachment_id": "att-0123456789ab", "name": "合約.pdf",
			"filename": "合約.pdf", "description": "", "url": "/api/chat/attachment/att-0123456789ab", "mime": "application/pdf",
			"created_ts": 300, "created_by": "kip", "version_count": 3}
		earlier := map[string]any{"id": apiAnyNumber, "kind": "file", "attachment_id": "att-0123456789ab", "name": "",
			"filename": "合約.pdf", "description": "", "url": "/api/chat/attachment/att-0123456789ab", "mime": "application/pdf",
			"is_image": false, "created_ts": 300, "created_by": "kip"}
		if deleted != nil {
			for _, row := range []map[string]any{current, earlier} {
				row["deleted"], row["url"] = deleted, ""
			}
		}
		apiWantValue(t, "artifacts", st.get(t, "/api/tasks/T-1/artifacts").(map[string]any)["artifacts"], []any{current})
		apiWantValue(t, "artifact versions", st.get(t, "/api/tasks/T-1/artifact/ta-1/history"), []any{earlier, earlier})
		resume := st.getAs(t, apiTestAgentToken(t, st.api, "kip", ""), "/api/resume-summary").(map[string]any)
		if len(resume["chat"].([]any)) != 2 {
			t.Fatalf("got %v", resume["chat"])
		}
		for _, m := range resume["chat"].([]any) {
			apiWantValue(t, "wake snapshot", m.(map[string]any)["attachments"], []any{served(deleted)})
		}
	}
	change := map[string]any{"id": "att-0123456789ab", "filename": "合約.pdf", "mime": "application/pdf"}
	frames := func(trigger string) []map[string]any {
		frame := func(topic, key string, payload map[string]any) map[string]any {
			return map[string]any{"seq": apiAnyNumber, "topic": topic, "op": "patch", "ts": apiAnyNumber, "trigger": trigger,
				"data": map[string]any{"entity": topic, "key": "owner::" + key, "epoch": apiAnyNumber, "deleted": false, "payload": payload}}
		}
		return []map[string]any{
			frame("chat", "kip::owner", map[string]any{"from": "kip", "to": "owner", "files_changed_in": []any{"c-1", "c-card"}}),
			frame("reply_card", "rc-1", map[string]any{"id": "rc-1", "from": "kip", "status": "answered", "task_executor": ""}),
			frame("task", "T-1", map[string]any{"id": "T-1", "status": "in_progress", "priority": windowOpenTask("T-1").Priority}),
		}
	}
	wantMark(t, nil)
	cockpit, kip := apiTestListen(t, st.api, ""), apiTestListen(t, st.api, "kip")

	got := st.must(t, "delete", st.mira, "att-0123456789ab")
	change["deleted"] = attachmentsTestDeleted("mira")
	apiWantValue(t, "delete", got, []any{change})
	cockpit.wantFrames(frames("mira")...)
	mark := got[0].(map[string]any)["deleted"].(map[string]any)
	if kept := mark["restorable_until"].(float64) - mark["ts"].(float64); kept != 7*24*3600 {
		t.Fatalf("restorable for %v seconds", kept)
	}
	wantMark(t, mark)

	// Asked again, the first deletion stands and no screen has anything to read.
	apiWantValue(t, "delete again", st.must(t, "delete", st.owner, "att-0123456789ab"),
		[]any{map[string]any{"id": "att-0123456789ab", "filename": "合約.pdf", "mime": "application/pdf", "deleted": mark}})
	cockpit.wantFrames()

	delete(change, "deleted")
	apiWantValue(t, "restore", st.must(t, "restore", st.owner, "att-0123456789ab"), []any{change})
	cockpit.wantFrames(frames("owner")...)
	wantMark(t, nil)
	apiWantValue(t, "restore again", st.must(t, "restore", st.owner, "att-0123456789ab"), []any{change})
	cockpit.wantFrames()
	kip.wantFrames()

	st.must(t, "delete", st.owner, "att-0123456789ab")
	if _, err := st.d.purgeExpiredAttachmentDeletions(nowSecs() + 8*24*3600); err != nil {
		t.Fatal(err)
	}
	wantMark(t, map[string]any{"ts": apiAnyNumber, "by": "owner", "restorable_until": nil})
	status, data := st.act(t, "restore", st.owner, "att-0123456789ab")
	if status != 409 {
		t.Fatalf("want 409, got %d", status)
	}
	apiWantError(t, data, "conflict", "nothing was restored: attachment 'att-0123456789ab' was deleted more than 7 days ago and is gone for good")
}

func TestDeletingFilesTellsEachConversationOnce(t *testing.T) {
	st := newAttachmentsStack(t)
	a, b := st.file(t, "att-aaaaaaaaaaaa", "text/plain", "a.txt"), st.file(t, "att-bbbbbbbbbbbb", "text/plain", "b.txt")
	dalPutChats(t, st.d,
		dalChatWithAtts("c-1", "kip", wireOwnerID, 1, a), dalChatWithAtts("c-2", wireOwnerID, "kip", 2, a, b),
		dalChatWithAtts("c-3", "mira", "kip", 3, b), dalChatWithAtts("c-4", "kip", wireOwnerID, 4))
	cockpit := apiTestListen(t, st.api, "")
	told := func(one, other string, ids ...any) map[string]any {
		return map[string]any{"seq": apiAnyNumber, "topic": "chat", "op": "patch", "ts": apiAnyNumber, "trigger": "owner",
			"data": map[string]any{"entity": "chat", "key": "owner::" + one + "::" + other, "epoch": apiAnyNumber, "deleted": false,
				"payload": map[string]any{"from": one, "to": other, "files_changed_in": ids}}}
	}
	for _, act := range []string{"delete", "restore"} {
		st.must(t, act, st.owner, "att-aaaaaaaaaaaa", "att-bbbbbbbbbbbb")
		cockpit.wantFrames(told("kip", "mira", "c-3"), told("kip", "owner", "c-1", "c-2"))
	}
}

func TestDeletingAMessageAnswersWithItsDeletedFileMarked(t *testing.T) {
	st := newAttachmentsStack(t)
	dalPutChats(t, st.d, dalChatWithAtts("c-1", wireOwnerID, "kip", nowSecs(), st.file(t, "att-0123456789ab", "text/plain", "a.txt")))
	st.must(t, "delete", st.owner, "att-0123456789ab")
	status, data := apiJSON(t, st.h, "DELETE", "/api/chat/c-1", st.owner, "")
	if status != 200 {
		t.Fatalf("want 200, got %d %v", status, data)
	}
	apiWantValue(t, "attachments", data["attachments"], []any{map[string]any{
		"id": "att-0123456789ab", "url": "/api/chat/attachment/att-0123456789ab", "filename": "a.txt",
		"mime": "text/plain", "is_image": false, "deleted": attachmentsTestDeleted("owner")}})
}

func TestOneBadIdInABatchChangesNothing(t *testing.T) {
	st := newAttachmentsStack(t)
	st.usedEverywhere(t)
	st.file(t, "att-doc", "text/plain", "runbook.md")
	dalCreateSharedDoc(t, st.d, dalTestSharedDoc("sd-1", "att-doc"))
	st.file(t, "att-link", linkTargetMime, "")
	if err := st.d.ReplaceOwnerAvatar(ChatAttachment{ID: "ava-owner", Mime: "image/png", Data: []byte("face")}); err != nil {
		t.Fatal(err)
	}
	cockpit := apiTestListen(t, st.api, "")
	for _, tc := range []struct {
		name, action string
		ids          []string
		status       int
		code, want   string
	}{
		{"unknown", "delete", []string{"att-0123456789ab", "att-none"}, 404, "not_found", "nothing was deleted: attachment 'att-none' not found"},
		{"in Collection", "delete", []string{"att-0123456789ab", "att-doc"}, 409, "conflict", "nothing was deleted: attachment 'att-doc' is in Collection: the owner must delete it there first, then it can be deleted here"},
		{"link", "delete", []string{"att-0123456789ab", "att-link"}, 409, "conflict", "nothing was deleted: attachment 'att-link' is a link, not a file"},
		{"avatar, and every problem is named", "delete", []string{"att-none", "att-0123456789ab", "ava-owner"}, 409, "conflict",
			"nothing was deleted: attachment 'att-none' not found; attachment 'ava-owner' is an avatar: it is changed in the avatar settings"},
		{"restoring an unknown one", "restore", []string{"att-0123456789ab", "att-none"}, 404, "not_found", "nothing was restored: attachment 'att-none' not found"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if tc.action == "restore" {
				st.must(t, "delete", st.owner, "att-0123456789ab")
				cockpit = apiTestListen(t, st.api, "")
			}
			before := attachmentsTestCounts(t, st.d)
			status, data := st.act(t, tc.action, st.owner, tc.ids...)
			if status != tc.status {
				t.Fatalf("want %d, got %d %v", tc.status, status, data)
			}
			apiWantError(t, data, tc.code, tc.want)
			if after := attachmentsTestCounts(t, st.d); after != before {
				t.Fatalf("files stored and deleted: %v before, %v after", before, after)
			}
			cockpit.wantFrames()
		})
	}
}

// attachmentsTestCounts is how many files are stored and how many are deleted.
func attachmentsTestCounts(t *testing.T, d *DAL) (counts [2]int) {
	t.Helper()
	if err := d.attachments.r.QueryRow(`SELECT (SELECT COUNT(*) FROM attachment JOIN attachment_content USING (id)),
		(SELECT COUNT(*) FROM attachment_deletion JOIN attachment_deletion_content USING (id))`).
		Scan(&counts[0], &counts[1]); err != nil {
		t.Fatal(err)
	}
	return counts
}

func TestADeletedFileCannotBeOpenedOrAttached(t *testing.T) {
	st := newAttachmentsStack(t)
	st.usedEverywhere(t)
	_, link := apiJSON(t, st.h, "GET", "/api/chat/attachments/att-0123456789ab/share-link", st.owner, "")
	shared, _ := link["url"].(string)
	_, link = apiJSON(t, st.h, "GET", "/api/diff/share-link?before=att-0123456789ab&after=att-0123456789ab", st.owner, "")
	compare, err := url.Parse(link["url"].(string))
	if err != nil {
		t.Fatal(err)
	}
	pair := "/api/diff?" + compare.RawQuery
	artifact := `{"kind":"file","name":"n","attachment_id":"att-0123456789ab"}`

	st.must(t, "delete", st.owner, "att-0123456789ab")
	const deleted = "attachment 'att-0123456789ab' was deleted"
	for _, tc := range []struct {
		method, target, token, body string
		status                      int
		code                        string
	}{
		{"GET", "/api/chat/attachment/att-0123456789ab", st.owner, "", 404, "not_found"},
		{"GET", shared, "", "", 404, "not_found"},
		{"GET", "/api/chat/attachments/att-0123456789ab/share-link", st.owner, "", 404, "not_found"},
		{"POST", "/api/chat", st.owner, `{"to":"kip","body":"see","attachments":[{"id":"att-0123456789ab"}]}`, 400, "validation_error"},
		{"POST", "/api/tasks/T-1/message", st.owner, `{"body":"see","attachments":[{"id":"att-0123456789ab"}]}`, 400, "validation_error"},
		{"POST", "/api/reply-cards", st.mira, `{"kind":"decision","summary":"s","linked_task":null,"options":[{"text":"a"},{"text":"b"}],"attachments":[{"id":"att-0123456789ab"}]}`, 400, "validation_error"},
		{"POST", "/api/tasks/T-1/artifact", st.owner, artifact, 400, "validation_error"},
		{"POST", "/api/tasks/T-1/artifact/ta-1/replace", st.owner, `{"attachment_id":"att-0123456789ab"}`, 400, "validation_error"},
		{"POST", "/api/shared-docs", st.owner, artifact, 400, "validation_error"},
		{"POST", "/api/themes/import", st.owner, `{"attachment_id":"att-0123456789ab"}`, 400, "validation_error"},
	} {
		status, data := apiJSON(t, st.h, tc.method, tc.target, tc.token, tc.body)
		if status != tc.status {
			t.Errorf("%s %s: want %d, got %d %v", tc.method, tc.target, tc.status, status, data)
			continue
		}
		apiWantError(t, data, tc.code, deleted)
	}
	status, data := apiJSON(t, st.h, "GET", pair, "", "")
	side := map[string]any{"address": "att-0123456789ab", "gone": true, "gone_reason": deleted}
	if status != 200 {
		t.Fatalf("the comparison: %d %v", status, data)
	}
	apiWantBody(t, data, map[string]any{"before": side, "after": side})

	st.must(t, "restore", st.owner, "att-0123456789ab")
	for _, target := range []string{shared, pair} {
		if rec := apiRequest(t, st.h, "GET", target, "", ""); rec.Code != 200 || !strings.Contains(rec.Body.String(), "bytes of att-0123456789ab") {
			t.Errorf("after the restore, %s: %d %s", target, rec.Code, rec.Body)
		}
	}
	if status, data := apiJSON(t, st.h, "POST", "/api/shared-docs", st.owner, artifact); status != 200 {
		t.Errorf("attaching the restored file: %d %v", status, data)
	}
}

func TestAFileDeletedWhileItIsBeingAttachedIsRefused(t *testing.T) {
	for _, tc := range []struct{ name, target, body, count string }{
		{"a new deliverable", "/api/tasks/T-1/artifact", `{"kind":"file","name":"n","attachment_id":"att-2"}`, `SELECT COUNT(*) FROM task_artifact WHERE attachment_id = 'att-2'`},
		{"a new version", "/api/tasks/T-1/artifact/ta-1/replace", `{"attachment_id":"att-2"}`, `SELECT COUNT(*) FROM task_artifact WHERE attachment_id = 'att-2'`},
		{"a new file in Collection", "/api/shared-docs", `{"kind":"file","name":"n","attachment_id":"att-2"}`, `SELECT COUNT(*) FROM shared_doc WHERE attachment_id = 'att-2'`},
		{"a new version in Collection", "/api/shared-docs/sd-1/replace", `{"attachment_id":"att-2"}`, `SELECT COUNT(*) FROM shared_doc WHERE attachment_id = 'att-2'`},
		{"a new reply card", "/api/reply-cards", `{"kind":"decision","summary":"s","options":[{"text":"o"}],"attachments":[{"id":"att-2"}],"linked_task":null}`, `SELECT COUNT(*) FROM reply_card`},
		{"a new reply card about a task", "/api/reply-cards", `{"kind":"decision","summary":"s","options":[{"text":"o"}],"attachments":[{"id":"att-2"}],"linked_task":null,"about_task_id":"T-1"}`, `SELECT COUNT(*) FROM reply_card`},
		{"a new reply card a step waits for", "/api/reply-cards", `{"kind":"decision","summary":"s","options":[{"text":"o"}],"attachments":[{"id":"att-2"}],"linked_task":{"task_id":"T-1","step_id":"ts-1"}}`, `SELECT COUNT(*) FROM reply_card`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d, hook, path := windowDAL(t, "split pools")
			api, h, _, owner := newAPITestServerOn(t, d)
			st := attachmentsStack{api: api, h: h, d: d, owner: owner}
			st.file(t, "att-2", "text/plain", "a.txt")
			dalPutTask(t, d, windowOpenTask("T-1"))
			windowPutSteps(t, d, windowPendingStep("ts-1", "T-1"))
			if err := d.PutTaskArtifact(TaskArtifact{ID: "ta-1", TaskID: "T-1", Kind: "file", AttachmentID: "att-0"}); err != nil {
				t.Fatal(err)
			}
			dalCreateSharedDoc(t, d, dalTestSharedDoc("sd-1", "att-0"))
			hook.execAfterRead(t, attachmentStorePathFor(path), "FROM attachment a",
				`INSERT INTO attachment_deletion (id, mime, size, sha256, deleted_by, deleted_ts)
				 SELECT id, mime, size, sha256, 'owner', 1 FROM attachment WHERE id = ?`, "att-2")

			status, data := windowJSON(t, h, "POST", tc.target, owner, tc.body)

			hook.wantFiredOnce(t)
			if status != 400 {
				t.Fatalf("want 400, got %d %v", status, data)
			}
			apiWantError(t, data, "validation_error", "attachment 'att-2' was deleted")
			if n := windowCount(t, d, tc.count); n != 0 {
				t.Fatalf("%d rows refer to it", n)
			}
		})
	}
}

// A deletion can commit between the read of what the file is and of its bytes.
func TestAFileWhoseBytesAreGoneIsMissing(t *testing.T) {
	st := newAttachmentsStack(t)
	st.file(t, "att-2", "application/json", "theme.json")
	if _, err := st.d.attachments.w.Exec(`DELETE FROM attachment_content WHERE id = 'att-2'`); err != nil {
		t.Fatal(err)
	}
	status, data := apiJSON(t, st.h, "POST", "/api/themes/import", st.owner, `{"attachment_id":"att-2"}`)
	if status != 400 {
		t.Fatalf("want 400, got %d %v", status, data)
	}
	apiWantError(t, data, "validation_error", "attachment 'att-2' not found (upload it first with ocagent upload)")
}
