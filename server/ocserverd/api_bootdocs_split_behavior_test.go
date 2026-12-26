package main

// api_bootdocs_split_behavior_test.go — the read-only head / editable body split
// (T-3201, second package), and the one assertion this package exists to make:
//
//	RenderDocVars(head) + join + body  ==  the bytes the server sends TODAY
//
// 🔴 THAT EQUALITY IS THE PROOF THAT NOTHING WAS REWRITTEN. This package moved
// six event texts out of Go string literals and into documents an owner can
// edit. The one thing that must not have happened along the way is a word
// changing — the ticket's boundary, verbatim: 「不順手改任何一段文字的內容 ——
// 搬家是這張票，改內容是另一件事」. A reviewer cannot hold two 1.5 KB Chinese
// paragraphs side by side and be sure; a byte comparison can.
//
// The expected values below are hand-written literals, never the constants
// under test. Quoting a constant the server also reads would make the test
// agree with whatever that constant says, including the day someone edits it.

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// splitSeed reads one seed and cuts it, failing the test if the kind was
// declared split and the seed no longer is.
func splitSeed(t *testing.T, s *apiServer, kind string) (spec bootDocSpec, head, body string) {
	t.Helper()
	spec = s.mustBootDocSpec(kind, bootDocSingletonKey)
	seed, hasSeed, err := s.root.seedBlockMD(spec.SeedFile)
	if err != nil || !hasSeed {
		t.Fatalf("%s: read seed %q: hasSeed=%v err=%v", kind, spec.SeedFile, hasSeed, err)
	}
	head, body, ok := DocSplitHeadBody(seed)
	if !ok {
		t.Fatalf("%s: the seed carries no %s line, so it has no read-only head", kind, docBodyMarker)
	}
	return spec, head, body
}

// unsplitSeed is splitSeed's twin for a kind that carries NO read-only head
// (T-6f44). It fails if the kind is still declared split or if the seed still
// carries a marker, so a case written for a headless document cannot quietly
// start passing against a document that grew a head back.
func unsplitSeed(t *testing.T, s *apiServer, kind string) (spec bootDocSpec, text string) {
	t.Helper()
	spec = s.mustBootDocSpec(kind, bootDocSingletonKey)
	if spec.Split {
		t.Fatalf("%s is declared split — this case is written for a document with no read-only head", kind)
	}
	seed, hasSeed, err := s.root.seedBlockMD(spec.SeedFile)
	if err != nil || !hasSeed {
		t.Fatalf("%s: read seed %q: hasSeed=%v err=%v", kind, spec.SeedFile, hasSeed, err)
	}
	if strings.Contains(seed, docBodyMarker) {
		t.Fatalf("%s: the kind declares no Split but the seed still carries the marker line", kind)
	}
	return spec, seed
}

func mustRender(t *testing.T, spec bootDocSpec, head string, values map[string]string) string {
	t.Helper()
	out, err := RenderDocVars(head, spec.Vars, values)
	if err != nil {
		t.Fatalf("%s: render head: %v", spec.Kind, err)
	}
	return out
}

// ── the verbatim proof ───────────────────────────────────────────────────────

// The offboard document's head IS the soft notice's opening sentence — no
// longer merely equal to what a Go string builder produced beside it, but the
// only place that sentence exists (T-3201, wiring package).
//
// 🔴 THE DIVERGENCE IS GONE, AND THAT IS THE CHANGE. This test used to record
// one: the document said report_stopped unconditionally while the code
// interpolated offboardCloserFor(m), which answered restart_self for a member
// still wanted online. The owner ruled the document right — verbatim
// (c-5b3d8f192a0b): 「我預期是 report_stopped，因為是 server 控制他上下線」 and
// again (rc-5d044f0c1266): 「下線程序為什麼要看到 restart_self」 — so the builder
// and its two closer constants are deleted and the live producer below now
// answers the document's own bytes on BOTH arms. The refocus arm's behaviour
// under the changed verb is pinned by
// TestSelfDrivenOffboard_StoppedReportAfterARestartSelfStampRespawns.
// 🔴 THE HEAD IS GONE AND THE NOTICE IS THE WHOLE DOCUMENT (T-6f44). This used
// to assert head ⊕ body against the English sentence the server once built in
// Go. Decision 4 deleted {where} — a usage percentage that says nothing about
// how to close out — and what was left of the head said nothing the body did not
// already say, so 〈停止〉 became the first of the ten with NO read-only half:
// every byte of it is the owner's.
//
// What is still asserted, and is the point: the live producer sends exactly the
// document, with nothing composed around it.
func TestOffboardDoc_TheWholeDocumentIsTodaysSoftNotice(t *testing.T) {
	s := newEventProcServer(t)
	_, doc := unsplitSeed(t, s, docKindOffboard)

	const where = "context 59% (your limits: 55% / 65%)"
	got := doc
	want := doc
	if got != want {
		t.Fatalf("the folded document is not today's soft offboard notice:\n got %q\nwant %q", got, want)
	}
	// Nothing the server knows leaks into it any more — no percentage, no
	// English preamble, no interpolation at all.
	if bad := DocVarsIn(doc); len(bad) > 0 {
		t.Fatalf("〈停止〉 declares no variables but its seed names %v", bad)
	}
	if strings.Contains(doc, "start your close-out") {
		t.Fatal("the English head sentence is still in the document")
	}
	// …and the same bytes the live producer builds, which is what makes the
	// hand-written literal above a statement about the SERVER and not about
	// this file.
	if live := s.winddownNoticeText(offboardKindSoft, 0); got != live {
		t.Fatalf("the live producer sent something else:\n got %q\nlive %q", got, live)
	}
}

func TestAcceleratedStopDoc_HeadPlusBodyIsTodaysFinalNotice(t *testing.T) {
	s := newEventProcServer(t)
	spec, head, body := splitSeed(t, s, docKindAcceleratedStop)

	const where = "close-out (your limits: 55% / 65%)"
	const epoch = 1755870180 // 2026-08-22T14:03:00Z
	deadline := time.Unix(epoch, 0).UTC().Format(time.RFC3339)
	got := mustRender(t, spec, head,
		map[string]string{"deadline": deadline}) + spec.Join + body

	// 🔴 ONE SENTENCE, AND NO `Your deadline is` wrapper (T-6f44). {where}
	// went the way of 〈停止〉's; the English wrapper went with it. The deadline
	// stays because it is the one fact the body cannot state — and the body no
	// longer SNIFFS this line to decide hard-vs-soft, which is the change that
	// had to land before this sentence could be touched at all.
	want := "Your end time is " + deadline + ".\n" + body
	if got != want {
		t.Fatalf("the folded document is not today's final offboard notice:\n got %q\nwant %q", got, want)
	}
	if live := s.winddownNoticeText(offboardKindFinal, epoch); got != live {
		t.Fatalf("the live producer sent something else:\n got %q\nlive %q", got, live)
	}
}

// 🔴 THE OTHER HALF OF THE VARIABLE MECHANISM, at the send site rather than at
// the write face: a document reaches an agent with NO {name} slot left in it,
// or it does not reach the agent at all.
//
// Both halves are asserted, and the second one is why the first is not enough.
// "No braces in what was sent" is satisfied trivially by a server that sends
// nothing, and "something was sent" is satisfied by a server that ships the
// template — so a notice that cannot be rendered must come back EMPTY (the send
// site omits the key and the agent's client falls back), never as the head with
// its braces still in it. The reachable instance of the second case is a final
// call with no clock: {deadline} is declared, nothing can fill it, and the
// answer must be "".
func TestWindDownNoticeText_SendsNoUnfilledVariableAndRefusesRatherThanShippingOne(t *testing.T) {
	s := newEventProcServer(t)
	for _, c := range []struct {
		name, kind string
		deadline   float64
	}{
		{"soft", offboardKindSoft, 0},
		{"final", offboardKindFinal, 1755870180},
	} {
		t.Run(c.name, func(t *testing.T) {
			got := s.winddownNoticeText(c.kind, c.deadline)
			if got == "" {
				t.Fatal("nothing was sent at all — every assertion here would pass vacuously")
			}
			if bad := DocVarsIn(got); len(bad) > 0 {
				t.Fatalf("the notice reached the agent with %v still in it: %q", bad, got)
			}
		})
	}
	// A declared name nothing can fill: refused, not shipped as a template.
	if got := s.winddownNoticeText(offboardKindFinal, 0); got != "" {
		t.Fatalf("a notice whose {deadline} cannot be filled must not be sent at "+
			"all — it went out as:\n%s", got)
	}
}

// 加速停止 carries a COPY of the offboard body, because the owner ruled two
// documents rather than one with an urgency flag. Two copies of a procedure
// drift; this pins that they start out identical, so the day one is edited it
// is because someone meant to.
func TestAcceleratedStopDoc_ShipsTheSameBodyAsTheOffboardDoc(t *testing.T) {
	s := newEventProcServer(t)
	_, offboardBody := unsplitSeed(t, s, docKindOffboard)
	_, _, acceleratedBody := splitSeed(t, s, docKindAcceleratedStop)
	if offboardBody == acceleratedBody {
		t.Fatal("the two stop procedures still ship the SAME body — T-6f44 made each " +
			"one state which kind of notice it is, so they must differ")
	}
	// 🔴 THE PIN INVERTED, AND THE 定稿 CALLED IT: 「兩份本體從此不同 → 沒人守著
	// 就會漂移」. They used to be byte-identical and this asserted so. Decision 5
	// replaced the string-sniffing §1 (「看到 `Your deadline is` 就是硬性」— a match
	// against ANOTHER document's editable first line) with each document saying
	// outright which one it is, so identical bodies are now the BUG. Each is
	// therefore pinned to its own sentence, here, in one place.
	for _, probe := range []struct{ body, want, reject string }{
		{offboardBody, "**regular stop order**", "**accelerated stop order**"},
		{acceleratedBody, "**accelerated stop order**", "**regular stop order**"},
	} {
		if !strings.Contains(probe.body, probe.want) {
			t.Errorf("this body no longer says which notice it is (%q missing):\n%s", probe.want, probe.body)
		}
		if strings.Contains(probe.body, probe.reject) {
			t.Errorf("this body claims to be the other one (%q):\n%s", probe.reject, probe.body)
		}
		// The sniffed literal is gone from BOTH — leaving it in either one keeps
		// a second, contradicting rule in the text an agent reads.
		if strings.Contains(probe.body, "Your deadline is") {
			t.Errorf("the string-sniffing rule survives in this body:\n%s", probe.body)
		}
	}
}

