package main

// api_lore_t33_test.go — T-33: the write face's two refusals, and the TWO
// EXITS.
//
// 🔴 THE TWO EXITS ARE ASSERTED ON THE ASSEMBLED OUTPUT, not by calling
// selectLoreForScope again and comparing. A test that re-runs the production
// function and compares the result to itself is green for every possible
// implementation of that function, which is the shape
// TestMemberBootContextByteIdenticalToSpecAssembly fell into: it rebuilds its
// own expectation, so it asserts nothing about the two halves being equal.
// Here the expectation is a LITERAL string that has to appear (or not appear)
// in the document the server actually produced.

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
)

func loreTestServer(t *testing.T) *apiServer {
	t.Helper()
	return newTasksTestServer(t)
}

// hireLoreStaff puts a staff member with a role on the roster and returns its
// id. The roleKey argument is still taken and still stored: since the scopes
// collapsed it is no longer what a write is FILED under, and that is exactly
// what several tests below now assert — a fixture that stopped setting a role
// could not tell "keyed by the member" from "there was no role to key by".
func hireLoreStaff(t *testing.T, s *apiServer, id, roleKey string) string {
	t.Helper()
	if err := s.dal.putMemberWholeRowForTest(Member{
		ID: id, Name: "Lore Writer", Kind: KindStaff, RoleKey: roleKey,
		Runtime: RuntimeClaude, RosterStatus: RosterStatusActive,
	}); err != nil {
		t.Fatalf("PutMember: %v", err)
	}
	return id
}

// postLore fills in lore_type when a fixture leaves it out: the write face
// refuses a missing type, and these tests are about everything else.
func postLore(t *testing.T, s *apiServer, sub string, body any) *httptest.ResponseRecorder {
	t.Helper()
	if m, ok := body.(map[string]any); ok {
		if _, has := m["lore_type"]; !has {
			withType := map[string]any{"lore_type": LoreTypeOther}
			for k, v := range m {
				withType[k] = v
			}
			body = withType
		}
	}
	rec := httptest.NewRecorder()
	s.HandleWriteLoreEntryApiLorePost(rec,
		taskReq(t, "POST", "/api/lore", body, sub, "agent"))
	return rec
}

// TestWriteLoreWithNoTaskFilesUnderTheCallersOwnMemberId — the MEMBER arm, and
// the scope key comes from the ROSTER, never from the request.
//
// 🔴 THIS TEST USED TO WANT role/researcher. Owner collapsed the scopes on
// 2026-09-07 (card rc-a43100fd0486 [0]): staff no longer file under their role,
// they file under themselves, exactly as outsource members already did. The
// fixture still GIVES this member a role_key, and that is the discriminating
// part — an implementation that kept keying by role would have a non-empty role
// to key by and would fail here, whereas a fixture with no role would let both
// implementations pass.
func TestWriteLoreWithNoTaskFilesUnderTheCallersOwnMemberId(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-lore-1", "researcher")

	rec := postLore(t, s, me, map[string]any{"title": "一件事", "body": "內容"})
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d %s", rec.Code, rec.Body.String())
	}
	var dto LoreEntryWriteReceiptDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if dto.ScopeKind != LoreScopeAgent || dto.ScopeKey != me {
		t.Fatalf("scope = %s/%s, want agent/%s — a staff member's 傳承 hangs off "+
			"its own member id, not off %q, since the scopes collapsed to two",
			dto.ScopeKind, dto.ScopeKey, me, "researcher")
	}
	// 🔴 AND IT DID NOT LAND UNDER THE ROLE KEY UNDER SOME OTHER KIND EITHER. The
	// check above pins the pair; this one catches the implementation that swapped
	// only the kind and kept feeding it m.RoleKey, which would answer
	// agent/researcher and satisfy any assertion that looked at one field.
	if dto.ScopeKey == "researcher" {
		t.Fatalf("scope_key is the ROLE key %q — the kind was changed and the key "+
			"was not", dto.ScopeKey)
	}
	// 🔴 THE REST IS ASSERTED AGAINST THE STORED ROW, NOT THE RESPONSE. The write
	// answers a bounded receipt (T-33, owner 2026-09-07), so author_id, state and
	// effective_ts no longer ride home — but they are still properties of the
	// write, and a receipt that stopped carrying them must not also stop them
	// being checked. Reading the row is the stricter check anyway: it is what the
	// next reader will see.
	stored, err := s.dal.GetLoreEntry(dto.Id)
	if err != nil {
		t.Fatalf("GetLoreEntry: %v", err)
	}
	if stored == nil {
		t.Fatalf("the receipt named %q and no such row was stored", dto.Id)
	}
	if stored.AuthorID != me {
		t.Fatalf("author_id = %q, want %q — the writer is PINNED at write time",
			stored.AuthorID, me)
	}
	if stored.State != LoreStateActive {
		t.Fatalf("state = %q, want %q", stored.State, LoreStateActive)
	}
	if stored.CreatedTS != stored.EffectiveTS {
		t.Fatalf("created_ts %v != effective_ts %v — they start equal",
			stored.CreatedTS, stored.EffectiveTS)
	}
	// The one timestamp the receipt DOES carry must be the stored one, or the
	// receipt is reporting a write other than the one that landed.
	if dto.CreatedTs != stored.CreatedTS {
		t.Fatalf("receipt created_ts %v != stored %v", dto.CreatedTs, stored.CreatedTS)
	}
	// 🔴 AND THE ECHO IS GONE. The body is what the caller just sent; if it comes
	// home the whole change is undone, and nothing else here would notice.
	if strings.Contains(rec.Body.String(), "內容") {
		t.Fatalf("the write echoed the body back: %s", rec.Body.String())
	}
}

// TestWriteLoreWithNoRoleFilesUnderTheWritersOwnId — the AGENT arm.
//
// 🔴 THIS TEST USED TO ASSERT THE OPPOSITE (TestWriteLoreWithNoRoleIs400: a
// caller with no role was refused). The owner overturned that on 2026-09-07,
// card rc-3c24fdc61ed3: an outsource member has no role by construction, so the
// old refusal meant it had nowhere at all to put anything it learned outside a
// typed task. It now files under its OWN member id, which rides its own boot
// document and nobody else's.
//
// The scope key comes from the VERIFIED token subject, never from the request.
// Since the 2026-09-07 collapse (card rc-a43100fd0486 [0]) this is no longer a
// second arm beside a role arm — it is the ONLY member arm, and staff enter it
// through the same door. This test is kept separate anyway because it is the
// kind of writer with NO role_key at all: it proves the door does not quietly
// depend on there being one.
func TestWriteLoreWithNoRoleFilesUnderTheWritersOwnId(t *testing.T) {
	s := loreTestServer(t)
	if err := s.dal.putMemberWholeRowForTest(Member{
		ID: "ow-lore-1", Name: "Contractor", Kind: KindOutsource, RoleKey: "",
		Runtime: RuntimeClaude, RosterStatus: RosterStatusActive,
	}); err != nil {
		t.Fatalf("PutMember: %v", err)
	}

	rec := postLore(t, s, "ow-lore-1", map[string]any{"title": "x", "body": "y"})
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d %s", rec.Code, rec.Body.String())
	}
	var dto LoreEntryWriteReceiptDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if dto.ScopeKind != LoreScopeAgent || dto.ScopeKey != "ow-lore-1" {
		t.Fatalf("scope = %s/%s, want agent/ow-lore-1", dto.ScopeKind, dto.ScopeKey)
	}
	// 🔴 AND NOTHING LANDED UNDER AN EMPTY KEY. An implementation that filed under
	// "" (this writer's empty role_key) would answer 200 and set scope_kind
	// itself, so the DTO alone cannot tell the two apart. The scan is over the
	// WHOLE table rather than one scope: the old version of this check asked
	// ListLoreEntriesLive(LoreScopeRole, ""), which stopped being able to fail
	// the moment the role scope was removed — it would have gone on passing
	// while asserting nothing.
	all, err := s.dal.ListLoreEntriesPage(loreListFilter{}, 30, 0)
	if err != nil {
		t.Fatalf("ListLoreEntriesPage: %v", err)
	}
	for _, e := range all {
		if e.ScopeKey == "" {
			t.Fatalf("an entry landed under an EMPTY scope key: %+v", e)
		}
	}
	// No scope_note: the writer named no task, so nothing about where this went
	// was unpredictable from its own request.
	if dto.ScopeNote != "" {
		t.Fatalf("scope_note = %q, want empty — this write named no task", dto.ScopeNote)
	}
}

// TestWriteLoreWithNoRosterRowIs400 — the refusal that SURVIVED the ruling. The
// owner has no roster row at all, so there is no boot document of his own for an
// entry to ride, and inventing a scope for him would create one nobody reads.
//
// It matters that this is still here: the ruling widened who may write, and the
// cheap way to implement "let outsource through" is to stop checking at all.
func TestWriteLoreWithNoRosterRowIs400(t *testing.T) {
	s := loreTestServer(t)

	rec := postLore(t, s, "nobody-on-the-roster", map[string]any{"title": "x", "body": "y"})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("want 400, got %d %s", rec.Code, rec.Body.String())
	}
	page, err := s.dal.ListLoreEntriesPage(loreListFilter{}, 30, 0)
	if err != nil {
		t.Fatalf("ListLoreEntriesPage: %v", err)
	}
	if len(page) != 0 {
		t.Fatalf("a refused write stored %d entries: %+v", len(page), page)
	}
}

// TestWriteLoreAgainstAnUntypedTaskFilesUnderTheWritersOwnBootDocument.
//
// 🔴 THIS TEST USED TO ASSERT THE OPPOSITE — it was
// TestWriteLoreAgainstAnUntypedTaskIs400AndIsNotFiledUnderTheRole, and it
// called the refusal "the branch the spec calls out in red". The owner
// overturned it on 2026-09-07 in one sentence: 「臨時任務跟無關乎任何任務一樣都是
// 給 NULL」. Under that reading the old refusal was answering the wrong question.
// A task with no type is not a request that got re-routed to somewhere it did
// not ask for — it is not a place an entry can hang AT ALL, so it is the same
// input as naming no task, and the same answer follows: the writer's own boot
// document.
//
// 🔴 WHAT THE OLD TEST GUARDED IS STILL GUARDED, and it is the second half here:
// the entry must NOT reach any manual. That was always the real hazard — an
// entry charged to a task TYPE that will never work on it — and it is untouched
// by the ruling.
func TestWriteLoreAgainstAnUntypedTaskFilesUnderTheWritersOwnBootDocument(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-lore-2", "researcher")

	adhoc, err := s.dal.CreateTaskMintingID(Task{
		Title: "一張臨時任務", TypeKey: "", ExecutorKind: TaskExecutorStaff,
		ExecutorID: me, CreatorID: me, Priority: TaskPriorityMid,
		CreatedTS: 1, UpdatedTS: 1,
	}, nil)
	if err != nil {
		t.Fatalf("CreateTaskMintingID: %v", err)
	}

	rec := postLore(t, s, me, map[string]any{
		"title": "一件事", "body": "內容", "task_id": adhoc.ID})
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200 for a task with no type_key, got %d %s",
			rec.Code, rec.Body.String())
	}
	var dto LoreEntryWriteReceiptDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
		t.Fatalf("decode: %v", err)
	}
	// The writer here is STAFF, and since the collapse its own boot document is
	// its OWN — not its role's.
	if dto.ScopeKind != LoreScopeAgent || dto.ScopeKey != me {
		t.Fatalf("scope = %s/%s, want agent/%s", dto.ScopeKind, dto.ScopeKey, me)
	}
	// 🔴 The half that outlived the ruling: no manual was charged for this.
	page, err := s.dal.ListLoreEntriesPage(loreListFilter{ScopeKinds: []string{LoreScopeManual}}, 30, 0)
	if err != nil {
		t.Fatalf("ListLoreEntriesPage: %v", err)
	}
	if len(page) != 0 {
		t.Fatalf("a 臨時任務 entry reached a task manual: %+v — that charges a task "+
			"TYPE for a lesson about a one-off piece of work", page)
	}
	// 🔴 AND THE RESPONSE SAYS SO. This is the one case the writer could not have
	// predicted: it named a task and the entry went somewhere else. Without this
	// sentence the two outcomes are indistinguishable on the wire — both are 200.
	if dto.ScopeNote == "" {
		t.Fatalf("scope_note is empty — a write that named a task and landed in the " +
			"writer's own boot document must SAY so; the writer has no other way to " +
			"learn whether the task it named carried a type")
	}
	if !strings.Contains(dto.ScopeNote, adhoc.ID) {
		t.Fatalf("scope_note %q must name the task that carried no type", dto.ScopeNote)
	}
}

// TestWriteLoreAgainstAnUntypedTaskByAnOutsourceMemberFilesUnderItsOwnId — the
// same door, entered by the member kind the ruling was actually about.
func TestWriteLoreAgainstAnUntypedTaskByAnOutsourceMemberFilesUnderItsOwnId(t *testing.T) {
	s := loreTestServer(t)
	if err := s.dal.putMemberWholeRowForTest(Member{
		ID: "ow-lore-2", Name: "Contractor", Kind: KindOutsource, RoleKey: "",
		Runtime: RuntimeClaude, RosterStatus: RosterStatusActive,
	}); err != nil {
		t.Fatalf("PutMember: %v", err)
	}
	adhoc, err := s.dal.CreateTaskMintingID(Task{
		Title: "一張臨時任務", TypeKey: "", ExecutorKind: TaskExecutorOutsource,
		ExecutorID: "ow-lore-2", CreatorID: "ow-lore-2", Priority: TaskPriorityMid,
		CreatedTS: 1, UpdatedTS: 1,
	}, nil)
	if err != nil {
		t.Fatalf("CreateTaskMintingID: %v", err)
	}

	rec := postLore(t, s, "ow-lore-2", map[string]any{
		"title": "一件事", "body": "內容", "task_id": adhoc.ID})
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d %s", rec.Code, rec.Body.String())
	}
	var dto LoreEntryWriteReceiptDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if dto.ScopeKind != LoreScopeAgent || dto.ScopeKey != "ow-lore-2" {
		t.Fatalf("scope = %s/%s, want agent/ow-lore-2", dto.ScopeKind, dto.ScopeKey)
	}
	if dto.ScopeNote == "" {
		t.Fatalf("scope_note is empty — this write named a task and landed elsewhere")
	}
}

// TestWriteLoreAgainstATypedTaskFilesUnderThatType — the MANUAL arm.
func TestWriteLoreAgainstATypedTaskFilesUnderThatType(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-lore-3", "researcher")
	typed, err := s.dal.CreateTaskMintingID(Task{
		Title: "一張有類型的任務", TypeKey: "tm-review", ExecutorKind: TaskExecutorStaff,
		ExecutorID: me, CreatorID: me, Priority: TaskPriorityMid,
		CreatedTS: 1, UpdatedTS: 1,
	}, nil)
	if err != nil {
		t.Fatalf("CreateTaskMintingID: %v", err)
	}

	rec := postLore(t, s, me, map[string]any{
		"title": "一件事", "body": "內容", "task_id": typed.ID})
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d %s", rec.Code, rec.Body.String())
	}
	var dto LoreEntryWriteReceiptDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if dto.ScopeKind != LoreScopeManual || dto.ScopeKey != "tm-review" {
		t.Fatalf("scope = %s/%s, want manual/tm-review", dto.ScopeKind, dto.ScopeKey)
	}
	// source_task_id is the task the caller just named, so it does not ride home
	// on the receipt (T-33). It is still RECORDED, and that is checked where it
	// now lives — on the stored row.
	stored, err := s.dal.GetLoreEntry(dto.Id)
	if err != nil {
		t.Fatalf("GetLoreEntry: %v", err)
	}
	if stored == nil {
		t.Fatalf("the receipt named %q and no such row was stored", dto.Id)
	}
	if stored.SourceTaskID != typed.ID {
		t.Fatalf("source_task_id = %q, want %q", stored.SourceTaskID, typed.ID)
	}
	// The WRITER's own scope stays empty: the two are not interchangeable. Keyed
	// by the member id, because that is what the writer's own scope is now — the
	// old version of this check looked in role/researcher, which after the
	// collapse is a scope nothing can write to, so it could no longer fail.
	mine, err := s.dal.ListLoreEntriesLive(LoreScopeAgent, me)
	if err != nil {
		t.Fatalf("ListLoreEntriesLive: %v", err)
	}
	if len(mine) != 0 {
		t.Fatalf("a manual entry leaked into the writer's own scope: %+v", mine)
	}
}

// TestWriteLoreOverCapWritesNothing — the cap refusal writes NOTHING and does
// not truncate. Both caps get their own arm.
func TestWriteLoreOverCapWritesNothing(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-lore-4", "researcher")
	s.loreCapCharsTitle = 5
	s.loreCapCharsBody = 5

	for _, tc := range []struct{ name, title, body string }{
		{"title", "123456", "ok"},
		{"body", "ok", "123456"},
	} {
		rec := postLore(t, s, me, map[string]any{"title": tc.title, "body": tc.body})
		if rec.Code != http.StatusBadRequest {
			t.Fatalf("%s: want 400, got %d %s", tc.name, rec.Code, rec.Body.String())
		}
	}
	page, err := s.dal.ListLoreEntriesPage(loreListFilter{}, 30, 0)
	if err != nil {
		t.Fatalf("ListLoreEntriesPage: %v", err)
	}
	if len(page) != 0 {
		t.Fatalf("an over-cap write stored something (possibly truncated): %+v", page)
	}
}

// TestSetLoreStateClearsTheReasonOnTheWayBack — a reason belongs to `retired`
// alone. Bringing an entry back must not leave the explanation for a
// retirement that was undone attached to a live entry.
func TestSetLoreStateClearsTheReasonOnTheWayBack(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-lore-5", "researcher")
	rec := postLore(t, s, me, map[string]any{"title": "一件事", "body": "內容"})
	if rec.Code != http.StatusOK {
		t.Fatalf("seed write: %d %s", rec.Code, rec.Body.String())
	}
	var seeded LoreEntryWriteReceiptDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &seeded); err != nil {
		t.Fatalf("decode: %v", err)
	}

	rec = httptest.NewRecorder()
	s.HandleSetLoreEntryStateApiLoreEntryIdStatePost(rec,
		taskReq(t, "POST", "/api/lore/"+seeded.Id+"/state",
			map[string]any{"state": LoreStateRetired, "retire_reason": "已被取代"},
			me, "agent"), seeded.Id)
	if rec.Code != http.StatusOK {
		t.Fatalf("retire: %d %s", rec.Code, rec.Body.String())
	}

	// Back to active — NOT to pinned: 置頂 is admin-only (see TestPinningIsAdminOnly),
	// and the author's own way back is 生效. That the reason is cleared is a
	// property of the transition, not of which non-retired state it lands in.
	rec = httptest.NewRecorder()
	s.HandleSetLoreEntryStateApiLoreEntryIdStatePost(rec,
		taskReq(t, "POST", "/api/lore/"+seeded.Id+"/state",
			map[string]any{"state": LoreStateActive}, me, "agent"), seeded.Id)
	if rec.Code != http.StatusOK {
		t.Fatalf("revive: %d %s", rec.Code, rec.Body.String())
	}
	var after LoreEntryStateReceiptDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &after); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if after.State != LoreStateActive {
		t.Fatalf("state = %q, want %q", after.State, LoreStateActive)
	}
	// 🔴 retire_reason IS NOT ON THE RECEIPT (T-33) — the governance receipt
	// carries id/state/effective_ts/updated_ts. The clearing is a property of the
	// STORED row, which is what the next reader and both folds see, so that is
	// where it is asserted. Reading it off the response only ever proved the
	// response.
	stored, err := s.dal.GetLoreEntry(seeded.Id)
	if err != nil {
		t.Fatalf("GetLoreEntry: %v", err)
	}
	if stored == nil {
		t.Fatalf("no such row after the revive: %q", seeded.Id)
	}
	if stored.RetireReason != "" {
		t.Fatalf("retire_reason = %q on a %s entry — a live entry must not carry "+
			"the explanation for a retirement that was undone",
			stored.RetireReason, stored.State)
	}
}

// TestSetLoreStateStampsRetiredTs — retired_ts is set when an entry becomes
// retired, survives edits, bumps and a second retire, and is gone again once
// the entry is moved back to active or pinned.
func TestSetLoreStateStampsRetiredTs(t *testing.T) {
	_, h, d, owner := newAPITestServer(t)
	e, err := d.CreateLoreEntryMintingID(LoreEntry{
		ScopeKind: LoreScopeEveryone, Title: "一件事", Body: "內容",
		AuthorID: "m-lore-author", State: LoreStateActive,
		EffectiveTS: 100, CreatedTS: 100, UpdatedTS: 100, LoreType: LoreTypeOther,
	})
	if err != nil {
		t.Fatalf("CreateLoreEntryMintingID: %v", err)
	}
	read := func() map[string]any {
		t.Helper()
		status, data := apiJSON(t, h, "GET", "/api/lore?entry_id="+e.ID, owner, "")
		if status != http.StatusOK {
			t.Fatalf("GET /api/lore: %d %v", status, data)
		}
		return data["entries"].([]any)[0].(map[string]any)
	}
	do := func(method, path, body string) map[string]any {
		t.Helper()
		status, data := apiJSON(t, h, method, path, owner, body)
		if status != http.StatusOK {
			t.Fatalf("%s %s %s: %d %v", method, path, body, status, data)
		}
		return data
	}
	stateTo := func(body string) float64 {
		t.Helper()
		return do("POST", "/api/lore/"+e.ID+"/state", body)["updated_ts"].(float64)
	}
	wantNoRetiredTs := func(when string) {
		t.Helper()
		if got, has := read()["retired_ts"]; has {
			t.Fatalf("%s: retired_ts = %v, want the field absent", when, got)
		}
	}
	wantRetiredTs := func(when string, want float64) {
		t.Helper()
		if got := read()["retired_ts"]; got != want {
			t.Fatalf("%s: retired_ts = %v, want %v", when, got, want)
		}
	}

	wantNoRetiredTs("a new active entry")
	stateTo(`{"state":"pinned"}`)
	wantNoRetiredTs("after pinning an active entry")
	stateTo(`{"state":"active"}`)
	wantNoRetiredTs("after moving a pinned entry to active")

	before := nowSecs()
	retiredAt := stateTo(`{"state":"retired","retire_reason":"已被取代"}`)
	if retiredAt < before || retiredAt > nowSecs() {
		t.Fatalf("retire stamped updated_ts %v outside the request", retiredAt)
	}
	wantRetiredTs("after retiring", retiredAt)

	do("PATCH", "/api/lore/"+e.ID, `{"title":"改過的標題","body":"改過的內容"}`)
	wantRetiredTs("after a text edit", retiredAt)
	do("POST", "/api/lore/"+e.ID+"/bump", "")
	wantRetiredTs("after a bump", retiredAt)
	stateTo(`{"state":"retired","retire_reason":"換個理由"}`)
	wantRetiredTs("after retiring a retired entry again", retiredAt)
	if got := read()["retire_reason"]; got != "換個理由" {
		t.Fatalf("retire_reason = %v, want 換個理由", got)
	}

	stateTo(`{"state":"active"}`)
	wantNoRetiredTs("after moving back to active")

	retiredAgainAt := stateTo(`{"state":"retired"}`)
	if retiredAgainAt <= retiredAt {
		t.Fatalf("second retire stamped %v, not after the first %v", retiredAgainAt, retiredAt)
	}
	wantRetiredTs("after retiring it again", retiredAgainAt)
	stateTo(`{"state":"pinned"}`)
	wantNoRetiredTs("after pinning")
}

// TestSetLoreStateRejectsAnUnknownState — the closed set is enforced at the
// door, not only by the schema CHECK (which would surface as a 500).
func TestSetLoreStateRejectsAnUnknownState(t *testing.T) {
	s := loreTestServer(t)
	rec := httptest.NewRecorder()
	s.HandleSetLoreEntryStateApiLoreEntryIdStatePost(rec,
		taskReq(t, "POST", "/api/lore/L-1/state",
			map[string]any{"state": "archived"}, "m-x", "agent"), "L-1")
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("want 400 for an unknown state, got %d %s", rec.Code, rec.Body.String())
	}
}

// ── the two exits ───────────────────────────────────────────────────────────

// TestRoleLoreLandsInTheStaffBootDocumentAfterThePersona is EXIT 1, asserted on
// the assembled document: the literal entry text must be IN it, and it must sit
// AFTER the persona and BEFORE the boot-sequence tail.
// loreBlockAt reports where the APPENDED 傳承 block starts in an assembled
// document, or -1 when the document carries none.
//
// 🔴 IT ANCHORS THE HEADING TO THE START OF A LINE, and that is not
// fastidiousness — a plain strings.Index(doc, loreBlockHeading) is WRONG here
// and was wrong silently. The handbook these documents are assembled around now
// has a section headed 「### 傳承寫入位置」, and "### 傳承…" CONTAINS "# 傳承",
// so an unanchored search finds the handbook's prose and reports the block as
// present in a document that has none — and, in the document that does have
// one, reports it thousands of characters too early. Both readings look exactly
// like a real answer.
//
// Anchoring to the start of a line is what makes the answer trustworthy; the
// loose form was only ever asked here, never in production.
func loreBlockAt(doc string) int {
	if strings.HasPrefix(doc, loreBlockHeading+"\n") || doc == loreBlockHeading {
		return 0
	}
	if i := strings.Index(doc, "\n"+loreBlockHeading+"\n"); i >= 0 {
		return i + 1
	}
	if strings.HasSuffix(doc, "\n"+loreBlockHeading) {
		return len(doc) - len(loreBlockHeading)
	}
	return -1
}