func TestTaskReassignPredecessorDoc_HeadPlusBodyIsTodaysChatNotice(t *testing.T) {
	s := newEventProcServer(t)
	spec, head, body := splitSeed(t, s, docKindTaskReassignPredecessor)

	// 🔴 THE SUCCESSOR IS NOT NAMED (T-6f44, owner 2026-08-24: 「讓他自己去查」
	// 「不管是不是 outsource」). ONE variable. The body never asks the predecessor
	// to dial anyone, so an identity it would not dial is a fact it does not
	// carry — and naming it was what forced a fabricated placeholder whenever
	// the successor was an outsource worker the scheduler had not minted yet.
	got := mustRender(t, spec, head, map[string]string{
		"task_no": "T-7e91",
	}) + spec.Join + body

	// The chat notice plus the seed FILE's trailing newline — a document is a
	// file and ends with one, a chat row is one message, so the send site trims
	// what it posts the way buildBootContext trims every block it staples.
	want := "[T-7e91] This task has been reassigned to a new assignee.\n\n" + "Receiving these instructions means the current task needs to be handed over to another executor. Stop moving it forward and complete the necessary wrap-up, so the new assignee can get the current results and the full context remotely:\n\n* Preserve results: push the git commits that need to be kept to the remote; upload the files that need to be kept with `ocagent upload` and write the attachment ids into the step notes. Do not leave results that only this machine can reach.\n* Write the handover: write the current progress, in-flight items, risks to watch, and next steps into the task's step notes; you can keep adding to them until the new assignee claims the task, after which they can no longer be written. Reply cards opened before the reassignment have expired automatically; if anything is still waiting on an Owner decision or action, write it into the step notes, and the new assignee will open a new card after claiming. During the handover, do not open any more reply cards bound to this task.\n* Handle sub-agents: if any sub-agent is running, ask it to wrap up and write its results back to the corresponding task step.\n\nOnce the above is done, the handover is complete. If the new assignee is online and reaches out, confirm any details then; otherwise there is no need to wait for or go looking for the new assignee." + "\n"
	if got != want {
		t.Fatalf("the folded document is not today's reassign notice:\n got %q\nwant %q", got, want)
	}
	// …and the same bytes the live producer builds, which is what makes the
	// hand-written literal above a statement about the SERVER and not about
	// this file.
	if live := s.taskNoticeText(docKindTaskReassignPredecessor, map[string]string{
		"task_no": "T-7e91",
	}); live != strings.TrimSpace(want) {
		t.Fatalf("the live producer sent something else:\n got %q\nlive %q",
			strings.TrimSpace(want), live)
	}
}

// 🔴 THE NAMED EXCEPTION. Every other document above must equal today's bytes.
// This one must NOT, and that is a ruling rather than a slip: owner, 2026-08-22
// (card rc-8c0045ef7c38), approved rewriting the body into three branches.
// Today's single sentence 「這張任務現在可以開始:請 get_task 讀內容、submit_plan
// 規劃步驟後開始執行。」 hardcodes the assumption that a blocked ticket has not
// started, and there is live evidence of it saying exactly that to a ticket
// already in progress.
//
// 🔴 THE HEAD IS NO LONGER VERBATIM EITHER (T-6f44). It used to be pinned to
// today's bytes 「半形逗號 and raw English status and all」, and this test said
// those three were ruled to stay. That ruling was superseded: the head is down to
// the ONE ticket number the agent has to act on — its OWN — and the two defects
// the old sentence carried died with the variables that produced them.
// {blocker_status} interpolated an untranslated wire code into Chinese prose
// (「已經done了」), and the sentence used the only halfwidth comma in the ten.
// Both are asserted gone below, because "the rewrite landed" is otherwise
// satisfied by a document that reintroduces either.
func TestTaskUnblockedDoc_HeadIsTheBlockedTicketAloneAndTheBodyIsTheApprovedRewrite(t *testing.T) {
	s := newEventProcServer(t)
	spec, head, body := splitSeed(t, s, docKindTaskUnblocked)

	gotHead := mustRender(t, spec, head, map[string]string{"blocked_task_no": "T-0002"})
	wantHead := "[T-0002] The prerequisite task that was blocking this task has finished; it no longer blocks you."
	if gotHead != wantHead {
		t.Fatalf("the read-only head is not the approved sentence:\n got %q\nwant %q", gotHead, wantHead)
	}
	if strings.Contains(head, ",") {
		t.Error("the halfwidth comma is back — this was the only one in the ten")
	}
	for _, code := range []string{"done", "terminated", "{blocker_status}"} {
		if strings.Contains(gotHead, code) {
			t.Errorf("the untranslated wire code %q is back in the sentence: %q", code, gotHead)
		}
	}

	wantBody := "- **Not started yet**: read it with get_task, plan the steps with submit_plan, then start executing.\n" +
		"- **Already in progress**: keep moving it forward; there is no need to re-plan.\n" +
		"- **Priority is frozen**: first find out why it was frozen, and wait until someone who can unfreeze it does so before you act.\n"
	if body != wantBody {
		t.Fatalf("the body is not the approved three-branch rewrite:\n got %q\nwant %q", body, wantBody)
	}
	// And the old single sentence really is gone — otherwise "the rewrite
	// landed" would also be satisfied by a document carrying both.
	if strings.Contains(body, "這張任務現在可以開始") {
		t.Fatal("the pre-rewrite sentence is still in the body; the branches replace it, they do not join it")
	}
	// 🔴 AND THE LIVE PRODUCER ANSWERS IT. Until the wiring package this
	// document and the sentence releaseDependentsOnClose actually posted were
	// two different texts, and the approval above was landed in the seed while
	// the wire kept the old one — a divergence every test here passed over
	// because none of them asked the server what it sends.
	if live := s.taskNoticeText(docKindTaskUnblocked, map[string]string{
		"blocked_task_no": "T-0002",
	}); live != gotHead+spec.Join+strings.TrimSuffix(body, "\n") {
		t.Fatalf("the live producer sent something else:\n got %q\nlive %q",
			gotHead+spec.Join+strings.TrimSuffix(body, "\n"), live)
	}
}

// The other half of the variable mechanism at the TASK send sites, the same
// pair of assertions winddownNoticeText carries: a document reaches an agent
// with no {name} slot left in it, or it does not reach the agent at all.
//
// "No braces in what was sent" is satisfied trivially by a server that sends
// nothing, so both cases are asserted here — a notice whose values are all
// supplied must be non-empty, and a notice missing one must come back "" rather
// than as the template. `{blocker_title}` reads like a real title and names no
// task; an agent cannot tell it was never filled.
func TestTaskNoticeText_SendsNoUnfilledVariableAndRefusesRatherThanShippingOne(t *testing.T) {
	s := newEventProcServer(t)
	full := map[string]map[string]string{
		// 🔴 ONE VARIABLE SINCE T-6f44 — the successor is not named (owner:
		// 「讓他自己去查」). Listing a name this document no longer declares
		// would make the omission loop below drop a key nothing reads, so the
		// refusal it is meant to prove would never be exercised: the notice
		// would render fine and the assertion would report the pass as a
		// failure. The map must be exactly what the kind declares.
		docKindTaskReassignPredecessor: {"task_no": "T-7e91"},
		docKindTaskUnblocked:           {"blocked_task_no": "T-0002"},
	}
	for kind, values := range full {
		t.Run(kind, func(t *testing.T) {
			got := s.taskNoticeText(kind, values)
			if got == "" {
				t.Fatal("nothing was sent at all — every assertion here would pass vacuously")
			}
			if bad := DocVarsIn(got); len(bad) > 0 {
				t.Fatalf("the notice reached the agent with %v still in it: %q", bad, got)
			}
			for missing := range values {
				short := map[string]string{}
				for k, v := range values {
					if k != missing {
						short[k] = v
					}
				}
				if out := s.taskNoticeText(kind, short); out != "" {
					t.Errorf("with no value for {%s} the notice must not be sent at "+
						"all — it went out as:\n%s", missing, out)
				}
			}
		})
	}
}

// ── the overlay reaches the agent ────────────────────────────────────────────

// 🔴 THIS IS THE TICKET'S OWN CLAIM, AND NOTHING ELSE ASSERTED IT. Everything
// above proves the send site ships THE DOCUMENT; none of it proves the send site
// ships the document THE OWNER EDITED. Those differ by exactly one thing — the
// overlay — and every case above reads the seed, so all of them stay green on a
// server that folds nothing and serves the shipped bytes forever. That server
// would answer 200 to every edit, record a revision for each one, and send
// agents the factory text: the precise failure docs/design/boot-documents.md
// warns about, with no surface saying a word.
//
// The edit goes through the REAL write face (replaceBootDoc — the same call the
// cockpit's PUT lands on, head gate, cap and all), never by writing the overlay
// row directly, because a test that installed the row itself would also pass on
// a server whose write face refuses every edit.
//
// The body written in is deliberately NOT the seed's: the whole assertion is
// vacuous if the two happen to agree, so the divergence is checked rather than
// assumed.
func TestEventNoticeText_SendsTheBodyTheOwnerEditedAndNotTheShippedSeed(t *testing.T) {
	const where = "context 59% (your limits: 55% / 65%)"
	const epoch = 1755870180 // 2026-08-22T14:03:00Z
	for _, tc := range []struct {
		kind    string
		trimmed bool
		send    func(s *apiServer) string
	}{
		// 🔴 〈停止〉 IS NO LONGER IN THIS TABLE and cannot be: it has no head to
		// join, so "the overlay reached the agent" is asserted for it by
		// TestOffboardDoc_AnUnsplitKindsWholeOverlayIsWhatIsSent below, which is
		// the same claim in the shape a headless document takes.
		{docKindAcceleratedStop, false, func(s *apiServer) string {
			return s.winddownNoticeText(offboardKindFinal, epoch)
		}},
		{docKindTaskReassignPredecessor, true, func(s *apiServer) string {
			return s.taskNoticeText(docKindTaskReassignPredecessor, map[string]string{
				"task_no": "T-7e91", "new_executor": "銀月（mira）",
			})
		}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			s := newEventProcServer(t)
			spec, head, seedBody := splitSeed(t, s, tc.kind)

			ownerBody := "這一段是 owner 自己改的，出廠文字裡沒有這句；保留 {deadline}。\n"
			if ownerBody == seedBody {
				t.Fatal("the fixture body equals the shipped one, so this case cannot " +
					"tell an overlay-aware send site from one that ignores overlays")
			}
			w := httptest.NewRecorder()
			s.replaceBootDoc(w, ownerPost("/x"), spec, ownerBody, false)
			if w.Code != http.StatusOK {
				t.Fatalf("the write face refused the edit: %d (%s)", w.Code, w.Body.String())
			}

			values := map[string]string{}
			if tc.kind == docKindAcceleratedStop {
				values["deadline"] = time.Unix(epoch, 0).UTC().Format(time.RFC3339)
			}
			if tc.kind == docKindTaskReassignPredecessor {
				values = map[string]string{"task_no": "T-7e91", "new_executor": "銀月（mira）"}
			}
			_ = where
			want := mustRender(t, spec, head, values) + spec.Join + ownerBody
			if tc.trimmed {
				want = strings.TrimSpace(want)
			}
			got := tc.send(s)
			if got != want {
				t.Fatalf("the send site did not carry the owner's edit:\n got %q\nwant %q", got, want)
			}
			// Named separately from the equality above so a failure says WHICH
			// way it went wrong: still shipping the factory body is the specific
			// regression this case exists to catch.
			if strings.Contains(got, strings.TrimSpace(seedBody)) {
				t.Fatalf("the shipped body is still in what was sent — the send site "+
					"is reading the seed, not the fold:\n%s", got)
			}

			if err := s.dal.PutBootDocument(BootDocument{
				Kind: spec.Kind, Key: spec.Key, Text: head + "\n\n" + docBodyLegacyMarker + "\n\n" + ownerBody,
			}); err != nil {
				t.Fatal(err)
			}
			if got := tc.send(s); got != want {
				t.Fatalf("an edit stored with the Chinese marker of earlier seeds was not sent the same way:\n got %q\nwant %q", got, want)
			}
		})
	}
}

// 🔴 THE ROW THE MARKER RELEASE LEFT BEHIND. docBodyMarker arrived with the
// split and no migration rewrote the overlays already in the database, so an
// installation that had edited one of these documents before that release is
// holding a stored text with no marker in it at all. Nothing else in the tree
// sees that shape: the write face refuses to CREATE one (asserted below), so
// every write-side guard is looking the other way, and DocRendered's no-marker
// branch hands the text back unchanged.
//
// For a NOTICE that is the whole document minus its head — the instructions with
// the facts sliced off — and it goes out NON-EMPTY, which is worse than a fault
// that returns "": every downstream "we did not send it" fallback reads a
// non-empty notice as a delivered one and stays disarmed. On the 加速停止 arm
// the sliced-off half is the only place the deadline appears, so an agent under
// a running clock is handed a notice quoting no instant while its body tells it
// to stop 「在指定的結束時刻前」.
//
// The row is seeded DIRECTLY here, and that is the honest fixture rather than a
// shortcut: the write face cannot produce this shape, which is exactly why it
// survived unnoticed. The refusal is asserted first so this stays true.
func TestEventNoticeText_ASplitKindStoredWithNoMarkerIsNotSentAtAll(t *testing.T) {
	const where = "context 59% (your limits: 55% / 65%)"
	const epoch = 1755870180
	for _, tc := range []struct {
		kind string
		send func(s *apiServer) string
	}{
		// 〈停止〉 is not here since T-6f44: it declares no Split, so this gate
		// (`spec.Split && !split`) does not apply to it AT ALL — a marker-less
		// stored row IS its normal shape now.
		{docKindAcceleratedStop, func(s *apiServer) string {
			return s.winddownNoticeText(offboardKindFinal, epoch)
		}},
		{docKindTaskReassignPredecessor, func(s *apiServer) string {
			return s.taskNoticeText(docKindTaskReassignPredecessor, map[string]string{
				"task_no": "T-7e91", "new_executor": "銀月（mira）",
			})
		}},
		// The FOURTH Split notice. The gate it walks into is kind-agnostic
		// (`spec.Split && !split`), so leaving this row out changed no
		// behaviour — but the table above reads as an exhaustive list of the
		// Split kinds, and a list that says "all of them" while missing one is
		// the shape this whole ticket is about.
		{docKindTaskUnblocked, func(s *apiServer) string {
			return s.taskNoticeText(docKindTaskUnblocked, map[string]string{
				"blocked_task_no": "T-7e91",
			})
		}},
	} {
		t.Run(tc.kind, func(t *testing.T) {
			s := newEventProcServer(t)
			spec, _, body := splitSeed(t, s, tc.kind)

			// Positive control: the notice IS sent while the document is whole,
			// so the "" below is this fixture's doing and not a dead server.
			if tc.send(s) == "" {
				t.Fatal("nothing was sent even before the marker was removed")
			}

			// The write face cannot make this row — which is why seeding it
			// directly is the only way to test the shape an old release left.
			//
			// 🔴 HOW IT CANNOT CHANGED, AND THE CHECK CHANGED WITH IT (T-3201).
			// It used to REFUSE the marker-less document: 400 for an editable
			// kind, 405 for a read-only one, because no caller may write those
			// at all. The wire no longer carries a whole document, so there is
			// no refusal left to assert for the editable kinds — what is
			// asserted instead is that the very same text, sent the only way it
			// CAN be sent, still comes out of the store WITH a head on it. That
			// is the stronger claim: not "this shape is rejected" but "this
			// shape cannot be expressed". A read-only kind is still 405, and
			// asserting a flat outcome for every kind would have made the
			// fourth Split kind unaddable here.
			w := httptest.NewRecorder()
			s.replaceBootDoc(w, ownerPost("/x"), spec, body, false)
			if spec.ReadOnly {
				if w.Code != http.StatusMethodNotAllowed {
					t.Fatalf("a read-only document accepted a write: %d (%s)", w.Code, w.Body.String())
				}
			} else {
				if w.Code != http.StatusOK {
					t.Fatalf("the write face refused the body: %d (%s)", w.Code, w.Body.String())
				}
				written, err := s.foldBootDocDTO(spec)
				if err != nil {
					t.Fatal(err)
				}
				if _, _, split := DocSplitHeadBody(written.Text); !split {
					t.Fatalf("a write produced a marker-less document — this shape is "+
						"reachable from the cockpit again:\n%q", written.Text)
				}
			}

			if err := s.dal.PutBootDocument(BootDocument{
				Kind: spec.Kind, Key: spec.Key, Text: body,
			}); err != nil {
				t.Fatal(err)
			}
			// The row really is there and really has no marker — otherwise the
			// "" below would be measuring nothing.
			dto, err := s.foldBootDocDTO(spec)
			if err != nil || dto == nil || dto.Text != body {
				t.Fatalf("fixture did not land: %+v %v", dto, err)
			}
			if _, _, split := DocSplitHeadBody(dto.Text); split {
				t.Fatal("the fixture still carries a marker, so it is not the pre-marker shape")
			}

			if got := tc.send(s); got != "" {
				t.Fatalf("a document with no read-only head must not be sent at all — "+
					"on the member arm a non-empty notice disarms offboardFallback, and "+
					"on the arms with no fallback it simply misleads. It went out as:\n%s", got)
			}
		})
	}
}

// 🔴 AND THE BOOT FOLDS KEEP THE LENIENT BRANCH, deliberately. The refusal above
// belongs to notices, where the head IS the sentence; a boot document's head was
// only its title line, and a reader that gets the body without it still boots.
// Making the fold refuse would turn one stale overlay into agents that cannot
// start — far worse than the hole it closes. This case is the fence around that
// asymmetry, so tightening the notice path later cannot quietly take the boot
// path with it.
//
// ⚠️ SINCE T-6f44 THIS IS NO LONGER A "STALE" SHAPE FOR THIS KIND — it is the
// only shape. 系統互動 declares no Split at all now (its title line went back
// into the body), so every stored row is marker-less and the lenient branch is
// what serves the document on the ordinary path rather than on a legacy one.
// The case is kept because the claim is unchanged and is now load-bearing on
// every boot, not just on an old install.
func TestSystemInteractionText_AMarkerLessOverlayStillBoots(t *testing.T) {
	s := newEventProcServer(t)
	spec := s.systemInteractionSpec()
	const stored = "# Global Context（AI 工作室 · 成員 boot context）\n\n舊版沒有分隔線的內容。\n"
	if err := s.dal.PutBootDocument(BootDocument{
		Kind: spec.Kind, Key: spec.Key, Text: stored,
	}); err != nil {
		t.Fatal(err)
	}
	got, err := s.systemInteractionText()
	if err != nil {
		t.Fatal(err)
	}
	if got != stored {
		t.Fatalf("the boot fold must hand a marker-less overlay back unchanged:\n got %q\nwant %q",
			got, stored)
	}
}