func TestRoleLoreLandsInTheStaffBootDocumentAfterThePersona(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-lore-6", defaultBootRole)
	rec := postLore(t, s, me, map[string]any{
		"title": "傳承標題甲", "body": "傳承內容甲"})
	if rec.Code != http.StatusOK {
		t.Fatalf("seed write: %d %s", rec.Code, rec.Body.String())
	}

	m, err := s.dal.GetMember(me)
	if err != nil || m == nil {
		t.Fatalf("GetMember: %v / %v", m, err)
	}
	ctx, err := s.buildBootContext("", m)
	if err != nil || ctx == nil {
		t.Fatalf("buildBootContext: %v / %v", ctx, err)
	}

	doc := ctx.Context
	personaAt := strings.Index(doc, "# Role: ")
	loreAt := loreBlockAt(doc)
	titleAt := strings.Index(doc, "傳承標題甲")
	bodyAt := strings.Index(doc, "傳承內容甲")
	if personaAt < 0 {
		t.Fatalf("the boot document has no 角色說明 block at all:\n%s", doc)
	}
	if loreAt < 0 || titleAt < 0 || bodyAt < 0 {
		t.Fatalf("the entry did not reach the boot document (lore=%d title=%d body=%d):\n%s",
			loreAt, titleAt, bodyAt, doc)
	}
	if loreAt < personaAt {
		t.Fatalf("傳承 was assembled BEFORE the persona (lore=%d persona=%d) — the "+
			"spec puts it after", loreAt, personaAt)
	}
}

// TestRoleLoreDoesNotReachTheOutsourceBootContext is the other half of exit 1,
// and it is what makes 「不要動外包那條路」 checkable rather than a claim in a
// commit message. The worker fold is the staff fold MINUS the persona; a role's
// traditions are part of the persona, so they must not appear.
func TestRoleLoreDoesNotReachTheOutsourceBootContext(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-lore-7", defaultBootRole)
	if rec := postLore(t, s, me, map[string]any{
		"title": "傳承標題乙", "body": "傳承內容乙"}); rec.Code != http.StatusOK {
		t.Fatalf("seed write: %d %s", rec.Code, rec.Body.String())
	}

	worker := OutsourceWorker{ID: "ow-lore-7", Runtime: RuntimeClaude}
	ctx, err := s.buildWorkerBootContext(worker)
	if err != nil {
		t.Fatalf("buildWorkerBootContext: %v", err)
	}
	if loreBlockAt(ctx) >= 0 {
		t.Fatalf("the outsource boot context now carries an appended %q block — a "+
			"worker has no role, so a role's 傳承 names nothing it can read, and "+
			"this path was not to be touched at all", loreBlockHeading)
	}
	// The entry's own text, separately: a block could in principle be absent
	// while the text leaked in some other way, and these two literals say so
	// without depending on the heading at all.
	for _, forbidden := range []string{"傳承標題乙", "傳承內容乙"} {
		if strings.Contains(ctx, forbidden) {
			t.Fatalf("the outsource boot context now carries %q — a role's 傳承 "+
				"must not reach the worker path", forbidden)
		}
	}
}

// TestManualLoreRidesItsOwnFieldInTheManualRead is EXIT 2, asserted on the wire
// body. It used to be called …LandsAfterTheLearnings… and asserted the ORDER of
// two things inside one field; the owner overturned that shape on 2026-09-07
// (「get_task_manual 應該 learning 跟 lore 還是分開的欄位」), so the question is no
// longer "which came first" but "did they stay apart".
//
// 🔴 IT PINS ALL FOUR CORNERS, and it has to. Serving the block on `lore` while
// ALSO folding it into the manual's stored document would satisfy any single
// one of these, and that half-migrated state is the likely regression: it is
// what every caller that "just adds the new field" produces.
func TestManualLoreRidesItsOwnFieldInTheManualRead(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-lore-8", "researcher")
	if err := s.dal.PutTaskManual(TaskManual{
		TypeKey: "tm-review", DisplayName: "Review", SopMD: "既有的 SOP 內容",
		UpdatedTS: 1,
	}); err != nil {
		t.Fatalf("PutTaskManual: %v", err)
	}
	typed, err := s.dal.CreateTaskMintingID(Task{
		Title: "t", TypeKey: "tm-review", ExecutorKind: TaskExecutorStaff,
		ExecutorID: me, CreatorID: me, Priority: TaskPriorityMid,
		CreatedTS: 1, UpdatedTS: 1,
	}, nil)
	if err != nil {
		t.Fatalf("CreateTaskMintingID: %v", err)
	}
	if rec := postLore(t, s, me, map[string]any{
		"title": "傳承標題丙", "body": "傳承內容丙", "task_id": typed.ID,
	}); rec.Code != http.StatusOK {
		t.Fatalf("seed write: %d %s", rec.Code, rec.Body.String())
	}

	rec := httptest.NewRecorder()
	s.HandleGetTaskManualApiTaskManualsTypeKeyGet(rec,
		taskReq(t, "GET", "/api/task-manuals/tm-review", nil, me, "agent"), "tm-review")
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d %s", rec.Code, rec.Body.String())
	}
	var dto struct {
		SopMD         string `json:"sop_md"`
		SopMDChars    int    `json:"sop_md_chars"`
		SopMDCapChars int    `json:"sop_md_cap_chars"`
		Lore          string `json:"lore"`
		LoreChars     int    `json:"lore_chars"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
		t.Fatalf("decode: %v", err)
	}

	// CORNER 1 — the entry reached the read AT ALL, on its own field. Without
	// this the three below would pass on a response that simply serves nothing.
	if !strings.Contains(dto.Lore, "傳承標題丙") {
		t.Fatalf("the entry did not reach `lore`: %q", dto.Lore)
	}
	if !strings.Contains(dto.Lore, loreBlockHeading) {
		t.Fatalf("`lore` is not a rendered 傳承 block: %q", dto.Lore)
	}

	// CORNER 2 — `sop_md` is the STORED DOCUMENT AND NOTHING ELSE. Equality,
	// not "contains": a half-migration that appends as well as splits still
	// contains the stored text, and would slip past a containment check.
	if dto.SopMD != "既有的 SOP 內容" {
		t.Fatalf("sop_md = %q, want the stored document verbatim and alone — "+
			"the 傳承 block rides `lore`", dto.SopMD)
	}

	// CORNER 3 — sop_md_chars still measures the STORED document, because that
	// is what a WRITER sizes an edit against. If it grew to cover the
	// rendering, an edit that fits would start being refused.
	if want := len([]rune("既有的 SOP 內容")); dto.SopMDChars != want {
		t.Fatalf("sop_md_chars = %d, want %d — it must measure the STORED "+
			"document", dto.SopMDChars, want)
	}

	// CORNER 4 — lore_chars measures `lore`. This is the number whose ABSENCE
	// produced the owner's report: a field full of text beside a count of 0,
	// with nothing saying the count was about the other half.
	if want := len([]rune(dto.Lore)); dto.LoreChars != want {
		t.Fatalf("lore_chars = %d, want %d — it must measure the `lore` field it "+
			"is named after", dto.LoreChars, want)
	}
	if dto.LoreChars == 0 {
		t.Fatalf("lore_chars = 0 while `lore` carries %q — this is exactly the "+
			"shape the owner reported: a field full of text beside a count of 0", dto.Lore)
	}
}

// TestManualWithNoLoreIsUnchanged — the exits append NOTHING when there is
// nothing to append. An empty heading would be a claim the empty selection does
// not support.
func TestManualWithNoLoreIsUnchanged(t *testing.T) {
	s := loreTestServer(t)
	if err := s.dal.PutTaskManual(TaskManual{
		TypeKey: "tm-empty", DisplayName: "Empty", SopMD: "只有 SOP 內容",
		UpdatedTS: 1,
	}); err != nil {
		t.Fatalf("PutTaskManual: %v", err)
	}
	rec := httptest.NewRecorder()
	s.HandleGetTaskManualApiTaskManualsTypeKeyGet(rec,
		taskReq(t, "GET", "/api/task-manuals/tm-empty", nil, "m-x", "agent"), "tm-empty")
	if rec.Code != http.StatusOK {
		t.Fatalf("want 200, got %d %s", rec.Code, rec.Body.String())
	}
	var dto struct {
		SopMD string `json:"sop_md"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
		t.Fatalf("decode: %v", err)
	}
	if dto.SopMD != "只有 SOP 內容" {
		t.Fatalf("sop_md = %q, want the stored text verbatim — with no 傳承 to "+
			"append, nothing at all is appended", dto.SopMD)
	}
}

// readSourceForLoreGuard reads one file of this package off disk. Tests run
// with the package directory as their working directory, so the relative name
// is the file beside this one.
func readSourceForLoreGuard(t *testing.T, name string) string {
	t.Helper()
	b, err := os.ReadFile(name)
	if err != nil {
		t.Fatalf("read %s: %v", name, err)
	}
	return string(b)
}

// ── governance floors (owner ruling, 2026-09-07) ────────────────────────────

// seedLoreEntryBy writes one entry as `author` and returns its id.
func seedLoreEntryBy(t *testing.T, s *apiServer, author, title string) string {
	t.Helper()
	rec := postLore(t, s, author, map[string]any{"title": title, "body": "內容"})
	if rec.Code != http.StatusOK {
		t.Fatalf("seed write as %s: %d %s", author, rec.Code, rec.Body.String())
	}
	var dto LoreEntryWriteReceiptDTO
	if err := json.Unmarshal(rec.Body.Bytes(), &dto); err != nil {
		t.Fatalf("decode: %v", err)
	}
	return dto.Id
}

func postLoreState(t *testing.T, s *apiServer, sub, entryID string, body any) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	scope := "agent"
	if sub == wireOwnerID {
		scope = "owner"
	}
	s.HandleSetLoreEntryStateApiLoreEntryIdStatePost(rec,
		taskReq(t, "POST", "/api/lore/"+entryID+"/state", body, sub, scope), entryID)
	return rec
}

func postLoreBump(t *testing.T, s *apiServer, sub, entryID string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	scope := "agent"
	if sub == wireOwnerID {
		scope = "owner"
	}
	s.HandleBumpLoreEntryApiLoreEntryIdBumpPost(rec,
		taskReq(t, "POST", "/api/lore/"+entryID+"/bump", nil, sub, scope), entryID)
	return rec
}

// TestPinningIsAdminOnly — 「置頂只有你跟 admin」. A plain agent cannot pin, not
// even its OWN entry: a pinned entry sorts ahead of everybody else's and so
// survives the cap at their expense, which is not the writer's call.
func TestPinningIsAdminOnly(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-gov-1", "researcher")
	mine := seedLoreEntryBy(t, s, me, "我自己寫的")

	rec := postLoreState(t, s, me, mine, map[string]any{"state": LoreStatePinned})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("a plain agent pinning its OWN entry: want 403, got %d %s",
			rec.Code, rec.Body.String())
	}
	// ...and nothing moved.
	row, err := s.dal.GetLoreEntry(mine)
	if err != nil || row == nil {
		t.Fatalf("GetLoreEntry: %v / %v", row, err)
	}
	if row.State != LoreStateActive {
		t.Fatalf("state = %q after a refused pin, want %q", row.State, LoreStateActive)
	}

	// The owner may.
	if rec := postLoreState(t, s, wireOwnerID, mine,
		map[string]any{"state": LoreStatePinned}); rec.Code != http.StatusOK {
		t.Fatalf("owner pinning: want 200, got %d %s", rec.Code, rec.Body.String())
	}
}

// TestUnpinningIsAdminOnlyToo — both directions, and this is the half that is
// easy to leave open. If the AUTHOR could un-pin, any writer could demote an
// entry the owner pinned and the admin-only floor would buy nothing.
func TestUnpinningIsAdminOnlyToo(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-gov-2", "researcher")
	mine := seedLoreEntryBy(t, s, me, "我自己寫的")
	if rec := postLoreState(t, s, wireOwnerID, mine,
		map[string]any{"state": LoreStatePinned}); rec.Code != http.StatusOK {
		t.Fatalf("owner pin: %d %s", rec.Code, rec.Body.String())
	}

	rec := postLoreState(t, s, me, mine, map[string]any{"state": LoreStateActive})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("the author un-pinning its own pinned entry: want 403, got %d %s",
			rec.Code, rec.Body.String())
	}
	row, err := s.dal.GetLoreEntry(mine)
	if err != nil || row == nil {
		t.Fatalf("GetLoreEntry: %v / %v", row, err)
	}
	if row.State != LoreStatePinned {
		t.Fatalf("state = %q after a refused un-pin, want it still pinned", row.State)
	}

	for _, shape := range windowDALShapes {
		t.Run(shape+": an entry the owner pins after the handler read it refuses its author's retire", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			api, h, _, _ := newAPITestServerOn(t, d)
			author := apiTestPrincipalToken(t, api, d, principalAgent, "m-lore-author")
			e := windowLoreEntry(t, d, "m-lore-author", LoreScopeEveryone, "")
			hook.execAfterRead(t, path, "FROM lore_entry WHERE id",
				`UPDATE lore_entry SET state = 'pinned' WHERE id = ?`, e.ID)

			status, data := windowJSON(t, h, "POST", "/api/lore/"+e.ID+"/state", author, `{"state":"retired"}`)

			hook.wantFiredOnce(t)
			if status != http.StatusForbidden {
				t.Fatalf("want 403, got %d (%v)", status, data)
			}
			apiWantError(t, data, "forbidden", "Pin / unpin is an admin decision — a pinned entry "+
				"sorts ahead of every other entry in its scope and therefore survives the "+
				"cap at the expense of everyone else's, so who pins is not the writer's "+
				"call. Ask the owner or an admin.")
			windowWantLoreEntry(t, d, e.ID, LoreStatePinned, LoreScopeEveryone, "", 100)
		})
	}
}