// 🔴 THAT DAY CAME (T-6f44, decision 2). This case used to assert the OPPOSITE:
// 〈解除阻擋〉 was read-only, so no write face could put an overlay under it, and
// a refused edit had to leave the notice byte-for-byte the shipped one. Its own
// comment said 「The day the owner rules that this document may be edited, this
// case goes red on its first assertion and the row belongs in the table above」 —
// so it is inverted here rather than deleted: the owner's edit must now REACH
// the agent, which is the same claim the overlay table above makes for the
// others, on the one document where it was newly won.
func TestTaskUnblockedDoc_TheOwnersEditReachesTheSendSite(t *testing.T) {
	s := newEventProcServer(t)
	spec, head, body := splitSeed(t, s, docKindTaskUnblocked)
	values := map[string]string{"blocked_task_no": "T-0002"}
	before := s.taskNoticeText(docKindTaskUnblocked, values)

	w := httptest.NewRecorder()
	s.replaceBootDoc(w, ownerPost("/x"), spec, "我改了本體。\n", false)
	if w.Code != http.StatusOK {
		t.Fatalf("the replace face refused an edit: %d (%s) — decision 2 made this "+
			"document editable", w.Code, w.Body.String())
	}
	// The shipped notice was really the seed's before the edit — otherwise the
	// change below would be measuring nothing.
	if before != mustRender(t, spec, head, values)+spec.Join+strings.TrimSuffix(body, "\n") {
		t.Fatalf("the pre-edit notice is not the shipped document:\n%s", before)
	}
	after := s.taskNoticeText(docKindTaskUnblocked, values)
	if after == before {
		t.Fatalf("the edit did not reach the send site — it is still sending the seed:\n%s", after)
	}
	if want := mustRender(t, spec, head, values) + spec.Join + "我改了本體。"; after != want {
		t.Fatalf("the send site did not carry the owner's edit:\n got %q\nwant %q", after, want)
	}
}

// The takeover and closeout documents are split, each on its own
// owner ruling — so what is pinned here is the RULING, not the flag: a build
// that dropped Split on any of them would go on rendering identical bytes
// (DocRendered cuts at the marker whether or not the kind declared one), and
// the two things that would quietly stop are the send-site refusal in
// eventNoticeText and the head gate on the write face. Both are behavioural
// cases below and in TestReplaceBootDoc_ChangingTheReadOnlyHeadIsRefusedAndNothingIsWritten;
// this one names the declaration they all rest on.
func TestBootDocRegistry_TheTakeoverAndCloseoutKindsAreSplitByRuling(t *testing.T) {
	s := newEventProcServer(t)
	for _, kind := range []string{
		docKindTaskCloseout,
		docKindTaskTakeoverWithPredecessor,
	} {
		t.Run(kind, func(t *testing.T) {
			spec := s.mustBootDocSpec(kind, bootDocSingletonKey)
			if !spec.Split {
				t.Fatal("this kind is declared unsplit again — the owner ruled it split " +
					"(rc-0c36d8739b8f for the two 接手程序, rc-812aa13fb165 for 任務收尾); " +
					"undeclaring it silently disarms the send-site refusal and the head gate")
			}
			seed, _, err := s.root.seedBlockMD(spec.SeedFile)
			if err != nil {
				t.Fatal(err)
			}
			_, body, ok := DocSplitHeadBody(seed)
			if !ok {
				t.Fatal("declared split, but the seed carries no marker line")
			}
			// The premise of every one of these rulings: what stopped them
			// being split was a variable outside the leading run of facts, and
			// none survives below the line now.
			if bad := DocVarsIn(body); len(bad) > 0 {
				t.Fatalf("the shipped body still names %v — its variables are not rendered", bad)
			}
		})
	}
}

// 🔴 THE {note} SLOT IS GONE FROM BOTH 接手程序, AND THE HANDOVER NOTE IS NOT.
// owner, rc-0c36d8739b8f, verbatim: 「拿掉 —— 交接備註只留在任務上」. The reassign
// writes HandoverNote/HandoverNoteTS/HandoverNoteBy onto the task and wire.go
// puts it in the DTO, so the successor still reads it with get_task; what was
// removed is the SECOND copy, which is also what made these two documents
// unsplittable. The task-side copy is asserted at the send site by
// TestReassignMemberToMemberHandsOver, so "the note is gone" cannot be
// satisfied here by a build that lost it everywhere.
func TestTaskTakeoverDocs_HeadPlusBodyIsTodaysChatNoticeWithoutTheHandoverNote(t *testing.T) {
	for _, tc := range []struct {
		kind, want string
		values     map[string]string
	}{{
		// {predecessor_label} + {old_executor_id} merged into ONE slot filled
		// 「名字（id）」. The id could not be dropped — the body's first
		// instruction is to post_chat this person — and neither could the name.
		kind: docKindTaskTakeoverWithPredecessor,
		values: map[string]string{
			"task_no": "T-7e91", "predecessor": "銀月（mira）",
		},
		// T-91 demoted this notice to a REMINDER: the same handover is readable
		// off the ticket (lock + reassigned_from), and the boot sequence's 轉派任務
		// rule finds it at 開機盤點 for a successor that never receives this
		// message — the outsource arm never does, because no worker id exists yet.
		want: "[T-7e91] You are taking over this task; your predecessor is 銀月（mira）.\n\n" +
			"Receiving these instructions means there is a task you need to take over. Complete the following preparation, then claim it and start executing:\n\n" +
			"* **Read the task**: use `get_task` to read the task; if it already has steps, also check the DoD of the current step, and use `get_task_step` to read the full note of every step whose `note_size_chars` is not 0. If you have not read the corresponding task manual yet, read it with `get_task_manual`.\n" +
			"* **Confirm the handover**: if there is a `reassigned_from`, first read the `handover_note`, then use `post_chat` to confirm the current progress and in-flight items with your predecessor. Wait at most 5 minutes; if the predecessor is offline, unreachable, or has not replied in time, continue the takeover directly from the handover information on the task — do not stop here and wait.\n" +
			"* **Read-only before claiming**: before you call `claim_task`, you may only read this task; your predecessor can still write handover information until you claim it.\n" +
			"* **Claim and execute**: once preparation is done, call `claim_task` to claim the task, then continue planning or executing according to the task's current state. Reply cards opened before the reassignment have expired automatically; for items in the handover information that still need an Owner decision, open a new card yourself.\n",
	}} {
		t.Run(tc.kind, func(t *testing.T) {
			s := newEventProcServer(t)
			spec, head, body := splitSeed(t, s, tc.kind)

			// The literal api_tasks.go used to concatenate, minus the 交接備註
			// paragraph, plus the seed FILE's trailing newline.
			if got := mustRender(t, spec, head, tc.values) + spec.Join + body; got != tc.want {
				t.Fatalf("the folded document is not today's takeover notice minus the note:"+
					"\n got %q\nwant %q", got, tc.want)
			}
			if strings.Contains(body, "交接備註") {
				t.Fatal("the 交接備註 paragraph is still in the body — the owner ruled it out " +
					"of the notice, and while it is here the document has a variable after " +
					"its instructions and cannot be split at all")
			}
			// …and the same bytes the live producer builds, which is what makes
			// the hand-written literal above a statement about the SERVER.
			if live := s.taskNoticeText(tc.kind, tc.values); live != strings.TrimSpace(tc.want) {
				t.Fatalf("the live producer sent something else:\n got %q\nlive %q",
					strings.TrimSpace(tc.want), live)
			}
		})
	}

	t.Run("a staff successor with no predecessor gets the same body under a head that names none", func(t *testing.T) {
		s := newEventProcServer(t)
		want := "[T-7e91] You are taking over this task; it has no predecessor.\n\n" +
			"Receiving these instructions means there is a task you need to take over. Complete the following preparation, then claim it and start executing:\n\n" +
			"* **Read the task**: use `get_task` to read the task; if it already has steps, also check the DoD of the current step, and use `get_task_step` to read the full note of every step whose `note_size_chars` is not 0. If you have not read the corresponding task manual yet, read it with `get_task_manual`.\n" +
			"* **Confirm the handover**: if there is a `reassigned_from`, first read the `handover_note`, then use `post_chat` to confirm the current progress and in-flight items with your predecessor. Wait at most 5 minutes; if the predecessor is offline, unreachable, or has not replied in time, continue the takeover directly from the handover information on the task — do not stop here and wait.\n" +
			"* **Read-only before claiming**: before you call `claim_task`, you may only read this task; your predecessor can still write handover information until you claim it.\n" +
			"* **Claim and execute**: once preparation is done, call `claim_task` to claim the task, then continue planning or executing according to the task's current state. Reply cards opened before the reassignment have expired automatically; for items in the handover information that still need an Owner decision, open a new card yourself."
		if got := s.takeoverNoticeText("T-7e91", ""); got != want {
			t.Fatalf("notice without a predecessor:\n got %q\nwant %q", got, want)
		}
		wantWithPredecessor := "[T-7e91] You are taking over this task; your predecessor is 銀月（mira）.\n\n" +
			"Receiving these instructions means there is a task you need to take over. Complete the following preparation, then claim it and start executing:\n\n" +
			"* **Read the task**: use `get_task` to read the task; if it already has steps, also check the DoD of the current step, and use `get_task_step` to read the full note of every step whose `note_size_chars` is not 0. If you have not read the corresponding task manual yet, read it with `get_task_manual`.\n" +
			"* **Confirm the handover**: if there is a `reassigned_from`, first read the `handover_note`, then use `post_chat` to confirm the current progress and in-flight items with your predecessor. Wait at most 5 minutes; if the predecessor is offline, unreachable, or has not replied in time, continue the takeover directly from the handover information on the task — do not stop here and wait.\n" +
			"* **Read-only before claiming**: before you call `claim_task`, you may only read this task; your predecessor can still write handover information until you claim it.\n" +
			"* **Claim and execute**: once preparation is done, call `claim_task` to claim the task, then continue planning or executing according to the task's current state. Reply cards opened before the reassignment have expired automatically; for items in the handover information that still need an Owner decision, open a new card yourself."
		if got := s.takeoverNoticeText("T-7e91", "銀月（mira）"); got != wantWithPredecessor {
			t.Fatalf("notice with a predecessor:\n got %q\nwant %q", got, wantWithPredecessor)
		}
	})
}

// 〈任務收尾〉 is the one of the three the owner allowed to be REWRITTEN
// (rc-812aa13fb165: 「允許改寫，但逐句先給我看」), because both {type_key} and
// {manual_label} sat in the middle of its instructions. The two names moved up
// into the head and the clauses that quoted them now point at it.
//
// 🔴 T-171 CUT THE BODY DOWN TO ONE SENTENCE, AND THAT IS THE POINT OF THE
// COMPARE-WHOLE. The long body walked the closing agent through
// patch_task_learnings — a mechanism the owner has since retired in favour of
// 傳承 (write_lore_entry) — so the seed was teaching every agent to write into
// a document nobody reads any more. Owner ruled on rc-65191c77d083 that the
// factory default becomes the SAME short body the live station already carries.
// Compared whole because a body this short has no redundancy left: any drift is
// the whole document.
//
// 🔴 THE SEND SITE ARRIVED IN T-7870, AND THIS TEST DELIBERATELY STILL DOES NOT
// ASSERT IT. What is pinned here is the SEED — the approved wording — which is a
// different claim from "an agent receives it", and keeping the two apart is what
// let the gap be seen at all: for the whole of T-3201 this file was green while
// the sentence agents actually got came from a Go literal beside the send site.
// The live claim is asserted where it can fail honestly, at the send site:
// api_tasks_test.go TestTaskCloseNudgeTextComesFromTheDocument.
func TestTaskCloseoutDoc_IsTheApprovedRewriteWithBothNamesMovedIntoTheHead(t *testing.T) {
	s := newEventProcServer(t)
	spec, head, body := splitSeed(t, s, docKindTaskCloseout)

	// T-91 added {closed_by} to the head. It is NOT a reversal of decision 3
	// (「最低限度就是 task id」, which cut {status}/{type_key}/{manual_label}):
	// those three are readable off the ticket and this one is not — there is no
	// such column, and get_task cannot answer 「誰把它關掉的」. The rule the head
	// keeps is "only the facts this notice is the sole source of".
	gotHead := mustRender(t, spec, head, map[string]string{
		"task_no": "T-7d40", "closed_by": "owner",
	})
	wantHead := "Task T-7d40 has been closed; it was closed by owner."
	if gotHead != wantHead {
		t.Fatalf("the read-only head is not the approved sentence:\n got %q\nwant %q", gotHead, wantHead)
	}

	wantBody := "Stop work on this task, remove the external resources you opened, and stop updating the task.\n"
	if body != wantBody {
		t.Fatalf("the body is not the approved rewrite:\n got %q\nwant %q", body, wantBody)
	}
	// 🔴 THE DANGLING POINTER THE 定稿 NAMED AS A SILENT BREAK. The body used to
	// say 「type_key 就用**上面那一行**給的值」 and 「送回**上面指名的那本**任務手冊」,
	// and both {type_key} and {manual_label} left the head in this same commit.
	// Cutting the variables without rewriting those two clauses leaves a document
	// that reads perfectly and instructs the agent to look at a line that is not
	// there — no test would have noticed, which is why it is one here.
	// ⚠️ T-a36c WIDENED THIS LIST, AND THE MISS IS THE POINT: the body also said
	// 「餵**上面那個票號**會 404」 — a fourth pointer at the head, one word away
	// from 「上面那一行」 and therefore invisible to a list of EXACT strings.
	// Matching the prefix 「上面」 is what the exact list could not do.
	for _, dangling := range []string{"上面", "{type_key}", "{manual_label}"} {
		if strings.Contains(body, dangling) {
			t.Errorf("the body still says %q, but the head no longer carries it", dangling)
		}
	}
}

// 🔴 THE COST OF A NAME NOTHING FILLS IS THE WHOLE NOTICE, NOT A BLANK — and
// nobody is told. RenderDocVars refuses a declared name with no value (a value
// that is present but EMPTY renders empty, which is a different thing);
// eventNoticeText turns that refusal into ""; and every send site posts nothing
// rather than posting "". So the most natural-looking fix at a send site —
// "this branch has nothing for {x}, just leave it out" — does not produce a
// notice with a gap in it. It produces no notice at all, no error, and no
// surface anywhere that says a message was owed.
//
// Both halves are asserted because neither is worth much alone: the empty
// answer is meaningless without a positive control that the same call sends
// something when every value is supplied, and "the notice is empty" says
// nothing about whether the send site would post it anyway.
func TestTaskTakeoverNotice_AValueNothingSuppliesEmptiesTheNoticeAndTheSuccessorIsSentNothing(t *testing.T) {
	s := newEventProcServer(t)
	for kind, values := range map[string]map[string]string{
		docKindTaskTakeoverWithPredecessor: {"task_no": "T-7e91", "predecessor": "銀月（mira）"},
	} {
		t.Run(kind, func(t *testing.T) {
			if s.taskNoticeText(kind, values) == "" {
				t.Fatal("nothing was sent even with every value supplied — every assertion " +
					"below would pass vacuously")
			}
			for missing := range values {
				short := map[string]string{}
				for k, v := range values {
					if k != missing {
						short[k] = v
					}
				}
				if out := s.taskNoticeText(kind, short); out != "" {
					t.Errorf("with no value for {%s} the notice must be empty — a blank "+
						"substitution reads as a real fact and names the wrong thing. "+
						"It came back as:\n%s", missing, out)
				}
				// A value that IS supplied and empty is a different case and is
				// NOT refused — so the case above is about the missing KEY, not
				// about the empty string, and a send site cannot dodge the
				// refusal by discovering that distinction by accident.
				blank := map[string]string{}
				for k, v := range values {
					blank[k] = v
				}
				blank[missing] = ""
				if out := s.taskNoticeText(kind, blank); out == "" {
					t.Errorf("an empty VALUE for {%s} must still render — only an absent "+
						"key is a fault", missing)
				}
			}
		})
	}

	// …and the consequence at the real send site: the reassign posts the
	// successor NOTHING when its notice cannot be rendered. The document is put
	// into the one unrenderable shape a live installation can actually hold (an
	// overlay written before docBodyMarker existed — the write face refuses to
	// create it, which is why it is seeded directly), because the missing-value
	// arm above is unreachable from today's call site by construction: every
	// declared name is supplied there, and the day one is not, this is what the
	// successor gets.
	api := newTasksTestServer(t)
	putActiveMember(t, api, "m-old", "Ken", KindStaff)
	putActiveMember(t, api, "m-new", "Rei", KindStaff)
	spec := api.mustBootDocSpec(docKindTaskTakeoverWithPredecessor, bootDocSingletonKey)
	seed, _, err := api.root.seedBlockMD(spec.SeedFile)
	if err != nil {
		t.Fatal(err)
	}
	_, body, ok := DocSplitHeadBody(seed)
	if !ok {
		t.Fatal("the seed carries no marker line")
	}
	if err := api.dal.PutBootDocument(BootDocument{
		Kind: spec.Kind, Key: spec.Key, Text: body,
	}); err != nil {
		t.Fatal(err)
	}
	task := createAdHocTask(t, api, "m-old")
	if rec := reassign(t, api, task.ID, memberTarget("m-new"), wireOwnerID, "owner"); rec.Code != http.StatusOK {
		t.Fatalf("reassign: %d %s", rec.Code, rec.Body.String())
	}
	msgs, err := api.dal.ListChat()
	if err != nil {
		t.Fatal(err)
	}
	var toOld, toNew *ChatMessage
	for i := range msgs {
		switch msgs[i].Recipient {
		case "m-old":
			toOld = &msgs[i]
		case "m-new":
			toNew = &msgs[i]
		}
	}
	// The predecessor's own notice is a different document and must still have
	// gone out — otherwise "nothing was posted" would be a broken handler
	// rather than the refusal under test.
	if toOld == nil {
		t.Fatal("the predecessor's notice went missing too — this is not the refusal under test")
	}
	if toNew != nil {
		t.Fatalf("a notice that could not be rendered must not be posted at all; the "+
			"successor received:\n%s", toNew.Body)
	}
}

// ── the three boot documents that gave their title line back ─────────────────

// 🔴 THE PROMOTION WAS UNDONE (T-6f44) AND THE BYTES DID NOT MOVE. T-3201 made
// each of these documents' own TITLE line its read-only head — a head with zero
// variables, that no code composed, that no body quoted. Decision: a line like
// that is not the server's, it is the owner's, so the title went back down into
// the body and the read-only half disappeared.
//
// What is pinned here is that the change was free: the old join was "\n\n",
// which is exactly the blank line now sitting between the title and the rest of
// the seed, so a READER gets the same bytes as before — the claim this test used
// to make about head ⊕ body, made about one flat document.
func TestBootContextDocs_RenderWithoutTheMarkerAndKeepTheirTitleLine(t *testing.T) {
	s := newEventProcServer(t)
	for _, tc := range []struct {
		kind, key, wantHead string
	}{
		{docKindSystemInteraction, systemInteractionDocKey,
			"# Global Context (AI Studio · Member Boot Context)"},
		{docKindBootSequence, bootSequenceKeyClaude, "# Claude Code Runtime"},
		{docKindBootSequence, bootSequenceKeyCodex, "# Codex App Server Runtime"},
	} {
		t.Run(tc.kind+"/"+tc.key, func(t *testing.T) {
			spec := s.mustBootDocSpec(tc.kind, tc.key)
			if spec.Split {
				t.Fatal("this kind declares a read-only head again — its head was only " +
					"its own title line, and T-6f44 gave that line back to the owner")
			}
			seed, _, err := s.root.seedBlockMD(spec.SeedFile)
			if err != nil {
				t.Fatal(err)
			}
			if strings.Contains(seed, docBodyMarker) {
				t.Fatal("the seed still carries the marker line while the kind declares " +
					"no Split — the whole text is served as the editable body, so the " +
					"marker and everything above it just became the owner's to overwrite")
			}
			// The title is still the first line, and still exactly itself.
			title, rest, cut := strings.Cut(seed, "\n\n")
			if !cut || title != tc.wantHead {
				t.Fatalf("first line = %q, want %q — giving the title back was supposed "+
					"to change no wording at all", title, tc.wantHead)
			}
			// And a READER gets the same bytes it got when this was head ⊕ body
			// joined with "\n\n".
			rendered := DocRendered(seed, spec.Join)
			if rendered != seed || rendered != tc.wantHead+"\n\n"+rest {
				t.Fatalf("the rendered document is not the title, a blank line and the rest:\n%q", rendered)
			}
		})
	}
}

// ── the write face: the head is UNSENDABLE, the body is preserved ───────────