// TestRetireAndBumpAreAuthorOnly — 失效／提到最新 只作用在「呼叫者自己寫的」那一筆
// （author_id 於寫入當下釘住），admin 不受限。來源是 owner 2026-09-07 的裁定；這裡
// 刻意把規則本身寫出來，不引用 Global Context 的句子 —— 那句話已被 owner 從文件裡
// 刪掉（同日），引用一句不存在的話會把讀的人送去找一個找不到的東西。
func TestRetireAndBumpAreAuthorOnly(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-gov-3", "researcher")
	other := hireLoreStaff(t, s, "m-gov-4", "researcher")
	theirs := seedLoreEntryBy(t, s, other, "別人寫的")

	rec := postLoreState(t, s, me, theirs, map[string]any{"state": LoreStateRetired})
	if rec.Code != http.StatusForbidden {
		t.Fatalf("retiring somebody else's entry: want 403, got %d %s",
			rec.Code, rec.Body.String())
	}
	// The refusal has to name every verb the author-only floor actually opens,
	// 生效 included: a reader who is told only 失效 and 提到最新 concludes a
	// retired entry of their own is beyond them, and nothing corrects that.
	wantRefusal := `{"error":{"code":"forbidden","message":"you may only Retire, Activate, Bump to latest or Edit ` +
		`an entry you WROTE — this one has a different author, and an entry is governed ` +
		`by the member who wrote it. An admin or the owner can act on any entry."}}`
	if got := rec.Body.String(); got != wantRefusal {
		t.Fatalf("refusal body = %s, want %s", got, wantRefusal)
	}
	rec = postLoreBump(t, s, me, theirs)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("bumping somebody else's entry: want 403, got %d %s",
			rec.Code, rec.Body.String())
	}
	row, err := s.dal.GetLoreEntry(theirs)
	if err != nil || row == nil {
		t.Fatalf("GetLoreEntry: %v / %v", row, err)
	}
	if row.State != LoreStateActive {
		t.Fatalf("state = %q after two refused writes, want %q untouched",
			row.State, LoreStateActive)
	}

	// The AUTHOR may do both.
	if rec := postLoreBump(t, s, other, theirs); rec.Code != http.StatusOK {
		t.Fatalf("the author bumping its own entry: want 200, got %d %s",
			rec.Code, rec.Body.String())
	}
	if rec := postLoreState(t, s, other, theirs,
		map[string]any{"state": LoreStateRetired, "retire_reason": "過時了"}); rec.Code != http.StatusOK {
		t.Fatalf("the author retiring its own entry: want 200, got %d %s",
			rec.Code, rec.Body.String())
	}
	// 生效 on its own entry too — the third verb the refusal above names, so that
	// sentence is checked against a door that really opens rather than against
	// itself.
	if rec := postLoreState(t, s, other, theirs,
		map[string]any{"state": LoreStateActive}); rec.Code != http.StatusOK {
		t.Fatalf("the author reviving its own entry: want 200, got %d %s",
			rec.Code, rec.Body.String())
	}
	// ...and so may an admin, on somebody else's.
	if rec := postLoreState(t, s, wireOwnerID, theirs,
		map[string]any{"state": LoreStateActive}); rec.Code != http.StatusOK {
		t.Fatalf("owner reviving somebody else's entry: want 200, got %d %s",
			rec.Code, rec.Body.String())
	}

	for _, shape := range windowDALShapes {
		t.Run(shape+": an admin demoted after the handler read the entry may not bump somebody else's", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			api, h, _, _ := newAPITestServerOn(t, d)
			admin := apiTestPrincipalToken(t, api, d, principalAdminAgent, "m-lore-admin")
			apiTestPrincipalToken(t, api, d, principalAgent, "m-lore-author")
			e := windowLoreEntry(t, d, "m-lore-author", LoreScopeEveryone, "")
			hook.execAfterRead(t, path, "FROM lore_entry WHERE id",
				`UPDATE member SET role_key = 'conf-plain-role' WHERE id = 'm-lore-admin'`)

			status, data := windowJSON(t, h, "POST", "/api/lore/"+e.ID+"/bump", admin, "")

			hook.wantFiredOnce(t)
			if status != http.StatusForbidden {
				t.Fatalf("want 403, got %d (%v)", status, data)
			}
			apiWantError(t, data, "forbidden", "you may only Retire, Activate, Bump to latest or Edit an entry you WROTE — "+
				"this one has a different author, and an entry is governed by the member "+
				"who wrote it. An admin or the owner can act on any entry.")
			windowWantLoreEntry(t, d, e.ID, LoreStateActive, LoreScopeEveryone, "", 100)
		})
	}
}

// TestGovernanceRefusalsAreDistinguishable — the pin refusal and the not-yours
// refusal must not be the same sentence, or a caller cannot tell "ask an admin"
// from "that is not your entry".
func TestGovernanceRefusalsAreDistinguishable(t *testing.T) {
	s := loreTestServer(t)
	me := hireLoreStaff(t, s, "m-gov-5", "researcher")
	other := hireLoreStaff(t, s, "m-gov-6", "researcher")
	mine := seedLoreEntryBy(t, s, me, "我的")
	theirs := seedLoreEntryBy(t, s, other, "別人的")

	pinRec := postLoreState(t, s, me, mine, map[string]any{"state": LoreStatePinned})
	ownRec := postLoreState(t, s, me, theirs, map[string]any{"state": LoreStateRetired})
	if pinRec.Body.String() == ownRec.Body.String() {
		t.Fatalf("both refusals read identically: %s", pinRec.Body.String())
	}
	if !strings.Contains(pinRec.Body.String(), "Pin / unpin") {
		t.Fatalf("the pin refusal does not name Pin / unpin: %s", pinRec.Body.String())
	}
}

// TestGovernanceOnAnUnknownEntryIs404NotAForbidden — the row is read before the
// floors are applied, so a typo answers "no such entry" rather than a 403 that
// would tell the caller an entry exists.
func TestGovernanceOnAnUnknownEntryIs404NotAForbidden(t *testing.T) {
	s := loreTestServer(t)
	hireLoreStaff(t, s, "m-gov-7", "researcher")
	if rec := postLoreBump(t, s, "m-gov-7", "L-999"); rec.Code != http.StatusNotFound {
		t.Fatalf("bump on an unknown id: want 404, got %d %s", rec.Code, rec.Body.String())
	}
	if rec := postLoreState(t, s, "m-gov-7", "L-999",
		map[string]any{"state": LoreStateRetired}); rec.Code != http.StatusNotFound {
		t.Fatalf("state on an unknown id: want 404, got %d %s", rec.Code, rec.Body.String())
	}
}

// ── set_lore_entry_scope (T-236) ────────────────────────────────────────────

// loreScopeStack is a server reached through the real route table and auth
// middleware, with an owner credential from activation and an admin agent
// and a plain agent whose credentials come from the production mint.
type loreScopeStack struct {
	api                *apiServer
	h                  http.Handler
	owner, admin, user string
}

func newLoreScopeStack(t *testing.T) loreScopeStack {
	t.Helper()
	api, h, d, owner := newAPITestServer(t)
	return loreScopeStack{
		api:   api,
		h:     h,
		owner: owner,
		admin: apiTestPrincipalToken(t, api, d, principalAdminAgent, "m-scope-admin"),
		user:  apiTestPrincipalToken(t, api, d, principalAgent, "m-scope-user"),
	}
}

// seedScopedLore stores one agent-scoped entry by author, stamped at ts 100, so
// every timestamp an unmoved entry answers with is a known literal.
func seedScopedLore(t *testing.T, api *apiServer, author, sourceTaskID, title string) LoreEntry {
	t.Helper()
	e, err := api.dal.CreateLoreEntryMintingID(LoreEntry{
		ScopeKind: LoreScopeAgent, ScopeKey: author, Title: title, Body: "內容",
		AuthorID: author, SourceTaskID: sourceTaskID, State: LoreStateActive,
		EffectiveTS: 100, CreatedTS: 100, UpdatedTS: 100, LoreType: LoreTypeOther,
	})
	if err != nil {
		t.Fatalf("CreateLoreEntryMintingID: %v", err)
	}
	return e
}

func seedScopeTask(t *testing.T, api *apiServer, typeKey string) string {
	t.Helper()
	task, err := api.dal.CreateTaskMintingID(Task{
		Title: "t", TypeKey: typeKey, ExecutorKind: TaskExecutorStaff,
		Priority: TaskPriorityMid, CreatedTS: 1, UpdatedTS: 1,
	}, nil)
	if err != nil {
		t.Fatalf("CreateTaskMintingID: %v", err)
	}
	return task.ID
}

func (st loreScopeStack) setScope(t *testing.T, token, entryID, kind string) (int, map[string]any) {
	t.Helper()
	return apiJSON(t, st.h, "POST", "/api/lore/"+entryID+"/scope", token,
		`{"scope_kind":"`+kind+`"}`)
}

// loreEntryWant is one list row as a literal expectation. updated may be
// apiAnyNumber for a row a move has just stamped.
type loreEntryWant struct {
	e                LoreEntry
	kind, key, state string
	updated          any
	typeKey          string
	options          []any
}

func (w loreEntryWant) body() map[string]any {
	return map[string]any{
		"id": w.e.ID, "seq": w.e.Seq, "scope_kind": w.kind, "scope_key": w.key,
		"title": w.e.Title, "body": w.e.Body, "author_id": w.e.AuthorID,
		"source_task_id": w.e.SourceTaskID, "state": w.state, "retire_reason": "",
		"effective_ts": w.e.EffectiveTS, "created_ts": w.e.CreatedTS,
		"updated_ts": w.updated, "task_type_key": w.typeKey, "scope_options": w.options,
		"lore_type": "other",
	}
}

// wantLoreRow reads one entry back through GET /api/lore?entry_id= and compares
// the whole page with the literal.
func (st loreScopeStack) wantLoreRow(t *testing.T, want loreEntryWant) {
	t.Helper()
	status, data := apiJSON(t, st.h, "GET", "/api/lore?entry_id="+want.e.ID, st.user, "")
	if status != http.StatusOK {
		t.Fatalf("read back %s: %d %v", want.e.ID, status, data)
	}
	apiWantBody(t, data, map[string]any{
		"entries": []any{want.body()}, "limit": 30, "offset": 0, "total": 1,
		"cap_chars": 0, "first_dropped_id": "",
		"used_chars": 0, "first_dropped_chars": 0, "budget_segments": []any{},
	})
}

func scopeReceipt(id, kind, key, state string, updated any) map[string]any {
	return map[string]any{
		"id": id, "scope_kind": kind, "scope_key": key,
		"state": state, "effective_ts": 100, "updated_ts": updated,
	}
}

const loreNoTypeMsg = " has no task type to key a manual scope to — its source task " +
	"carries no type, or it has no source task and its author is not an outsource " +
	"member bound to a typed task"