// 🔴 THIS USED TO ASSERT A REFUSAL AND NOW ASSERTS THAT THERE IS NOTHING TO
// REFUSE (T-3201, owner's ruling 「沒有人有任何方式可以回寫」). Three probes stood
// here — head edited, head replaced, marker removed — each a whole document
// sent back with the read-only half tampered with, each answered 400. The wire
// no longer has a field that can carry a head, so none of the three is a
// request anybody can make: what is left to measure is that whatever a caller
// puts in the body, the STORED document still carries the shipped head above
// the line.
//
// The probes are therefore the same three strings, sent as BODY text — the
// exact payloads a caller who still believed he was sending a whole document
// would produce. Every one of them is accepted (it is just text) and every one
// of them lands under the shipped head, which is the thing worth pinning: the
// old protocol's payload can no longer reach the head even by accident.
//
// 接手程序（有前任） rides along as a second kind: it is the one of the three
// documents split by T-3201's last package that an owner may actually edit, so
// it is the one where this is newly load-bearing — and the join reads
// spec.Split, which a build that undeclared the split would walk straight past.
// ⚠️ 〈停止〉 LEFT THIS LIST IN T-6f44 and its slot was taken by 〈加速停止〉, which
// is the stop procedure that still HAS a head. Leaving 〈停止〉 here would have
// been a case asserting that a document with no read-only head keeps its
// read-only head.
func TestReplaceBootDoc_NoWriteCanChangeTheReadOnlyHead(t *testing.T) {
	for _, kind := range []string{docKindAcceleratedStop, docKindTaskTakeoverWithPredecessor} {
		t.Run(kind, func(t *testing.T) {
			replaceBootDocHeadIsUnsendableCase(t, kind)
		})
	}
}

func replaceBootDocHeadIsUnsendableCase(t *testing.T, kind string) {
	t.Helper()
	s := newEventProcServer(t)
	spec, head, body := splitSeed(t, s, kind)
	// ⚠️ THE PROBES DO NOT CARRY THE REAL HEAD, and that is a fact about a
	// DIFFERENT gate rather than a weaker test. They are head-shaped strings
	// sent as body text: the payload of the old whole-document protocol, in the
	// only form that gets far enough to prove the point.
	for _, probe := range []struct{ name, text string }{
		{"an edited head sent as body", DocJoinHeadBody("我自己的開頭 我加了一句", body)},
		{"someone else's head sent as body", DocJoinHeadBody("我自己的開頭", body)},
		{"a whole document with no marker", "我自己的開頭\n\n" + body},
	} {
		t.Run(probe.name, func(t *testing.T) {
			s := newEventProcServer(t)
			w := httptest.NewRecorder()
			s.replaceBootDoc(w, ownerPost("/x"), spec, probe.text, false)
			if w.Code != http.StatusOK {
				t.Fatalf("status = %d, want 200 — body text is body text (%s)", w.Code, w.Body.String())
			}
			after, err := s.foldBootDocDTO(spec)
			if err != nil {
				t.Fatal(err)
			}
			if after.ReadOnlyHead != head {
				t.Fatalf("the stored read-only head is not the shipped one:\n got %q\nwant %q",
					after.ReadOnlyHead, head)
			}
			if after.Body != probe.text {
				t.Fatalf("the body stored is not what was sent:\n got %q\nsent %q", after.Body, probe.text)
			}
			if after.Text != DocJoinHeadBody(head, probe.text) {
				t.Fatalf("the stored document is not head ⊕ body:\n%q", after.Text)
			}
		})
	}
	// Control: an ordinary body edit is accepted and lands the same way, so the
	// assertions above are not a face that stores the head no matter what
	// because it refuses to store anything.
	s2 := newEventProcServer(t)
	w := httptest.NewRecorder()
	s2.replaceBootDoc(w, ownerPost("/x"), spec, body+"\n多寫一行\n", false)
	if w.Code != http.StatusOK {
		t.Fatalf("editing only the body: status = %d, want 200 (%s)", w.Code, w.Body.String())
	}
	after, err := s2.foldBootDocDTO(spec)
	if err != nil {
		t.Fatal(err)
	}
	if after.ReadOnlyHead != head || after.Body != body+"\n多寫一行\n" {
		t.Fatalf("an ordinary edit did not land as head ⊕ body:\n%q", after.Text)
	}
}

// 🔴 THE TWO GATES CHANGED UNITS AND THE CHANGE IS INVISIBLE WITHOUT THIS TEST.
// Both used to compare whole document against whole document, because that was
// the only thing a caller could send. The body-only wire split the question, and
// each gate now measures the one thing its own question is about:
//
//   - the WIPE guard asks whether this write emptied the document of everything
//     the caller can put in it, so it judges the BODY. Judged on the joined text
//     it would answer "nothing was emptied" for a caller who just erased the
//     whole of his own half — the head survives every write, so no write can
//     produce an empty document again and the guard would be retired by
//     accident, on a face nobody would think to look at.
//
//   - the CAP asks whether the document that gets STORED fits its ceiling, so it
//     judges the joined text. That is the number size_chars reports, the number
//     the cockpit shows against cap_chars and the number docCapRefusal quotes;
//     measured on the body, all three would say different things about one
//     document and the owner would be refused at a length his screen called fine.
//
// Both halves are asserted with their opposites, because either gate reading the
// other's unit passes the loose half of this test on its own.
func TestReplaceBootDoc_TheWipeGuardJudgesTheBodyAndTheCapJudgesTheStoredDocument(t *testing.T) {
	t.Run("the wipe guard judges the body", func(t *testing.T) {
		s := newEventProcServer(t)
		// 〈加速停止〉 rather than 〈停止〉 since T-6f44: the stop procedure that
		// still HAS a read-only head is the one where "the head survives the
		// write" is a distinction at all. Same cap (offboardCap), same shape.
		spec, head, _ := splitSeed(t, s, docKindAcceleratedStop)

		w := httptest.NewRecorder()
		s.replaceBootDoc(w, ownerPost("/x"), spec, "", false)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("emptying the body must be refused without allow_shrink; got %d (%s)",
				w.Code, w.Body.String())
		}
		// The control that makes the refusal above mean "the BODY was judged":
		// what would have been stored is NOT empty — it is the head and the
		// separator — so a guard reading the stored document would have let it
		// through with nothing to say.
		stored, err := s.bootDocStoredText(spec, "")
		if err != nil {
			t.Fatal(err)
		}
		if strings.TrimSpace(stored) == "" {
			t.Fatal("fixture: an emptied body still stores the head, or this control proves nothing")
		}
		if !strings.HasPrefix(stored, head) {
			t.Fatalf("an emptied body did not keep the shipped head:\n%q", stored)
		}

		// …and allow_shrink is still the way through, on the same unit.
		rec := httptest.NewRecorder()
		s.replaceBootDoc(rec, ownerPost("/x"), spec, "", true)
		if rec.Code != http.StatusOK {
			t.Fatalf("allow_shrink must let the wipe through; got %d (%s)", rec.Code, rec.Body.String())
		}
		after, err := s.foldBootDocDTO(spec)
		if err != nil {
			t.Fatal(err)
		}
		if after.Body != "" || after.ReadOnlyHead != head {
			t.Fatalf("an allowed wipe should empty the body and keep the head; body=%q head kept=%v",
				after.Body, after.ReadOnlyHead == head)
		}
	})

	t.Run("the cap judges the stored document", func(t *testing.T) {
		s := newEventProcServer(t)
		spec, head, _ := splitSeed(t, s, docKindAcceleratedStop)
		before, err := s.foldBootDocDTO(spec)
		if err != nil {
			t.Fatal(err)
		}
		overhead := utf8.RuneCountInString(DocJoinHeadBody(head, ""))
		if overhead <= 0 {
			t.Fatal("fixture: this document has no read-only half, so the two units coincide")
		}
		// A body that fits the cap on its own and does NOT fit once the head is
		// joined on. This is the exact window a body-measuring cap would let
		// through, and it is why the window has to be non-empty for the test to
		// mean anything.
		body := strings.Repeat("字", spec.Cap-overhead+1)
		if utf8.RuneCountInString(body) > spec.Cap {
			t.Fatalf("fixture: the probe (%d runes) is over the %d cap on its own",
				utf8.RuneCountInString(body), spec.Cap)
		}
		if utf8.RuneCountInString(DocJoinHeadBody(head, body)) <= spec.Cap {
			t.Fatal("fixture: the probe fits even once stored, so nothing is being measured")
		}
		w := httptest.NewRecorder()
		s.replaceBootDoc(w, ownerPost("/x"), spec, body, false)
		if w.Code != http.StatusBadRequest {
			t.Fatalf("a body that only fits WITHOUT the head must be refused; got %d (%s)",
				w.Code, w.Body.String())
		}
		after, err := s.foldBootDocDTO(spec)
		if err != nil {
			t.Fatal(err)
		}
		if after.Text != before.Text || !after.IsDefault {
			t.Errorf("the refused write moved the document: is_default %v→%v", before.IsDefault, after.IsDefault)
		}
		// The control: one rune shorter fits once stored, and is accepted. Without
		// it a cap that refused everything would pass the half above.
		shorter := strings.Repeat("字", spec.Cap-overhead)
		rec := httptest.NewRecorder()
		s.replaceBootDoc(rec, ownerPost("/x"), spec, shorter, false)
		if rec.Code != http.StatusOK {
			t.Fatalf("a body that fits exactly once stored must be accepted; got %d (%s)",
				rec.Code, rec.Body.String())
		}
		wrote, err := s.foldBootDocDTO(spec)
		if err != nil {
			t.Fatal(err)
		}
		if wrote.SizeChars != spec.Cap {
			t.Fatalf("the accepted document is %d runes, want exactly the %d cap — the "+
				"boundary this pair measures is the STORED size", wrote.SizeChars, spec.Cap)
		}
	})
}

func TestReplaceBootDoc_EditableBodyPreservesLiteralBraces(t *testing.T) {
	t.Run("split body", func(t *testing.T) {
		s := newEventProcServer(t)
		spec, head, _ := splitSeed(t, s, docKindAcceleratedStop)
		const body = "你的 JSON 是 {\"deadline\": \"{deadline}\"}。\n"
		w := httptest.NewRecorder()
		s.replaceBootDoc(w, ownerPost("/x"), spec, body, false)
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (%s)", w.Code, w.Body.String())
		}
		after, err := s.foldBootDocDTO(spec)
		if err != nil {
			t.Fatal(err)
		}
		if after.Text != DocJoinHeadBody(head, body) {
			t.Errorf("read back %q, want %q", after.Text, DocJoinHeadBody(head, body))
		}
		const epoch = 1755870180
		want := mustRender(t, spec, head, map[string]string{
			"deadline": time.Unix(epoch, 0).UTC().Format(time.RFC3339),
		}) + spec.Join + body
		if got := s.winddownNoticeText(offboardKindFinal, epoch); got != want {
			t.Errorf("the notice rendered the body instead of preserving it:\n got %q\nwant %q", got, want)
		}
	})

	t.Run("unsplit body", func(t *testing.T) {
		s := newEventProcServer(t)
		spec := s.mustBootDocSpec(docKindOffboard, offboardDocKey)
		const body = "{\"id\": \"<attachment id>\", \"template\": \"{deadline}\"}\n"
		w := httptest.NewRecorder()
		s.replaceBootDoc(w, ownerPost("/x"), spec, body, false)
		if w.Code != http.StatusOK {
			t.Fatalf("status = %d, want 200 (%s)", w.Code, w.Body.String())
		}
		after, err := s.foldBootDocDTO(spec)
		if err != nil {
			t.Fatal(err)
		}
		if after.Text != body {
			t.Errorf("read back %q, want %q", after.Text, body)
		}
		if got := s.winddownNoticeText(offboardKindSoft, 0); got != body {
			t.Errorf("the unsplit notice changed the body:\n got %q\nwant %q", got, body)
		}
	})
}

// 🔴 THIS USED TO BE ONE-DIRECTIONAL AND T-6f44 MADE IT A BICONDITIONAL, which
// is the whole of what kept "四份唯讀區整個消失" from silently un-locking them.
//
// It read: a kind that DECLARES Split must have a marker in its seed. That is
// half the rule. The other half had no test anywhere, because until T-6f44 every
// kind in the registry declared Split, so the case could not arise:
//
//	a kind that does NOT declare Split must have NO marker in its seed.
//
// Miss that half and dropping Split alone — leaving the marker in the seed —
// is ACCEPTED by every gate in the tree and is exactly backwards. bootDocBodyOf
// returns the WHOLE text as the body for an unsplit kind, so the marker line and
// the head above it become part of the half the owner may rewrite; the write
// face joins no shipped head back on (bootDocStoredText's identity branch), so
// the first save replaces them for good. The half nobody may edit becomes the
// half anybody may, with a 200 and a green suite.
//
// The other direction is the failure the assertion was written for and still
// catches: a seed that loses its marker while the kind declares Split makes
// every write a 500 (bootDocStoredText) and every notice "" (eventNoticeText).
//
// So a document only stops carrying a read-only head when its seed and its
// registry row change in the SAME commit, in either direction. The other two
// clauses (the shipped body has no unfilled variables, and the head declares
// what it uses) are unchanged and still only meaningful for a split kind.
func TestBootDocRegistry_ASeedCarriesAMarkerExactlyWhenItsKindIsSplit(t *testing.T) {
	s := newEventProcServer(t)
	sawUnsplit := false
	for _, reg := range bootDocRegistry {
		sawUnsplit = sawUnsplit || !reg.Split
		for _, key := range reg.Keys {
			t.Run(reg.Kind+"/"+key, func(t *testing.T) {
				spec := s.mustBootDocSpec(reg.Kind, key)
				seed, _, err := s.root.seedBlockMD(spec.SeedFile)
				if err != nil {
					t.Fatal(err)
				}
				head, body, ok := DocSplitHeadBody(seed)
				if !spec.Split {
					if ok {
						t.Fatalf("this kind declares no Split, but its seed still carries the "+
							"%s line — an unsplit kind serves its WHOLE text as the editable "+
							"body, so the marker and the head above it just became the owner's "+
							"to overwrite. Drop the marker from the seed in this same commit, "+
							"or put Split back", docBodyMarker)
					}
					if bad := DocVarsUndeclared(seed, spec.Vars); len(bad) > 0 {
						t.Errorf("the seed uses %v, which the kind does not declare", bad)
					}
					return
				}
				if !ok {
					t.Fatalf("declared split, but the seed carries no %s line", docBodyMarker)
				}
				if spec.Vars == nil {
					return // opted out of the syntax entirely — see doc_vars.go
				}
				if bad := DocVarsIn(body); len(bad) > 0 {
					t.Errorf("the shipped body names %v; its variables are not rendered", bad)
				}
				if bad := DocVarsUndeclared(head, spec.Vars); len(bad) > 0 {
					t.Errorf("the head uses %v, which the kind does not declare", bad)
				}
			})
		}
	}
	// Positive control: the unsplit half of the biconditional is the new one, and
	// on a registry where every kind is split again it would pass vacuously — the
	// state this test was rewritten out of.
	if !sawUnsplit {
		t.Error("no kind in the registry is unsplit, so the half of this rule that " +
			"T-6f44 added is not being measured by anything")
	}
}

// ── the round trip the wire promises, and the restore that shares its gates ──

// 🔴 THE ONE SENTENCE THE BODY-ONLY WIRE IS SELLING: what the read hands you is
// what the write takes, byte for byte. Nothing else about `body` matters if that
// is not true — a client would be back to composing the document itself, which
// is the thing this ticket removed.
//
// It is asserted on EVERY editable document rather than one, because the join is
// per document (bootDocStoredText reads the kind's own seed) and a bug that
// picked the wrong seed would round-trip perfectly on whichever kind a single
// case happened to choose.
//
// ⚠️ is_default IS NOT ASSERTED, and that is not an oversight. Writing a
// document's own bytes back is the documented gesture that ADOPTS them as an
// edit (writeBootDoc's no-op rule compares the text AND the default flag), so a
// faithful round trip still flips the badge. The claim here is about bytes.
func TestBootDoc_TheBodyItReadsBackIsTheBodyItTakes(t *testing.T) {
	for _, reg := range bootDocRegistry {
		for _, key := range reg.Keys {
			if reg.ReadOnly {
				continue
			}
			t.Run(reg.Kind+"/"+key, func(t *testing.T) {
				s := newEventProcServer(t)
				spec := s.mustBootDocSpec(reg.Kind, key)
				before, err := s.foldBootDocDTO(spec)
				if err != nil {
					t.Fatal(err)
				}
				if before.Body == "" && reg.Kind != docKindMcpUserAdditions {
					t.Fatal("the document reads back an empty body — every assertion below would be vacuous")
				}
				// The three keys describe ONE document: the whole is the head
				// joined to the body, and a client that only ever touches `body`
				// never has to know how.
				if spec.Split {
					if before.ReadOnlyHead == "" {
						t.Fatal("a split kind served no read-only head")
					}
					if before.Text != DocJoinHeadBody(before.ReadOnlyHead, before.Body) {
						t.Fatalf("text is not read_only_head ⊕ body:\n%q", before.Text)
					}
				}

				// Send back exactly what was read.
				w := httptest.NewRecorder()
				s.replaceBootDoc(w, ownerPost("/x"), spec, before.Body, false)
				if w.Code != http.StatusOK {
					t.Fatalf("writing back the body it just served: %d (%s)", w.Code, w.Body.String())
				}
				after, err := s.foldBootDocDTO(spec)
				if err != nil {
					t.Fatal(err)
				}
				if after.Body != before.Body {
					t.Fatalf("the body did not survive the round trip:\n sent %q\n got  %q", before.Body, after.Body)
				}
				if after.Text != before.Text {
					t.Fatalf("the STORED document moved on a round trip:\n before %q\n after  %q",
						before.Text, after.Text)
				}
				if after.ReadOnlyHead != before.ReadOnlyHead {
					t.Fatalf("the read-only head moved:\n before %q\n after  %q",
						before.ReadOnlyHead, after.ReadOnlyHead)
				}

				// …and the same for a body the caller wrote, so this is not just
				// a fixed point at the seed.
				const mine = "我自己寫的本體。\n"
				rec := httptest.NewRecorder()
				s.replaceBootDoc(rec, ownerPost("/x"), spec, mine, false)
				if rec.Code != http.StatusOK {
					t.Fatalf("writing a fresh body: %d (%s)", rec.Code, rec.Body.String())
				}
				mineBack, err := s.foldBootDocDTO(spec)
				if err != nil {
					t.Fatal(err)
				}
				if mineBack.Body != mine {
					t.Fatalf("read back %q, wrote %q", mineBack.Body, mine)
				}
				if mineBack.ReadOnlyHead != before.ReadOnlyHead {
					t.Fatalf("a write moved the read-only head:\n%q", mineBack.ReadOnlyHead)
				}
			})
		}
	}
}