func TestSetLoreEntryScope(t *testing.T) {
	st := newLoreScopeStack(t)
	staff := hireLoreStaff(t, st.api, "m-scope-staff", "researcher")
	typed := seedScopeTask(t, st.api, "tm-source")
	adhoc := seedScopeTask(t, st.api, "")
	bound := seedScopeTask(t, st.api, "tm-bound")
	for _, w := range []OutsourceWorker{
		{ID: "ow-scope-live", Codename: "O-81", TaskID: bound, Status: WorkerStatusActive, Runtime: RuntimeClaude},
		{ID: "ow-scope-gone", Codename: "O-82", TaskID: bound, Status: WorkerStatusActive, Runtime: RuntimeClaude},
		{ID: "ow-scope-adhoc", Codename: "O-83", TaskID: adhoc, Status: WorkerStatusActive, Runtime: RuntimeClaude},
	} {
		if err := st.api.dal.PutOutsourceWorker(w); err != nil {
			t.Fatalf("PutOutsourceWorker(%s): %v", w.ID, err)
		}
	}
	if w, err := st.api.dal.ReleaseWorkerByID("ow-scope-gone", 200); err != nil || w == nil {
		t.Fatalf("ReleaseWorkerByID: %v / %v", w, err)
	}
	if err := st.api.dal.putMemberWholeRowForTest(Member{
		ID: "m-scope-linked", Name: "Linked Staff", Kind: KindStaff, RoleKey: "researcher",
		Runtime: RuntimeClaude, RosterStatus: RosterStatusActive, LinkedTaskID: &bound,
	}); err != nil {
		t.Fatalf("PutMember: %v", err)
	}

	t.Run("admin and owner move an entry through every kind with the derived key", func(t *testing.T) {
		e := seedScopedLore(t, st.api, staff, typed, "會搬家的傳承")
		for _, step := range []struct{ token, kind, key string }{
			{st.admin, LoreScopeManual, "tm-source"},
			{st.owner, LoreScopeEveryone, ""},
			{st.admin, LoreScopeAgent, staff},
		} {
			status, data := st.setScope(t, step.token, e.ID, step.kind)
			if status != http.StatusOK {
				t.Fatalf("move to %s: %d %v", step.kind, status, data)
			}
			apiWantBody(t, data, scopeReceipt(e.ID, step.kind, step.key, "active", apiAnyNumber))
			st.wantLoreRow(t, loreEntryWant{e: e, kind: step.kind, key: step.key, state: "active",
				updated: apiAnyNumber, typeKey: "tm-source",
				options: []any{"manual", "agent", "everyone"}})
		}
	})

	t.Run("manual keys to the source task type, and only without one to an outsource author's bound task", func(t *testing.T) {
		for _, tc := range []struct{ name, author, source, wantKey string }{
			{"typed source task, staff author", staff, typed, "tm-source"},
			{"typed source task, outsource author bound elsewhere", "ow-scope-live", typed, "tm-source"},
			{"no source task, outsource author bound to a typed task", "ow-scope-live", "", "tm-bound"},
			{"no source task, released outsource author", "ow-scope-gone", "", "tm-bound"},
		} {
			e := seedScopedLore(t, st.api, tc.author, tc.source, tc.name)
			status, data := st.setScope(t, st.admin, e.ID, LoreScopeManual)
			if status != http.StatusOK {
				t.Fatalf("%s: %d %v", tc.name, status, data)
			}
			apiWantBody(t, data, scopeReceipt(e.ID, "manual", tc.wantKey, "active", apiAnyNumber))
		}
	})

	t.Run("manual without a derivable task type is 400 and the entry stays put", func(t *testing.T) {
		for _, tc := range []struct{ name, author, source string }{
			{"ad-hoc source task, staff author", staff, adhoc},
			{"ad-hoc source task, outsource author bound to a typed task", "ow-scope-live", adhoc},
			{"no source task, staff author", staff, ""},
			{"no source task, outsource author bound to an ad-hoc task", "ow-scope-adhoc", ""},
			{"no source task, staff author whose row carries a typed binding", "m-scope-linked", ""},
		} {
			e := seedScopedLore(t, st.api, tc.author, tc.source, tc.name)
			status, data := st.setScope(t, st.admin, e.ID, LoreScopeManual)
			if status != http.StatusBadRequest {
				t.Fatalf("%s: want 400, got %d %v", tc.name, status, data)
			}
			apiWantError(t, data, "validation_error", "lore entry "+e.ID+loreNoTypeMsg)
			st.wantLoreRow(t, loreEntryWant{e: e, kind: "agent", key: tc.author, state: "active",
				updated: 100, typeKey: "", options: []any{"agent", "everyone"}})
		}
	})

	t.Run("agent for an author with no roster row is 400 while everyone still moves it", func(t *testing.T) {
		for _, tc := range []struct{ author, msg string }{
			{"owner", `(author_id "owner")`},
			{"", `(author_id "")`},
		} {
			e := seedScopedLore(t, st.api, tc.author, typed, "沒有名冊列的撰寫人")
			status, data := st.setScope(t, st.admin, e.ID, LoreScopeAgent)
			if status != http.StatusBadRequest {
				t.Fatalf("author %q: want 400, got %d %v", tc.author, status, data)
			}
			apiWantError(t, data, "validation_error", "lore entry "+e.ID+" has no author on "+
				"the roster "+tc.msg+", so an agent scope would ride no boot document; "+
				"choose everyone or, if it has a task type, manual")
			st.wantLoreRow(t, loreEntryWant{e: e, kind: "agent", key: tc.author, state: "active",
				updated: 100, typeKey: "tm-source", options: []any{"manual", "everyone"}})

			status, data = st.setScope(t, st.admin, e.ID, LoreScopeEveryone)
			if status != http.StatusOK {
				t.Fatalf("author %q to everyone: %d %v", tc.author, status, data)
			}
			apiWantBody(t, data, scopeReceipt(e.ID, "everyone", "", "active", apiAnyNumber))
		}
	})

	t.Run("a kind other than agent, manual or everyone is 400", func(t *testing.T) {
		e := seedScopedLore(t, st.api, staff, "", "不動的傳承")
		for _, tc := range []struct{ kind, msg string }{
			{"role", `scope_kind must be agent, manual or everyone — got "role"`},
			{"roles", `scope_kind must be agent, manual or everyone — got "roles"`},
			{"", `scope_kind must be agent, manual or everyone — got ""`},
		} {
			status, data := st.setScope(t, st.admin, e.ID, tc.kind)
			if status != http.StatusBadRequest {
				t.Fatalf("scope_kind %q: want 400, got %d %v", tc.kind, status, data)
			}
			apiWantError(t, data, "validation_error", tc.msg)
		}
		st.wantLoreRow(t, loreEntryWant{e: e, kind: "agent", key: staff, state: "active",
			updated: 100, typeKey: "", options: []any{"agent", "everyone"}})
	})

	t.Run("a body carrying scope_key or missing scope_kind is 422", func(t *testing.T) {
		e := seedScopedLore(t, st.api, staff, "", "壞掉的請求")
		for _, tc := range []struct{ body, msg string }{
			{`{"scope_kind":"everyone","scope_key":"x"}`, `invalid request body: unknown field "scope_key". This tool does not accept it.`},
			{`{}`, "field required: scope_kind"},
		} {
			status, data := apiJSON(t, st.h, "POST", "/api/lore/"+e.ID+"/scope", st.admin, tc.body)
			if status != http.StatusUnprocessableEntity {
				t.Fatalf("body %s: want 422, got %d %v", tc.body, status, data)
			}
			apiWantError(t, data, "validation_error", tc.msg)
		}
		st.wantLoreRow(t, loreEntryWant{e: e, kind: "agent", key: staff, state: "active",
			updated: 100, typeKey: "", options: []any{"agent", "everyone"}})
	})

	t.Run("anyone below admin is 403, the author included, and no credential is 401", func(t *testing.T) {
		e := seedScopedLore(t, st.api, staff, "", "作者自己的")
		for _, tc := range []struct {
			name, token string
			status      int
			code, msg   string
		}{
			{"the entry's own author", apiTestAgentToken(t, st.api, staff, ""), http.StatusForbidden, "forbidden", "principal not permitted"},
			{"another plain agent", st.user, http.StatusForbidden, "forbidden", "principal not permitted"},
			{"no credential", "", http.StatusUnauthorized, "unauthorized", "missing credentials"},
		} {
			status, data := st.setScope(t, tc.token, e.ID, LoreScopeEveryone)
			if status != tc.status {
				t.Fatalf("%s: want %d, got %d %v", tc.name, tc.status, status, data)
			}
			apiWantError(t, data, tc.code, tc.msg)
		}
		st.wantLoreRow(t, loreEntryWant{e: e, kind: "agent", key: staff, state: "active",
			updated: 100, typeKey: "", options: []any{"agent", "everyone"}})
	})

	t.Run("an unknown entry is 404", func(t *testing.T) {
		status, data := st.setScope(t, st.admin, "L-9999", LoreScopeEveryone)
		if status != http.StatusNotFound {
			t.Fatalf("want 404, got %d %v", status, data)
		}
		apiWantError(t, data, "not_found", "no such lore entry: L-9999")
	})

	t.Run("the scope the entry already has is 200 and leaves updated_ts, a real move stamps it", func(t *testing.T) {
		e := seedScopedLore(t, st.api, staff, "", "原地不動")
		status, data := st.setScope(t, st.admin, e.ID, LoreScopeAgent)
		if status != http.StatusOK {
			t.Fatalf("no-op move: %d %v", status, data)
		}
		apiWantBody(t, data, scopeReceipt(e.ID, "agent", staff, "active", 100))

		status, data = st.setScope(t, st.admin, e.ID, LoreScopeEveryone)
		if status != http.StatusOK {
			t.Fatalf("real move: %d %v", status, data)
		}
		apiWantBody(t, data, scopeReceipt(e.ID, "everyone", "", "active", apiAnyNumber))
		if data["updated_ts"] == float64(100) {
			t.Fatalf("a real move left updated_ts at 100: %v", data)
		}
	})

	t.Run("a legacy role entry moves to agent keeping its pinned state", func(t *testing.T) {
		e, err := st.api.dal.CreateLoreEntryMintingID(LoreEntry{
			ScopeKind: "role", ScopeKey: "researcher", Title: "孤兒", Body: "內容",
			AuthorID: staff, State: LoreStatePinned,
			EffectiveTS: 100, CreatedTS: 100, UpdatedTS: 100, LoreType: LoreTypeOther,
		})
		if err != nil {
			t.Fatalf("seed role orphan: %v", err)
		}
		status, data := st.setScope(t, st.admin, e.ID, LoreScopeAgent)
		if status != http.StatusOK {
			t.Fatalf("move orphan: %d %v", status, data)
		}
		apiWantBody(t, data, scopeReceipt(e.ID, "agent", staff, "pinned", apiAnyNumber))
	})

	for _, shape := range windowDALShapes {
		t.Run(shape+": an author removed after the handler read the entry refuses the agent scope", func(t *testing.T) {
			d, hook, path := windowDAL(t, shape)
			api, h, _, _ := newAPITestServerOn(t, d)
			admin := apiTestPrincipalToken(t, api, d, principalAdminAgent, "m-scope-admin")
			apiTestPrincipalToken(t, api, d, principalAgent, "m-scope-author")
			e := windowLoreEntry(t, d, "m-scope-author", LoreScopeEveryone, "")
			hook.execAfterRead(t, path, "FROM lore_entry WHERE id",
				`DELETE FROM member WHERE id = 'm-scope-author'`)

			status, data := windowJSON(t, h, "POST", "/api/lore/"+e.ID+"/scope", admin, `{"scope_kind":"agent"}`)

			hook.wantFiredOnce(t)
			if status != http.StatusBadRequest {
				t.Fatalf("want 400, got %d (%v)", status, data)
			}
			apiWantError(t, data, "validation_error", "lore entry "+e.ID+" has no author on the roster "+
				`(author_id "m-scope-author"), so an agent scope would ride no boot document; `+
				"choose everyone or, if it has a task type, manual")
			windowWantLoreEntry(t, d, e.ID, LoreStateActive, LoreScopeEveryone, "", 100)
		})
	}
}

func TestListLoreEntriesServesEachEntrysTaskTypeAndScopeOptions(t *testing.T) {
	st := newLoreScopeStack(t)
	author := hireLoreStaff(t, st.api, "m-scope-list", "researcher")
	typedTask := seedScopeTask(t, st.api, "tm-listed")
	for _, tc := range []struct {
		name, author, source, typeKey string
		options                       []any
	}{
		{"a typed source task offers manual, agent and everyone", author, typedTask, "tm-listed", []any{"manual", "agent", "everyone"}},
		{"an ad-hoc source task offers agent and everyone", author, seedScopeTask(t, st.api, ""), "", []any{"agent", "everyone"}},
		{"an author with no roster row is not offered agent", "owner", typedTask, "tm-listed", []any{"manual", "everyone"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := seedScopedLore(t, st.api, tc.author, tc.source, tc.name)
			st.wantLoreRow(t, loreEntryWant{e: e, kind: "agent", key: tc.author, state: "active",
				updated: 100, typeKey: tc.typeKey, options: tc.options})
		})
	}
}

// ── lore_type ───────────────────────────────────────────────────────────────