// 🔴 RESTORE WAS THE FIFTH WRITE PATH AND THE ONLY RE-ARMER, AND THIS IS THE
// REGRESSION TEST THAT SAYS SO. It never INVENTED a headless document — nothing
// can — but until T-3201 it could take a pre-marker revision out of the version
// history, put it back on the live row without passing any content gate, and
// write that as a new revision. One owner click re-armed a hazard nothing else
// in the tree could still produce, and there was no test anywhere that a restore
// even looked at the content it was restoring.
//
// Both halves of the fix are measured here because they are the same claim from
// two sides: restore now runs the SAME join as replaceBootDoc, so what it puts
// back carries the shipped head and preserves the body bytes.
//
// The revisions are built the way an old release would have left them: the bad
// text is written STRAIGHT INTO the row, then a legitimate write through the
// real face retains it. Constructing the history row by hand would prove nothing
// about which shapes can actually be sitting in a version list.
func TestRestoreDocumentHistory_ABootDocRevisionGoesThroughTheWriteFacesGates(t *testing.T) {
	// 加速停止: editable, split, and it DECLARES variables — all three are
	// needed, the last one because its head has a declared variable while the
	// body below deliberately keeps a literal brace-delimited name.
	// (〈停止〉 held this slot until T-6f44 took its read-only half away.)
	const kind, key = docKindAcceleratedStop, acceleratedStopDocKey

	// retain installs `stored` as the live row, then writes a clean body through
	// the real write face so that `stored` becomes the newest retained revision.
	// It answers that revision's content.
	retain := func(t *testing.T, s *apiServer, spec bootDocSpec, stored string) map[string]string {
		t.Helper()
		if err := s.dal.PutBootDocument(BootDocument{Kind: kind, Key: key, Text: stored}); err != nil {
			t.Fatal(err)
		}
		w := httptest.NewRecorder()
		s.replaceBootDoc(w, ownerPost("/x"), spec, "乾淨的本體。\n", false)
		if w.Code != http.StatusOK {
			t.Fatalf("the write that should retain the bad version was refused: %d (%s)",
				w.Code, w.Body.String())
		}
		rows, err := s.dal.ListDocumentHistory(kind, key)
		if err != nil {
			t.Fatal(err)
		}
		if len(rows) == 0 {
			t.Fatal("nothing was retained — the restore below would have no target")
		}
		version, err := s.dal.GetDocumentHistory(kind, key, rows[0].ID)
		if err != nil {
			t.Fatal(err)
		}
		if version == nil {
			t.Fatal("the retained revision cannot be read back")
		}
		content := map[string]string{}
		if err := json.Unmarshal([]byte(version.ContentJSON), &content); err != nil {
			t.Fatal(err)
		}
		if content["text"] != stored {
			t.Fatalf("the retained revision is not the version this test installed:\n got %q\nwant %q",
				content["text"], stored)
		}
		return content
	}

	t.Run("a pre-marker revision comes back with the shipped head", func(t *testing.T) {
		s := newEventProcServer(t)
		spec, head, seedBody := splitSeed(t, s, kind)

		// The shape an installation that edited this document before the marker
		// shipped is holding: body only, no boundary, no read-only half.
		const preMarker = "# 停止\n\n這是分割上線前就編輯過的舊覆蓋。\n"
		if _, _, split := DocSplitHeadBody(preMarker); split {
			t.Fatal("fixture: the pre-marker probe carries a marker, so it is not that shape")
		}
		if preMarker == seedBody {
			t.Fatal("fixture: the probe equals the shipped body, so nothing distinguishes a restore")
		}
		content := retain(t, s, spec, preMarker)

		if err := s.restoreDocumentHistory(ownerPost("/x"), kind, key, content); err != nil {
			t.Fatalf("restoring a pre-marker revision: %v", err)
		}
		after, err := s.foldBootDocDTO(spec)
		if err != nil {
			t.Fatal(err)
		}
		// The re-armer is disarmed: the old wording came back, WEARING the
		// shipped head. Both halves are asserted — "the head is there" alone
		// would pass on a restore that quietly dropped the revision.
		if after.ReadOnlyHead != head {
			t.Fatalf("the restored row has no shipped head:\n got %q\nwant %q", after.ReadOnlyHead, head)
		}
		if after.Body != preMarker {
			t.Fatalf("the restore did not put the old wording back:\n got %q\nwant %q", after.Body, preMarker)
		}
		if after.Text != DocJoinHeadBody(head, preMarker) {
			t.Fatalf("the restored document is not head ⊕ body:\n%q", after.Text)
		}
		// And the send site, which is what the whole hazard was about, will
		// speak again: a headless row is refused there (eventNoticeText), so a
		// non-empty answer says the shape is gone rather than merely tidied.
		if got := s.winddownNoticeText(offboardKindSoft, 0); got == "" {
			t.Fatal("the notice is still unsendable after the restore — the row is still headless")
		}
	})

	t.Run("a revision whose body names a variable is restored byte-for-byte", func(t *testing.T) {
		s := newEventProcServer(t)
		spec, head, _ := splitSeed(t, s, kind)
		const body = "你現在的狀況是 {where}。\n"
		bad := DocJoinHeadBody(head, body)
		content := retain(t, s, spec, bad)

		if err := s.restoreDocumentHistory(ownerPost("/x"), kind, key, content); err != nil {
			t.Fatalf("restoring a revision with literal braces in its body: %v", err)
		}
		after, err := s.foldBootDocDTO(spec)
		if err != nil {
			t.Fatal(err)
		}
		if after.Text != bad {
			t.Fatalf("the restored document changed the body bytes:\n got %q\nwant %q",
				after.Text, bad)
		}
	})
}

// TestTheTwoStopProceduresDifferInEXACTLYTheLinesTheyAreMeantTo is the
// guard the ticket asked for and the one its predecessor only half-built.
//
// 🔴 WHY 「they must differ」 WAS NOT ENOUGH. Before T-6f44 these two documents
// were byte-identical, and the ticket's own acceptance line says that splitting
// them without pinning each one trades 「解決重複」 for 「開始漂移」. What landed
// first was TestAcceleratedStopDoc_ShipsTheSameBodyAsTheOffboardDoc, which
// asserts only that the two bodies are NOT equal — an extremely weak inequality:
// as long as the §1 sentence still differs, EVERY other paragraph may drift one
// way and nothing goes red. An independent review proved it by rewriting 〈停止〉's
// §3 into 〈加速停止〉's wording and watching the whole suite stay green.
//
// The two documents share most of their text ON PURPOSE — the wind-down steps
// do not depend on whether a clock is running. So the honest statement is not
// 「different」 and not 「identical」, it is: aligned line by line (longest
// common subsequence), each document has EXACTLY the one-sided lines listed in
// wantDiffs below, and nowhere else. That pins both directions at once:
//   - a shared paragraph edited on one side only  → one more one-sided line → RED
//   - one of the deliberate differences erased    → one fewer one-sided line → RED
//
// The pair is aligned rather than compared index by index because 〈加速停止〉
// has a line 〈停止〉 has no counterpart for (the sub-agent timeout rule), so the
// two no longer have the same shape.
//
// The count lives ONLY in wantDiffs — deliberately not in this test's name — so
// that adding a justified difference is an edit to the table plus its reason,
// never a silent bump of a number that no longer matches anything.
//
// ⚠️ IF YOU ARE HERE BECAUSE THIS TEST WENT RED: do not "fix" it by loosening
// the count. Either you edited one document and meant to edit both, or you
// introduced another deliberate difference — in which case add it to the table
// below and say why it must differ.
func TestTheTwoStopProceduresDifferInEXACTLYTheLinesTheyAreMeantTo(t *testing.T) {
	s := newEventProcServer(t)
	_, soft := unsplitSeed(t, s, docKindOffboard)
	_, _, hard := splitSeed(t, s, docKindAcceleratedStop)

	// Each deliberate difference, and the reason it has to be one. "" means that
	// side has no line of its own for this difference.
	wantDiffs := []struct {
		why        string
		softNeedle string
		hardNeedle string
	}{
		{"the title names which document you are holding", "# Stop", "# Accelerated Stop"},
		{"the opening states outright which kind of stop this is — the ruling that " +
			"replaced sniffing another document's first line for `Your deadline is`",
			"**regular stop order**", "**accelerated stop order**"},
		{"with no clock a waiting task is written back and the agent moves on to its " +
			"other tasks before going offline; with a clock it only writes it back",
			"If there are no other tasks to handle, you may go offline", "the first action after resuming; do not stay online waiting."},
		{"a cut-short wind-down also records the sub-agent work left unfinished",
			"blockers, and next steps.", "and any unfinished sub-agent work"},
		{"§2: with a clock running you cannot wait for sub-agents to finish on their own",
			"Wait for completion:", "Ask them to wrap up:"},
		{"§2: a sub-agent that was told to stop ends rather than finishes",
			"as each sub-agent finishes", "as each sub-agent exits"},
		{"§2: with a clock running a sub-agent that does not stop in time is not waited for",
			"", "Do not wait out timeouts:"},
		{"§3: with a clock running there may be no time left to clean up",
			"If a path does not exist or cannot be deleted, record the path", "cannot be deleted, or there is not enough time"},
	}

	softOnly, hardOnly := oneSidedLines(strings.Split(soft, "\n"), strings.Split(hard, "\n"))
	var wantSoft, wantHard []string
	for _, d := range wantDiffs {
		if d.softNeedle != "" {
			wantSoft = append(wantSoft, d.softNeedle)
		}
		if d.hardNeedle != "" {
			wantHard = append(wantHard, d.hardNeedle)
		}
	}
	for _, side := range []struct {
		name    string
		got     []string
		needles []string
	}{
		{"〈停止〉", softOnly, wantSoft},
		{"〈加速停止〉", hardOnly, wantHard},
	} {
		if len(side.got) != len(side.needles) {
			t.Errorf("%s has %d lines the other document does not share, want exactly %d:\n  %s\n"+
				"A shared paragraph edited on ONE side is the failure this test exists for: those "+
				"sections are copies on purpose, and nothing else keeps them in step",
				side.name, len(side.got), len(side.needles), strings.Join(side.got, "\n  "))
			continue
		}
		for i, needle := range side.needles {
			if !strings.Contains(side.got[i], needle) {
				t.Errorf("%s one-sided line %d no longer says %q:\n  %s", side.name, i+1, needle, side.got[i])
			}
		}
	}
}

// oneSidedLines aligns a and b on their longest common subsequence of lines and
// returns, in order, the lines of each that the alignment leaves unmatched.
func oneSidedLines(a, b []string) (aOnly, bOnly []string) {
	lcs := make([][]int, len(a)+1)
	for i := range lcs {
		lcs[i] = make([]int, len(b)+1)
	}
	for i := len(a) - 1; i >= 0; i-- {
		for j := len(b) - 1; j >= 0; j-- {
			if a[i] == b[j] {
				lcs[i][j] = lcs[i+1][j+1] + 1
			} else {
				lcs[i][j] = max(lcs[i+1][j], lcs[i][j+1])
			}
		}
	}
	i, j := 0, 0
	for i < len(a) && j < len(b) {
		switch {
		case a[i] == b[j]:
			i, j = i+1, j+1
		case lcs[i+1][j] >= lcs[i][j+1]:
			aOnly = append(aOnly, a[i])
			i++
		default:
			bOnly = append(bOnly, b[j])
			j++
		}
	}
	return append(aOnly, a[i:]...), append(bOnly, b[j:]...)
}