func TestWriteLoreTypeTag(t *testing.T) {
	st := newLoreScopeStack(t)
	const me = "m-scope-user"
	for _, tc := range []struct {
		name, field, want string
	}{
		{"instruction_conflict", `,"lore_type":"instruction_conflict"`, "instruction_conflict"},
		{"instruction_supplement", `,"lore_type":"instruction_supplement"`, "instruction_supplement"},
		{"owner_decision", `,"lore_type":"owner_decision"`, "owner_decision"},
		{"owner_preference", `,"lore_type":"owner_preference"`, "owner_preference"},
		{"other", `,"lore_type":"other"`, "other"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			title := "標題 " + tc.name
			status, data := apiJSON(t, st.h, "POST", "/api/lore", st.user,
				`{"title":"`+title+`","body":"內容"`+tc.field+`}`)
			if status != http.StatusOK {
				t.Fatalf("write: %d %v", status, data)
			}
			apiWantBody(t, data, map[string]any{
				"id": apiAnyString, "seq": apiAnyNumber, "scope_kind": "agent",
				"scope_key": me, "created_ts": apiAnyNumber, "scope_note": "",
			})
			id := data["id"].(string)
			status, page := apiJSON(t, st.h, "GET", "/api/lore?entry_id="+id, st.user, "")
			if status != http.StatusOK {
				t.Fatalf("read back: %d %v", status, page)
			}
			apiWantBody(t, page, map[string]any{
				"entries": []any{map[string]any{
					"id": id, "seq": data["seq"], "scope_kind": "agent", "scope_key": me,
					"title": title, "body": "內容", "author_id": me, "source_task_id": "",
					"state": "active", "retire_reason": "", "effective_ts": apiAnyNumber,
					"created_ts": apiAnyNumber, "updated_ts": apiAnyNumber, "task_type_key": "",
					"scope_options": []any{"agent", "everyone"}, "lore_type": tc.want,
				}},
				"limit": 30, "offset": 0, "total": 1, "cap_chars": 0, "first_dropped_id": "",
				"used_chars": 0, "first_dropped_chars": 0, "budget_segments": []any{},
			})
		})
	}

	for _, missing := range []struct{ name, field string }{
		{"omitted", ``},
		{"null", `,"lore_type":null`},
		{"empty", `,"lore_type":""`},
		{"blank", `,"lore_type":"  "`},
	} {
		t.Run("refuses a "+missing.name+" type with the five values and writes nothing", func(t *testing.T) {
			status, data := apiJSON(t, st.h, "POST", "/api/lore", st.admin,
				`{"title":"不該寫進去","body":"內容"`+missing.field+`}`)
			if status != http.StatusBadRequest {
				t.Fatalf("write with %s lore_type: %d %v, want 400", missing.name, status, data)
			}
			apiWantError(t, data, "validation_error",
				"lore_type is required — nothing was written. Set it to the entry's type: "+
					"instruction_conflict (instruction conflict), instruction_supplement (instruction supplement), "+
					"owner_decision (owner decision), owner_preference (owner preference) or other. "+
					"Put the type in lore_type, not as a prefix in the title.")
			status, page := apiJSON(t, st.h, "GET", "/api/lore?author_ids=m-scope-admin", st.user, "")
			if status != http.StatusOK {
				t.Fatalf("list: %d %v", status, page)
			}
			apiWantBody(t, page, map[string]any{
				"entries": []any{}, "limit": 30, "offset": 0, "total": 0, "cap_chars": 0, "first_dropped_id": "",
				"used_chars": 0, "first_dropped_chars": 0, "budget_segments": []any{},
			})
		})
	}

	for _, bad := range []string{"owner-decision", "Owner 決策", "OTHER", "instruction_conflict,other"} {
		t.Run("refuses "+bad+" and writes nothing", func(t *testing.T) {
			status, data := apiJSON(t, st.h, "POST", "/api/lore", st.admin,
				`{"title":"不該寫進去","body":"內容","lore_type":"`+bad+`"}`)
			if status != http.StatusBadRequest {
				t.Fatalf("write with lore_type %q: %d %v, want 400", bad, status, data)
			}
			apiWantError(t, data, "validation_error",
				"lore_type must be one of instruction_conflict, instruction_supplement, "+
					"owner_decision, owner_preference or other — got "+
					strconv.Quote(bad)+"; nothing was written")
			status, page := apiJSON(t, st.h, "GET", "/api/lore?author_ids=m-scope-admin", st.user, "")
			if status != http.StatusOK {
				t.Fatalf("list: %d %v", status, page)
			}
			apiWantBody(t, page, map[string]any{
				"entries": []any{}, "limit": 30, "offset": 0, "total": 0, "cap_chars": 0, "first_dropped_id": "",
				"used_chars": 0, "first_dropped_chars": 0, "budget_segments": []any{},
			})
		})
	}
}

// The manual exit's `lore` field is renderLoreBlock's output verbatim, so the
// label rule is asserted on the whole served block. The cap is set to exactly
// the six entries' title+body: a label counted against it would drop the oldest.
func TestTaskManualLoreShowsTheTypeLabelAheadOfTheTitle(t *testing.T) {
	st := newLoreScopeStack(t)
	if err := st.api.dal.PutTaskManual(TaskManual{
		TypeKey: "tm-typed-lore", DisplayName: "Typed", SopMD: "SOP", UpdatedTS: 1,
	}); err != nil {
		t.Fatalf("PutTaskManual: %v", err)
	}
	task := seedScopeTask(t, st.api, "tm-typed-lore")
	var used int
	for _, w := range []struct{ title, loreType string }{
		{"甲一", "instruction_conflict"},
		{"乙二", "instruction_supplement"},
		{"丙三", "owner_decision"},
		{"丁四", "owner_preference"},
		{"[工作原則] 戊五", "other"},
		{"己六", "other"},
	} {
		if _, err := st.api.dal.CreateLoreEntryMintingID(LoreEntry{
			ScopeKind: LoreScopeManual, ScopeKey: "tm-typed-lore", Title: w.title, Body: "內容",
			AuthorID: "m-scope-user", SourceTaskID: task, State: LoreStateActive,
			EffectiveTS: 100, CreatedTS: 100, UpdatedTS: 100, LoreType: w.loreType,
		}); err != nil {
			t.Fatalf("seed %s: %v", w.title, err)
		}
		used += len([]rune(w.title)) + len([]rune("內容"))
	}
	st.api.loreCapCharsManual = used

	status, data := apiJSON(t, st.h, "GET", "/api/task-manuals/tm-typed-lore", st.user, "")
	if status != http.StatusOK {
		t.Fatalf("manual read: %d %v", status, data)
	}
	wantLore := "# Lore" +
		"\n\n## L-6 己六\n\n內容" +
		"\n\n## L-5 [工作原則] 戊五\n\n內容" +
		"\n\n## L-4 [Owner preference] 丁四\n\n內容" +
		"\n\n## L-3 [Owner decision] 丙三\n\n內容" +
		"\n\n## L-2 [Instruction supplement] 乙二\n\n內容" +
		"\n\n## L-1 [Instruction conflict] 甲一\n\n內容"
	if data["lore"] != wantLore {
		t.Fatalf("lore =\n%v\nwant\n%s", data["lore"], wantLore)
	}
}

func TestStaffBootDocumentShowsTheTypeLabelAheadOfTheTitle(t *testing.T) {
	st := newLoreScopeStack(t)
	me := hireLoreStaff(t, st.api, "m-lore-boot", defaultBootRole)
	for _, w := range []struct{ title, loreType string }{
		{"庚七", "owner_decision"},
		{"[工作原則] 辛八", "other"},
		{"壬九", "other"},
		{"癸十", "instruction_conflict"},
	} {
		if _, err := st.api.dal.CreateLoreEntryMintingID(LoreEntry{
			ScopeKind: LoreScopeAgent, ScopeKey: me, Title: w.title, Body: "內容",
			AuthorID: me, State: LoreStateActive,
			EffectiveTS: 100, CreatedTS: 100, UpdatedTS: 100, LoreType: w.loreType,
		}); err != nil {
			t.Fatalf("seed %s: %v", w.title, err)
		}
	}
	status, data := apiJSON(t, st.h, "GET", "/api/members/"+me+"/boot-context", st.owner, "")
	if status != http.StatusOK {
		t.Fatalf("boot-context: %d %v", status, data)
	}
	const wantBlock = "\n\n# Lore" +
		"\n\n## L-4 [Instruction conflict] 癸十\n\n內容" +
		"\n\n## L-3 壬九\n\n內容" +
		"\n\n## L-2 [工作原則] 辛八\n\n內容" +
		"\n\n## L-1 [Owner decision] 庚七\n\n內容\n\n"
	doc, _ := data["context"].(string)
	if strings.Count(doc, "# Lore") != 1 || !strings.Contains(doc, wantBlock) {
		t.Fatalf("boot document does not carry exactly this 傳承 block:\n%s\n--- doc ---\n%s", wantBlock, doc)
	}
}

// The 400 is the only place a member that booted before the type existed
// learns the field, so its full text has to reach the agent through the tool.
func TestWriteLoreToolCallWithoutATypeHandsTheAgentTheFiveValues(t *testing.T) {
	api, h, d, owner := newAPITestServer(t)
	api.loopback = h
	token := apiTestPrincipalToken(t, api, d, principalAgent, "m-lore-mcp")

	status, data := apiMCP(t, h, token,
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"write_lore_entry","arguments":{"title":"一件事","body":"內容"}}}`)

	if status != 200 {
		t.Fatalf("want 200, got %d (%v)", status, data)
	}
	result, _ := data["result"].(map[string]any)
	if result == nil || result["isError"] != true {
		t.Fatalf("want a tool error, got %v", data)
	}
	content, _ := result["content"].([]any)
	first, _ := content[0].(map[string]any)
	want := `{"error":{"code":"validation_error","message":"lore_type is required — nothing was written. ` +
		`Set it to the entry's type: instruction_conflict (instruction conflict), instruction_supplement (instruction supplement), ` +
		`owner_decision (owner decision), owner_preference (owner preference) or other. ` +
		`Put the type in lore_type, not as a prefix in the title. To see how to call this tool, read its input schema ` +
		`before retrying: in Claude Code, call ToolSearch with query \"select:mcp__officraft__write_lore_entry\"; ` +
		`in other runtimes, read the \"write_lore_entry\" entry returned by MCP tools/list."}}`
	if len(content) != 1 || first["type"] != "text" || first["text"] != want {
		t.Fatalf("the agent must receive the whole refusal, got %v", content)
	}
	if status, page := apiJSON(t, h, "GET", "/api/lore", owner, ""); status != 200 ||
		len(page["entries"].([]any)) != 0 {
		t.Fatalf("a refused write must leave no entry, got %d %v", status, page)
	}
}

// ── budgets and in-place edit ───────────────────────────────────────────────

// seedLoreAt stores one entry of title+body characters at ts, in state.
func seedLoreAt(t *testing.T, api *apiServer, kind, key, author, title, state string, ts float64) LoreEntry {
	t.Helper()
	e, err := api.dal.CreateLoreEntryMintingID(LoreEntry{
		ScopeKind: kind, ScopeKey: key, Title: title, Body: "內容",
		AuthorID: author, State: state, LoreType: LoreTypeOther,
		EffectiveTS: ts, CreatedTS: ts, UpdatedTS: ts,
	})
	if err != nil {
		t.Fatalf("seed %s: %v", title, err)
	}
	return e
}

func budgetTarget(kind, key string, capChars, used, entries, dropped int) map[string]any {
	return map[string]any{"scope_kind": kind, "scope_key": key, "cap_chars": capChars,
		"used_chars": used, "entry_count": entries, "dropped_count": dropped}
}

func budgetSegment(kind string, entries, chars, fitted, fittedChars int) map[string]any {
	return map[string]any{"scope_kind": kind, "entry_count": entries, "chars": chars,
		"fitted_count": fitted, "fitted_chars": fittedChars}
}

func TestListLoreBudgets(t *testing.T) {
	st := newLoreScopeStack(t)
	warden := apiTestPrincipalToken(t, st.api, st.api.dal, principalMachine, "m-budget-warden")
	adhoc := seedScopeTask(t, st.api, "")
	for _, w := range []OutsourceWorker{
		{ID: "ow-budget-live", Codename: "O-91", TaskID: adhoc, Status: WorkerStatusActive, Runtime: RuntimeClaude},
		{ID: "ow-budget-gone", Codename: "O-92", TaskID: adhoc, Status: WorkerStatusActive, Runtime: RuntimeClaude},
	} {
		if err := st.api.dal.PutOutsourceWorker(w); err != nil {
			t.Fatalf("PutOutsourceWorker(%s): %v", w.ID, err)
		}
	}
	if w, err := st.api.dal.ReleaseWorkerByID("ow-budget-gone", 200); err != nil || w == nil {
		t.Fatalf("ReleaseWorkerByID: %v / %v", w, err)
	}
	if err := st.api.dal.PutTaskManual(TaskManual{
		TypeKey: "tm-budget", DisplayName: "預算手冊", SopMD: "SOP", UpdatedTS: 1,
	}); err != nil {
		t.Fatalf("PutTaskManual: %v", err)
	}

	// Every entry costs 5 characters (a 3-character title and 內容).
	const user = "m-scope-user"
	seedLoreAt(t, st.api, LoreScopeEveryone, "", user, "眾一一", LoreStateActive, 300)
	seedLoreAt(t, st.api, LoreScopeEveryone, "", user, "眾二二", LoreStateActive, 301)
	seedLoreAt(t, st.api, LoreScopeEveryone, "", user, "眾廢廢", LoreStateRetired, 302)
	seedLoreAt(t, st.api, LoreScopeAgent, user, user, "我一一", LoreStateActive, 100)
	seedLoreAt(t, st.api, LoreScopeAgent, user, user, "我二二", LoreStateActive, 101)
	seedLoreAt(t, st.api, LoreScopeAgent, user, user, "我三三", LoreStateActive, 102)
	seedLoreAt(t, st.api, LoreScopeAgent, user, user, "我廢廢", LoreStateRetired, 103)
	seedLoreAt(t, st.api, LoreScopeAgent, "ow-budget-live", "ow-budget-live", "外一一", LoreStateActive, 100)
	seedLoreAt(t, st.api, LoreScopeAgent, "ow-budget-gone", "ow-budget-gone", "走一一", LoreStateActive, 100)
	seedLoreAt(t, st.api, LoreScopeManual, "tm-budget", user, "手一一", LoreStateActive, 100)
	seedLoreAt(t, st.api, LoreScopeManual, "tm-budget", user, "手二二", LoreStateActive, 101)
	seedLoreAt(t, st.api, LoreScopeManual, "tm-budget", user, "手三三", LoreStateActive, 102)
	seedLoreAt(t, st.api, LoreScopeManual, "tm-budget", user, "手廢廢", LoreStateRetired, 103)

	budgets := func(t *testing.T) map[string]any {
		t.Helper()
		status, data := apiJSON(t, st.h, "GET", "/api/lore/budgets", st.user, "")
		if status != http.StatusOK {
			t.Fatalf("budgets: %d %v", status, data)
		}
		return data
	}
	droppedByTitle := func(t *testing.T, query string) map[string]any {
		t.Helper()
		status, data := apiJSON(t, st.h, "GET", "/api/lore?"+query, st.user, "")
		if status != http.StatusOK {
			t.Fatalf("%s: %d %v", query, status, data)
		}
		out := map[string]any{}
		for _, raw := range data["entries"].([]any) {
			e := raw.(map[string]any)
			if d, ok := e["dropped"]; ok {
				out[e["title"].(string)] = d
			} else {
				out[e["title"].(string)] = "absent"
			}
		}
		return out
	}

	t.Run("one target per boot document, live entries only, retired and off-roster members left out", func(t *testing.T) {
		st.api.loreCapCharsRole = 20
		st.api.loreCapCharsManual = 12
		apiWantBody(t, budgets(t), map[string]any{"targets": []any{
			budgetTarget("everyone", "", 20, 10, 2, 0),
			budgetTarget("agent", "kip", 20, 10, 2, 0),
			budgetTarget("agent", "m-scope-admin", 20, 10, 2, 0),
			budgetTarget("agent", "m-scope-user", 20, 20, 5, 1),
			budgetTarget("agent", "mira", 20, 10, 2, 0),
			budgetTarget("agent", "ow-budget-live", 20, 15, 3, 0),
			budgetTarget("manual", "builtin-remote-access", 12, 0, 0, 0),
			budgetTarget("manual", "builtin-disk-cleanup", 12, 0, 0, 0),
			budgetTarget("manual", "builtin-role-design", 12, 0, 0, 0),
			budgetTarget("manual", "builtin-task-manual-design", 12, 0, 0, 0),
			budgetTarget("manual", "builtin-lore-cleanup", 12, 0, 0, 0),
			budgetTarget("manual", "tm-budget", 12, 10, 3, 1),
		}})
	})

	t.Run("a member counts the everyone entries among its entries, and the ones that overflow its cap as dropped", func(t *testing.T) {
		st.api.loreCapCharsRole = 7
		st.api.loreCapCharsManual = 12
		apiWantBody(t, budgets(t), map[string]any{"targets": []any{
			budgetTarget("everyone", "", 7, 5, 2, 1),
			budgetTarget("agent", "kip", 7, 5, 2, 1),
			budgetTarget("agent", "m-scope-admin", 7, 5, 2, 1),
			budgetTarget("agent", "m-scope-user", 7, 5, 5, 4),
			budgetTarget("agent", "mira", 7, 5, 2, 1),
			budgetTarget("agent", "ow-budget-live", 7, 5, 3, 2),
			budgetTarget("manual", "builtin-remote-access", 12, 0, 0, 0),
			budgetTarget("manual", "builtin-disk-cleanup", 12, 0, 0, 0),
			budgetTarget("manual", "builtin-role-design", 12, 0, 0, 0),
			budgetTarget("manual", "builtin-task-manual-design", 12, 0, 0, 0),
			budgetTarget("manual", "builtin-lore-cleanup", 12, 0, 0, 0),
			budgetTarget("manual", "tm-budget", 12, 10, 3, 1),
		}})
		apiWantBody(t, droppedByTitle(t, "scope_kind=agent&scope_key=m-scope-user"), map[string]any{
			"我三三": true, "我二二": true, "我一一": true, "我廢廢": "absent",
		})
	})

	t.Run("GET /api/lore for one target marks each entry dropped or not for that whole target, whatever the filter or page", func(t *testing.T) {
		st.api.loreCapCharsRole = 20
		st.api.loreCapCharsManual = 12
		for _, tc := range []struct {
			name, query string
			want        map[string]any
		}{
			{"a member's whole list", "scope_kinds=everyone&scope_kinds=agent&scope_keys=m-scope-user", map[string]any{
				"眾二二": false, "眾一一": false, "我三三": false, "我二二": false, "我一一": true,
				"眾廢廢": "absent", "我廢廢": "absent",
			}},
			{"agent alone", "scope_kind=agent&scope_key=m-scope-user", map[string]any{
				"我三三": false, "我二二": false, "我一一": true, "我廢廢": "absent",
			}},
			{"everyone", "scope_kind=everyone", map[string]any{
				"眾二二": false, "眾一一": false, "眾廢廢": "absent",
			}},
			{"manual", "scope_kind=manual&scope_key=tm-budget", map[string]any{
				"手三三": false, "手二二": false, "手一一": true, "手廢廢": "absent",
			}},
			{"a title search", "scope_kinds=everyone&scope_kinds=agent&scope_keys=m-scope-user&q=%E4%B8%80%E4%B8%80", map[string]any{
				"眾一一": false, "我一一": true,
			}},
			{"a page past the first", "scope_kinds=everyone&scope_kinds=agent&scope_keys=m-scope-user&states=active&limit=2&offset=3", map[string]any{
				"我二二": false, "我一一": true,
			}},
			{"a kind without a key", "scope_kind=manual", map[string]any{
				"手三三": "absent", "手二二": "absent", "手一一": "absent", "手廢廢": "absent",
			}},
			{"two members", "scope_kind=agent&scope_keys=m-scope-user&scope_keys=ow-budget-live", map[string]any{
				"我三三": "absent", "我二二": "absent", "我一一": "absent", "我廢廢": "absent", "外一一": "absent",
			}},
		} {
			t.Run(tc.name, func(t *testing.T) {
				apiWantBody(t, droppedByTitle(t, tc.query), tc.want)
			})
		}
	})

	t.Run("GET /api/lore for one target reports the numbers its budget reports", func(t *testing.T) {
		st.api.loreCapCharsRole = 20
		st.api.loreCapCharsManual = 12
		apiWantBody(t, budgets(t)["targets"].([]any)[3].(map[string]any),
			budgetTarget("agent", "m-scope-user", 20, 20, 5, 1))
		for _, tc := range []struct {
			name, query string
			want        map[string]any
		}{
			{"agent", "scope_kind=agent&scope_key=m-scope-user", map[string]any{
				"total": 3, "cap_chars": 20, "used_chars": 20, "first_dropped_id": apiAnyString, "first_dropped_chars": 5,
				"budget_segments": []any{budgetSegment("everyone", 2, 10, 2, 10), budgetSegment("agent", 3, 15, 2, 10)},
			}},
			{"everyone", "scope_kind=everyone", map[string]any{
				"total": 2, "cap_chars": 20, "used_chars": 10, "first_dropped_id": "", "first_dropped_chars": 0,
				"budget_segments": []any{budgetSegment("everyone", 2, 10, 2, 10)},
			}},
			{"manual", "scope_kind=manual&scope_key=tm-budget", map[string]any{
				"total": 3, "cap_chars": 12, "used_chars": 10, "first_dropped_id": apiAnyString, "first_dropped_chars": 5,
				"budget_segments": []any{budgetSegment("manual", 3, 15, 2, 10)},
			}},
			{"a member with no entries of its own", "scope_kind=agent&scope_key=m-scope-admin", map[string]any{
				"total": 0, "cap_chars": 20, "used_chars": 10, "first_dropped_id": "", "first_dropped_chars": 0,
				"budget_segments": []any{budgetSegment("everyone", 2, 10, 2, 10), budgetSegment("agent", 0, 0, 0, 0)},
			}},
		} {
			status, data := apiJSON(t, st.h, "GET", "/api/lore?states=active&limit=1&"+tc.query, st.user, "")
			if status != http.StatusOK {
				t.Fatalf("%s page: %d %v", tc.name, status, data)
			}
			delete(data, "entries")
			want := map[string]any{"limit": 1, "offset": 0}
			for k, v := range tc.want {
				want[k] = v
			}
			apiWantBody(t, data, want)
		}
	})

	t.Run("a member's budget counts exactly the entries its boot document carries", func(t *testing.T) {
		st.api.loreCapCharsRole = 17
		me := hireLoreStaff(t, st.api, "m-budget-boot", defaultBootRole)
		everyone, err := st.api.dal.ListLoreEntriesLive(LoreScopeEveryone, "")
		if err != nil {
			t.Fatalf("ListLoreEntriesLive: %v", err)
		}
		live := append([]LoreEntry{}, everyone...)
		for i, title := range []string{"甲一一", "乙二二", "丙三三"} {
			live = append(live, seedLoreAt(t, st.api, LoreScopeAgent, me, me, title, LoreStateActive, float64(100+i)))
		}

		status, data := apiJSON(t, st.h, "GET", "/api/members/"+me+"/boot-context", st.owner, "")
		if status != http.StatusOK {
			t.Fatalf("boot-context: %d %v", status, data)
		}
		doc, _ := data["context"].(string)
		carried := 0
		for _, e := range live {
			if strings.Contains(doc, "\n## "+e.ID+" ") {
				carried++
			}
		}
		if carried != 3 {
			t.Fatalf("fixture: want the two 所有人 entries and one own entry carried, got %d:\n%s", carried, doc)
		}

		var got map[string]any
		for _, target := range budgets(t)["targets"].([]any) {
			if m := target.(map[string]any); m["scope_key"] == me {
				got = m
			}
		}
		apiWantBody(t, got, budgetTarget("agent", me, 17, 15, 5, 2))
	})

	// The member's own entries (effective 400/401) are NEWER than every everyone
	// entry (300/301), so they are walked first and the cap falls inside
	// everyone: the agent line has nothing to draw, the everyone segment drops.
	t.Run("own entries newer than everyone's fit first and the drops land in the everyone segment", func(t *testing.T) {
		st.api.loreCapCharsRole = 12
		me := hireLoreStaff(t, st.api, "m-budget-newer", defaultBootRole)
		seedLoreAt(t, st.api, LoreScopeAgent, me, me, "新一一", LoreStateActive, 400)
		seedLoreAt(t, st.api, LoreScopeAgent, me, me, "新二二", LoreStateActive, 401)

		status, data := apiJSON(t, st.h, "GET", "/api/lore?states=active&limit=1&scope_kind=agent&scope_key="+me, st.user, "")
		if status != http.StatusOK {
			t.Fatalf("page: %d %v", status, data)
		}
		delete(data, "entries")
		apiWantBody(t, data, map[string]any{"limit": 1, "offset": 0, "total": 2,
			"cap_chars": 12, "used_chars": 10, "first_dropped_id": "", "first_dropped_chars": 0,
			"budget_segments": []any{budgetSegment("everyone", 2, 10, 0, 0), budgetSegment("agent", 2, 10, 2, 10)},
		})
		apiWantBody(t, droppedByTitle(t, "scope_kinds=everyone&scope_kinds=agent&scope_keys="+me), map[string]any{
			"新二二": false, "新一一": false, "眾二二": true, "眾一一": true, "眾廢廢": "absent",
		})

		var got map[string]any
		for _, target := range budgets(t)["targets"].([]any) {
			if m := target.(map[string]any); m["scope_key"] == me {
				got = m
			}
		}
		apiWantBody(t, got, budgetTarget("agent", me, 12, 10, 4, 2))
	})

	t.Run("a warden is below the floor and no credential is 401", func(t *testing.T) {
		for _, tc := range []struct {
			name, token string
			status      int
			code, msg   string
		}{
			{"warden", warden, http.StatusForbidden, "forbidden", "principal not permitted"},
			{"no credential", "", http.StatusUnauthorized, "unauthorized", "missing credentials"},
		} {
			status, data := apiJSON(t, st.h, "GET", "/api/lore/budgets", tc.token, "")
			if status != tc.status {
				t.Fatalf("%s: want %d, got %d %v", tc.name, tc.status, status, data)
			}
			apiWantError(t, data, tc.code, tc.msg)
		}
	})
}

func TestEditLoreEntry(t *testing.T) {
	st := newLoreScopeStack(t)
	const author = "m-scope-user"
	other := apiTestPrincipalToken(t, st.api, st.api.dal, principalAgent, "m-edit-other")
	warden := apiTestPrincipalToken(t, st.api, st.api.dal, principalMachine, "m-edit-warden")
	st.api.loreCapCharsTitle = 4
	st.api.loreCapCharsBody = 6

	edit := func(t *testing.T, token, entryID, body string) (int, map[string]any) {
		t.Helper()
		return apiJSON(t, st.h, "PATCH", "/api/lore/"+entryID, token, body)
	}
	row := func(e LoreEntry, title, body, loreType, state string, updated any) map[string]any {
		return map[string]any{
			"id": e.ID, "seq": e.Seq, "scope_kind": "agent", "scope_key": author,
			"title": title, "body": body, "author_id": author, "source_task_id": "",
			"state": state, "retire_reason": "", "effective_ts": 100, "created_ts": 100,
			"updated_ts": updated, "task_type_key": "", "scope_options": []any{"agent", "everyone"},
			"lore_type": loreType,
		}
	}
	wantRow := func(t *testing.T, want map[string]any) {
		t.Helper()
		status, data := apiJSON(t, st.h, "GET", "/api/lore?entry_id="+want["id"].(string), st.user, "")
		if status != http.StatusOK {
			t.Fatalf("read back: %d %v", status, data)
		}
		apiWantBody(t, data, map[string]any{
			"entries": []any{want}, "limit": 30, "offset": 0, "total": 1, "cap_chars": 0,
			"first_dropped_id": "", "used_chars": 0, "first_dropped_chars": 0,
			"budget_segments": []any{},
		})
	}

	t.Run("the author, an admin and the owner each change the text in place", func(t *testing.T) {
		e := seedScopedLore(t, st.api, author, "", "舊標題")
		for _, step := range []struct {
			token, body           string
			title, text, loreType string
		}{
			{st.user, `{"title":" 新標題 ","body":" 新內容 ","lore_type":"owner_decision"}`, "新標題", "新內容", "owner_decision"},
			{st.admin, `{"body":"管理改的"}`, "新標題", "管理改的", "owner_decision"},
			{st.owner, `{"lore_type":"instruction_supplement","title":null}`, "新標題", "管理改的", "instruction_supplement"},
		} {
			status, data := edit(t, step.token, e.ID, step.body)
			if status != http.StatusOK {
				t.Fatalf("edit %s: %d %v", step.body, status, data)
			}
			apiWantBody(t, data, map[string]any{"id": e.ID, "updated_ts": apiAnyNumber})
			if data["updated_ts"] == float64(100) {
				t.Fatalf("an edit left updated_ts at 100: %v", data)
			}
			wantRow(t, row(e, step.title, step.text, step.loreType, "active", data["updated_ts"]))
		}
	})

	t.Run("an edit reaches the member's boot document and keeps the entry's place", func(t *testing.T) {
		me := hireLoreStaff(t, st.api, "m-edit-boot", defaultBootRole)
		older := seedLoreAt(t, st.api, LoreScopeAgent, me, me, "舊一", LoreStateActive, 100)
		newer := seedLoreAt(t, st.api, LoreScopeAgent, me, me, "新二", LoreStateActive, 200)
		status, data := edit(t, st.owner, older.ID, `{"title":"改過","body":"改過的","lore_type":"owner_decision"}`)
		if status != http.StatusOK {
			t.Fatalf("edit: %d %v", status, data)
		}
		status, data = apiJSON(t, st.h, "GET", "/api/members/"+me+"/boot-context", st.owner, "")
		if status != http.StatusOK {
			t.Fatalf("boot-context: %d %v", status, data)
		}
		wantBlock := "\n\n# Lore" +
			"\n\n## " + newer.ID + " 新二\n\n內容" +
			"\n\n## " + older.ID + " [Owner decision] 改過\n\n改過的\n\n"
		doc, _ := data["context"].(string)
		if strings.Count(doc, "# Lore") != 1 || !strings.Contains(doc, wantBlock) {
			t.Fatalf("boot document does not carry exactly this 傳承 block:\n%s\n--- doc ---\n%s", wantBlock, doc)
		}
	})

	t.Run("a pinned entry is out of its author's reach and inside an admin's", func(t *testing.T) {
		e, err := st.api.dal.CreateLoreEntryMintingID(LoreEntry{
			ScopeKind: LoreScopeAgent, ScopeKey: author, Title: "釘住", Body: "內容",
			AuthorID: author, State: LoreStatePinned, LoreType: LoreTypeOther,
			EffectiveTS: 100, CreatedTS: 100, UpdatedTS: 100,
		})
		if err != nil {
			t.Fatalf("seed pinned: %v", err)
		}
		status, data := edit(t, st.user, e.ID, `{"title":"作者改"}`)
		if status != http.StatusForbidden {
			t.Fatalf("author on a pinned entry: want 403, got %d %v", status, data)
		}
		apiWantError(t, data, "forbidden", "a pinned entry is edited only by an admin — it sorts "+
			"ahead of every other entry in its scope and survives the cap at the expense of "+
			"everyone else's, so while it is pinned its text is not the writer's call. Ask the "+
			"owner or an admin.")
		wantRow(t, row(e, "釘住", "內容", "other", "pinned", 100))

		status, data = edit(t, st.admin, e.ID, `{"title":"管理改"}`)
		if status != http.StatusOK {
			t.Fatalf("admin on a pinned entry: %d %v", status, data)
		}
		wantRow(t, row(e, "管理改", "內容", "other", "pinned", data["updated_ts"]))
	})

	t.Run("refusals change nothing", func(t *testing.T) {
		e := seedScopedLore(t, st.api, author, "", "不動")
		for _, tc := range []struct {
			name, token, body string
			status            int
			code, msg         string
		}{
			{"another plain agent", other, `{"title":"別人改"}`, http.StatusForbidden, "forbidden",
				"you may only Retire, Activate, Bump to latest or Edit an entry you WROTE — this one has a different " +
					"author, and an entry is governed by the member who wrote it. An admin or the " +
					"owner can act on any entry."},
			{"an empty body", st.user, `{}`, http.StatusBadRequest, "validation_error",
				"send at least one of title, body or lore_type — nothing was changed"},
			{"all three null", st.user, `{"title":null,"body":null,"lore_type":null}`, http.StatusBadRequest,
				"validation_error", "send at least one of title, body or lore_type — nothing was changed"},
			{"a blank title", st.user, `{"title":"  "}`, http.StatusBadRequest, "validation_error",
				"title must not be blank — leave it out to keep the current title; nothing was changed"},
			{"a blank body", st.user, `{"body":""}`, http.StatusBadRequest, "validation_error",
				"body must not be blank — leave it out to keep the current body; nothing was changed"},
			{"a title over the cap", st.user, `{"title":"一二三四五"}`, http.StatusBadRequest, "validation_error",
				docCapRefusal(4, "lore entry title", "不動", "一二三四五")},
			{"a body over the cap", st.user, `{"body":"一二三四五六七"}`, http.StatusBadRequest, "validation_error",
				docCapRefusal(6, "lore entry body", "內容", "一二三四五六七")},
			{"a lore_type outside the vocabulary", st.user, `{"lore_type":"Owner 決策"}`, http.StatusBadRequest, "validation_error",
				`lore_type must be one of instruction_conflict, instruction_supplement, owner_decision, ` +
					`owner_preference or other — got "Owner 決策"; nothing was written`},
			{"a blank lore_type", st.user, `{"lore_type":""}`, http.StatusBadRequest, "validation_error",
				`lore_type must be one of instruction_conflict, instruction_supplement, owner_decision, ` +
					`owner_preference or other — got ""; nothing was written`},
			{"a field the edit does not take", st.user, `{"title":"新","state":"retired"}`, http.StatusUnprocessableEntity,
				"validation_error", `invalid request body: unknown field "state". This tool does not accept it.`},
			{"a warden", warden, `{"title":"機器改"}`, http.StatusForbidden, "forbidden", "principal not permitted"},
			{"no credential", "", `{"title":"沒人改"}`, http.StatusUnauthorized, "unauthorized", "missing credentials"},
		} {
			status, data := edit(t, tc.token, e.ID, tc.body)
			if status != tc.status {
				t.Fatalf("%s: want %d, got %d %v", tc.name, tc.status, status, data)
			}
			apiWantError(t, data, tc.code, tc.msg)
		}
		wantRow(t, row(e, "不動", "內容", "other", "active", 100))
	})

	t.Run("a field already over a lowered cap may be edited shorter, never longer, and an untouched one is not judged", func(t *testing.T) {
		e, err := st.api.dal.CreateLoreEntryMintingID(LoreEntry{
			ScopeKind: LoreScopeAgent, ScopeKey: author, Title: "一二三四五六七八", Body: "一二三四五六七八九",
			AuthorID: author, State: LoreStateActive, LoreType: LoreTypeOther,
			EffectiveTS: 100, CreatedTS: 100, UpdatedTS: 100,
		})
		if err != nil {
			t.Fatalf("seed over-cap: %v", err)
		}
		for _, tc := range []struct {
			name, body string
			msg        string
		}{
			{"a shorter title beside the untouched over-cap body", `{"title":"一二三四五六"}`, ""},
			{"a title that grows again", `{"title":"一二三四五六七"}`,
				docCapRefusal(4, "lore entry title", "一二三四五六", "一二三四五六七")},
			{"a title as long as the stored one", `{"title":"六五四三二一"}`,
				docCapRefusal(4, "lore entry title", "一二三四五六", "六五四三二一")},
			{"a body that grows", `{"body":"一二三四五六七八九十"}`,
				docCapRefusal(6, "lore entry body", "一二三四五六七八九", "一二三四五六七八九十")},
			{"the over-cap body sent back unchanged beside a new title", `{"title":"短","body":"一二三四五六七八九"}`, ""},
		} {
			status, data := edit(t, st.user, e.ID, tc.body)
			if tc.msg == "" {
				if status != http.StatusOK {
					t.Fatalf("%s: want 200, got %d %v", tc.name, status, data)
				}
				continue
			}
			if status != http.StatusBadRequest {
				t.Fatalf("%s: want 400, got %d %v", tc.name, status, data)
			}
			apiWantError(t, data, "validation_error", tc.msg)
		}
		status, data := apiJSON(t, st.h, "GET", "/api/lore?entry_id="+e.ID, st.user, "")
		if status != http.StatusOK {
			t.Fatalf("read back: %d %v", status, data)
		}
		got := data["entries"].([]any)[0].(map[string]any)
		if got["title"] != "短" || got["body"] != "一二三四五六七八九" {
			t.Fatalf("stored title/body = %q/%q, want 短/一二三四五六七八九", got["title"], got["body"])
		}
	})

	t.Run("a text edit retains the pre-edit title and body, named by the editor, and only the newest three are kept", func(t *testing.T) {
		hs := newLoreScopeStack(t)
		e := seedScopedLore(t, hs.api, author, "", "第零版")
		history := func(t *testing.T) []any {
			t.Helper()
			rec := apiRequest(t, hs.h, "GET", "/api/document-history/lore_entry/"+e.ID, hs.user, "")
			var out []any
			if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
				t.Fatalf("history: %d %s", rec.Code, rec.Body.String())
			}
			return out
		}
		version := func(id int, actor string, titleChars, bodyChars int) map[string]any {
			return map[string]any{"id": id, "created_ts": apiAnyNumber, "actor_id": actor,
				"tombstoned": false, "field_chars": map[string]any{"title": titleChars, "body": bodyChars}}
		}

		if status, data := apiJSON(t, hs.h, "PATCH", "/api/lore/"+e.ID, hs.admin, `{"title":"第一版","body":"改一"}`); status != http.StatusOK {
			t.Fatalf("edit 1: %d %v", status, data)
		}
		apiWantValue(t, "history", any(history(t)), []any{version(1, "m-scope-admin", 3, 2)})
		status, data := apiJSON(t, hs.h, "GET", "/api/document-history/lore_entry/"+e.ID+"/1", hs.user, "")
		if status != http.StatusOK {
			t.Fatalf("version 1: %d %v", status, data)
		}
		apiWantBody(t, data, map[string]any{"kind": "lore_entry", "key": e.ID, "id": 1,
			"content": map[string]any{"title": "第零版", "body": "內容"}})

		for _, body := range []string{
			`{"lore_type":"owner_preference"}`,
			`{"title":"第一版","body":"改一"}`,
			`{"title":"第一版","lore_type":"other"}`,
		} {
			if status, data := apiJSON(t, hs.h, "PATCH", "/api/lore/"+e.ID, hs.user, body); status != http.StatusOK {
				t.Fatalf("edit %s: %d %v", body, status, data)
			}
		}
		apiWantValue(t, "history after edits that change no text", any(history(t)), []any{version(1, "m-scope-admin", 3, 2)})

		for _, body := range []string{`{"body":"改二二"}`, `{"title":"第三版"}`, `{"body":"改四四四"}`} {
			if status, data := apiJSON(t, hs.h, "PATCH", "/api/lore/"+e.ID, hs.user, body); status != http.StatusOK {
				t.Fatalf("edit %s: %d %v", body, status, data)
			}
		}
		apiWantValue(t, "history after four text edits", any(history(t)), []any{
			version(4, author, 3, 3),
			version(3, author, 3, 3),
			version(2, author, 3, 2),
		})
		status, data = apiJSON(t, hs.h, "GET", "/api/document-history/lore_entry/"+e.ID+"/1", hs.user, "")
		if status != http.StatusNotFound {
			t.Fatalf("the oldest version must be pruned: %d %v", status, data)
		}
	})

	t.Run("an unknown entry is 404", func(t *testing.T) {
		status, data := edit(t, st.admin, "L-9999", `{"title":"沒有"}`)
		if status != http.StatusNotFound {
			t.Fatalf("want 404, got %d %v", status, data)
		}
		apiWantError(t, data, "not_found", "no such lore entry: L-9999")
	})
}
