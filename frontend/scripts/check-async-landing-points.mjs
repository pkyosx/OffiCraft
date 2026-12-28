#!/usr/bin/env node
// T-48 — the ASYNC LANDING POINT census for the chat surface.
//
// Every callback reachable from `ChatArea` that can commit AFTER the screen has
// moved on must be on the register below, with a verdict. It is a census, not a
// correctness proof — it cannot tell a guarded commit from an unguarded one.
// What it does is make the POPULATION self-maintaining, which is the thing that
// failed eleven times.
//
// 🔴 WHY IT EXISTS (R9-3). The stale-visit family had, by the ninth review,
// produced eleven instances. The criterion for finding them was fixed twice and
// the table format once, and it still missed:
//
//   * R7-1 (`useChat.loadAround`), R8-1 (`useChat.refetch`) and R9-1
//     (`useAttachmentStaging`) were each named in the inventory BEFORE they were
//     found, classified as safe, and therefore never looked at again;
//   * the census used to be re-derived by grepping for the EXISTING guards. That
//     start point can only ever find paths that already have a guard; a path
//     with no guard at all scores zero hits and passes silently. R9-1 was
//     exactly that, and it passed eight reviews that way;
//   * "how many `await`s between the guard and the commit" cannot describe R9-1
//     either — that path has NO `await`. It is a `FileReader.onload` callback.
//
// So the criterion is NOT `await`. It is: **from the moment this callback is
// queued to the moment it commits, can the screen have moved on?** `await` is
// one syntax for that gap. `setTimeout`, `requestAnimationFrame`,
// `queueMicrotask`, an event listener, a Resize/IntersectionObserver, an SSE
// handler and `FileReader.onload` are others, and every one is scanned below.
//
// HOW IT ENUMERATES. The file set is WALKED, not typed in: it starts at
// `ChatArea.tsx` and follows relative imports transitively through
// `src/components`, `src/hooks` and `src/lib`. A new hook that ChatArea starts
// calling joins the population by itself. Each (file, kind) pair carries a
// COUNT, so a second `setTimeout` in a file that already had one still reddens.
//
// 🔴 WHAT IT DOES NOT DO. It cannot check that a landing point is correctly
// guarded — a verdict is a human's claim, and a wrong claim goes green (three of
// them did). Its whole job is to guarantee that the claim EXISTS and is
// re-examined whenever the code under it moves.
//
// 🔴 WHY IT IS A LINT AND NOT A VITEST FILE (T-48, R13-6). It used to live in
// `src/components/asyncLandingPoints.test.ts`, mixed in with the behaviour
// tests, so "the census is out of date" and "the chat window is broken" were the
// same colour of red. This repo already has a home for a rule that reads source
// text — the `lint-*` family in `bin/ci.sh` — and this is one of those.
//
// The boundary is written down rather than assumed, and since R16 D-3 there are
// TWO of them because there are two questions:
//
//   * the ASYNC-LANDING census excludes `src/api` and `src/i18n`. They hold no
//     per-conversation React state — the transport layer's `await`s land in
//     `useChat`/`ChatArea` callbacks, which ARE in scope — and including
//     `api/http.ts` would put 126 unrelated `await`s under a count that churns
//     on every new endpoint.
//   * the MODULE-STATE census includes `src/api`, because that reason is about
//     await COUNTS and says nothing about whether one room's value can reach
//     another. `api/http.ts` already holds eight module-level mutable values and
//     an SSE transport is the likeliest home for a per-room cache; the
//     sixteenth review put one there and the census exited 0. `src/i18n` stays
//     out of both, and that one IS just inherited — measured, it declares no
//     top-level `let`/`var` and no unregistrable container, so walking it adds
//     no row either way. It is left out because the async half needs it out, not
//     because the state half has an argument; move it in the day i18n grows
//     something writable.
//
// Disagree by editing ASYNC_SCOPE / STATE_SCOPE.
//
// 🔴 IT CARRIES TWO MORE CENSUSES, BECAUSE IT ALREADY WALKS THE GRAPH (T-48,
// R14-3.1 / R14-1.6). Both are the same shape of question — "is this claim still
// true of the WHOLE chat surface, not of the one file somebody remembered?" —
// and both were being kept by prose:
//
//   * MODULE_STATE. `key={peerId}` deleted per-conversation component state, so
//     the only place the twelve-instance defect family can come back is state
//     that lives OUTSIDE a component. `chatDraftStore.ts` says in its header
//     that everything surviving a room switch now lives there, and
//     `chatDraftStore.test.ts` checks that sentence against ONE file — the file
//     that already obeys it. The instance that actually happened was
//     `liveComposers`, a second module-level per-room table grown in
//     `ChatArea.tsx`, and a one-file census cannot see that. This one reads
//     every file in the walk.
//   * useQuotedMessageOverlay's SINGLE CALLER. The full-screen overlay gave up
//     its own visit stamp on the grounds that ChatArea is its only caller and
//     ChatArea is keyed. That was true, checked by hand, and guarded by a
//     comment: a second caller whose own key is a card id would put room A's
//     message over room B, which is R8-3's original shape.
//
// Run: `npm run lint:async-landing` (also wired into bin/ci.sh).

import ts from "typescript";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// ASYNC_LANDING_SRC re-points the scanned tree — the ONLY reason it exists is
// check-async-landing-points.test.ts, which copies the real sources to a temp
// dir, sabotages one and asserts this script goes red. A guard nobody has
// watched fail is not a guard.
const SRC = process.env.ASYNC_LANDING_SRC
  ? resolve(process.env.ASYNC_LANDING_SRC)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");
const ENTRY = join(SRC, "components", "ChatArea.tsx");
const rel = (file) =>
  file
    .slice(SRC.length + 1)
    .split("\\")
    .join("/");

// 🔴 TWO POPULATIONS, TWO BOUNDARIES, WRITTEN DOWN SEPARATELY (T-48, R16 D-3).
// There used to be one `inScope`, excluding `src/api`, and the reason recorded
// for the exclusion was about AWAIT COUNTS: `api/http.ts` holds 126 unrelated
// `await`s whose count would churn on every new endpoint. That reason is sound
// for the async-landing census and it does NOT transfer to the module-state
// census, which asks a completely different question — can a value written in
// one room be read in another? `api/http.ts` already holds eight module-level
// mutable values (`sseSource`, `sseState`, `sseRetryTimer`, `sseSubscribers`…)
// and an SSE transport is the single likeliest home for a per-room cache. The
// sixteenth review put `const lastSeenPerRoom = new Map<string, string>();`
// there and the census exited 0. So the state census walks `src/api` too, and
// the await census does not.
//
// Expressed RELATIVE to the scanned root so the selftest's temp copy is scanned
// the same way the real tree is (a root-absolute pattern silently matched
// nothing there, which would have made every sabotage below "pass").
const ASYNC_SCOPE = /^(components|hooks|lib)\//;
const STATE_SCOPE = /^(components|hooks|lib|api)\//;

// 🔴 THE ONE FILE THE STATE CENSUS SKIPS, AND WHY IT IS A NAME AND NOT A GLOB.
// `api/mock.ts` is the mock BACKEND — thirty-five module-level tables that stand
// in for the server's database while `VITE_USE_MOCK` is on. Every one of them is
// shared across every room, on purpose, because that is what a server is; asking
// "what keys it" of `chatLog` has no useful answer, and thirty-five rows saying
// so would bury the twenty-five that matter. It is excluded BY NAME so that
// `api/http.ts` — the real transport, and the likeliest home for a per-room
// cache — stays in, and so that adding a second mock file is a deliberate edit
// here rather than something a directory glob absorbs in silence.
const STATE_SKIP = /^api\/mock\.ts$/;

/** The shapes that put a gap between "queued" and "commits". */
const KINDS = [
  ["await", /\bawait\b/g],
  [".then/.catch/.finally", /\.(then|catch|finally)\s*\(/g],
  ["setTimeout/setInterval", /\bset(Timeout|Interval)\s*\(/g],
  ["queueMicrotask", /\bqueueMicrotask\s*\(/g],
  ["requestAnimationFrame", /\brequestAnimationFrame\s*\(/g],
  ["addEventListener", /\baddEventListener\s*\(/g],
  ["Observer", /\bnew (Resize|Intersection|Mutation)Observer\b/g],
  [
    "FileReader/Image handler",
    /\bnew FileReader\b|\.(onload|onerror|onloadend)\s*=/g,
  ],
  ["JSX onLoad/onError", /\bon(Load|Error)=\{/g],
  ["subscribe", /\bsubscribe[A-Za-z]*\s*\(/g],
  // 🔴 THE CATCH-ALL (R10-5 B4). The nine shapes above were the ones this
  // codebase happened to use, and the list was CLOSED against nothing:
  // `requestIdleCallback`, `window.onmessage =`, `new Promise(` and
  // `new BroadcastChannel(...).onmessage =` could all be added to `ChatArea` and
  // the census stayed green. This row is written to catch a shape nobody has
  // used yet, so it is deliberately broad; the lookaheads only keep it from
  // double-counting the rows above it.
  [
    "other async primitive",
    /\.on(?!load\b|error\b|loadend\b)[a-z]+\s*=|\bnew (?!Resize|Intersection|Mutation)[A-Z]\w*Observer\b|\brequestIdleCallback\s*\(|\bnew (Promise|BroadcastChannel|MessageChannel|Worker|EventSource|WebSocket|SharedWorker)\s*\(/g,
  ],
];

/** The whole list of shapes, pinned. Deleting a KIND is the one edit that
 * shrinks the population without adding a single row to the register — every
 * file that only ever landed through that shape simply stops being counted, and
 * both directions of the comparison below agree. Swapping one shape out for
 * another keeps the LENGTH the same, so the list itself is pinned, not its
 * length (R11-11). */
const KIND_NAMES = [
  "await",
  ".then/.catch/.finally",
  "setTimeout/setInterval",
  "queueMicrotask",
  "requestAnimationFrame",
  "addEventListener",
  "Observer",
  "FileReader/Image handler",
  "JSX onLoad/onError",
  "subscribe",
  "other async primitive",
];

/** file → kind → count, each with the verdict its author signed.
 *
 * A verdict answers ONE question: when this callback commits, can the screen be
 * showing something other than what queued it — and if so, what stops the write
 * from landing in the wrong place? */
const REGISTRY = [
  // ─── Mounted under a key that changes with the thing they belong to — the
  //     row, the card, or (since R13-5) the conversation itself. A switch
  //     UNMOUNTS them, so React drops every write these make. ───
  // ⚠️ The key is the ONLY thing saving these: none of them carries a guard of
  // its own. Hoisting any of them above the keyed element reopens R9-1's shape.
  {
    file: "components/ChatMessageCopyButton.tsx",
    kind: "await",
    count: 1,
    verdict:
      "the copy under the click; a string source was captured at render from the row's own body, a function source reads the card the row names, so what reaches the clipboard is the message the reader pressed. The only write after it is useMessageCopy's copied/failed result for that message id, state of this room's ChatArea mount, so a room switch discards it",
  },
  {
    file: "components/ChatMessageCopyButton.tsx",
    kind: ".then/.catch/.finally",
    count: 1,
    verdict:
      "replyCardQuestionText's read of the card a 複製 was pressed on: it commits nothing, it only shapes the text handed to useMessageCopy",
  },
  {
    file: "components/ChatMessageCopyButton.tsx",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "the 1.6s result flash resetting that same state. Armed AFTER the await, so an unmount inside the await leaves it running unguarded — harmless only because it sets one value on a discarded mount and carries no room's data",
  },
  {
    file: "components/ChatMessagePressMenu.tsx",
    kind: "addEventListener",
    count: 1,
    verdict:
      "a scroll closes the sheet; it calls the host's onClose and nothing else, and is removed when the sheet unmounts",
  },
  {
    file: "components/ChatReplyCard.tsx",
    kind: "await",
    count: 7,
    verdict:
      "refetch / doAnswer / doReanswer / doProvideSecret and the re-read after it; local writes die with the keyed row on room switch",
  },
  {
    file: "components/ChatReplyCard.tsx",
    kind: ".then/.catch/.finally",
    count: 4,
    verdict:
      "the same three calls' arms plus the task-delta re-read (a refetch of this card only); keyed row, unmounted by the switch. The fourth only swallows the rejection of the same read when a return to the page sends it again; it commits nothing",
  },
  {
    file: "components/ChatReplyCard.tsx",
    kind: "subscribe",
    count: 1,
    verdict: "card SSE; unsubscribed in the effect cleanup",
  },
  {
    file: "components/InlineEdit.tsx",
    kind: "await",
    count: 1,
    verdict:
      "applying the typed text: writes only this field's own saving state, or closes it; what is saved is the host's",
  },
  {
    file: "lib/cardToggle.ts",
    kind: "addEventListener",
    count: 1,
    verdict:
      "mousedown on the document, for as long as the page lives: remembers the pressed element, which the click that follows reads",
  },
  {
    file: "components/ReplyCardExternal.tsx",
    kind: "await",
    count: 4,
    verdict:
      "submitting the external card's form: writes only the open window's own busy and error state, or closes it; changing whom the card waits for: writes only that row's own error state; pressing the switch that allows attachments: writes only that switch's own saving and error state; pressing the eye on a provided secret: writes only that value's own component, which is keyed by card and answer and mounted only under review",
  },
  {
    file: "components/InlineReplyCardActions.tsx",
    kind: "await",
    count: 13,
    verdict:
      "voiding a card and handing it to someone outside, changing its settings, taking it back, confirming and revoking: each folds its receipt by card id into the one keyed card it was pressed on, and a refused one only reads that card again, or puts the card it was just read as in the place of the one with that id",
  },
  {
    file: "components/ReplyCardActionPopover.tsx",
    kind: "addEventListener",
    count: 1,
    verdict:
      "pointerdown outside the open popover; removed in the effect cleanup",
  },
  {
    file: "lib/turnReplyCardExternal.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "turns a failed read of the card into 'not refused for the address', or 'its answer has not changed'; writes nothing",
  },
  {
    file: "lib/turnReplyCardExternal.ts",
    kind: "await",
    count: 5,
    verdict:
      "returns the receipt, or the card read again after a refused approval, to its caller, which folds it by card id. Writes nothing itself",
  },
  {
    file: "components/ReplyCardBody.tsx",
    kind: "await",
    count: 6,
    verdict:
      "secret send (keyed row / keyed card), the outbox's already-answered check, which reads the card by its own id and writes nothing, and the outbox's deliver of an answer or of an addition to an external one, whose 409 (for an addition, once a read by its own id says the card is settled) only discards that message from the card's own draft key by its client id; confirming an external answer writes only its own buttons' busy state and clears that card's own draft key",
  },
  {
    file: "components/ReplyCardBody.tsx",
    kind: ".then/.catch/.finally",
    count: 1,
    verdict:
      "whether a card is settled, read by its own id for the addition's deliver above; writes nothing",
  },
  {
    file: "lib/outbox.ts",
    kind: "await",
    count: 3,
    verdict:
      "upload, already-delivered check and deliver of one queued message; each landing writes only into the slot the message was queued in (a chat peer id or a card/task draft key), found again by its client id, and stops when the message was discarded meanwhile — the screen on show is never consulted",
  },

  // ─── ChatArea itself. Since R13-5 `OfficePage` mounts it under
  //     `key={peerId}`, so a conversation switch unmounts it and every setter
  //     below writes into a component React has discarded. That is what
  //     `lint-chat-area-key` keeps true; there is no per-callback guard left. ──
  {
    file: "components/ChatArea.tsx",
    kind: "await",
    count: 4,
    verdict:
      "the anchored older-page load, and the chat outbox transport: its send, its wait until the stored message is in this mount's thread, and its already-delivered check. The transport writes only through the outbox slot the message was queued in; the wait is released by this mount's own thread, by its unmount, or after SENT_MESSAGE_SHOWN_TIMEOUT_MS, and a send that lands after the unmount skips the wait, so a room switch or a missed refresh cannot leave the outbox waiting",
  },
  {
    file: "components/ChatArea.tsx",
    kind: ".then/.catch/.finally",
    count: 3,
    verdict:
      "loadAround + the wake button's two arms; all three write only this room's state, and this room is this mount",
  },
  {
    file: "components/ChatArea.tsx",
    kind: "setTimeout/setInterval",
    count: 2,
    verdict:
      "highlight clear, cleared in the effect cleanup, and the state it writes dies with the room; and the outbox transport's SENT_MESSAGE_SHOWN_TIMEOUT_MS bound on its wait, which only resolves that wait (the outbox then drops the row from the slot it was queued in) and is cleared when the thread or the unmount releases the wait first",
  },
  {
    file: "hooks/useChatDelete.tsx",
    kind: "await",
    count: 1,
    verdict:
      "the delete POST. Its writes are this hook's own deleted-id map, dialog target and error, all keyed by message id; the hook lives in ChatArea, mounted under `key={peerId}`, so a response that lands after a room switch writes into a discarded component",
  },
  {
    file: "hooks/useEarlyPress.ts",
    kind: "addEventListener",
    count: 3,
    verdict:
      "whether the press under way began as the card's controls were swapped: one ref of its own, removed on unmount and re-armed by the next swap, so it can hold back a press on that card only",
  },
  {
    file: "hooks/useLongPress.ts",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "the 500ms press timer; cancelled by a lift, a move, a pointercancel, the next press and unmount, and what it fires with is the element pressed when it was armed",
  },
  {
    file: "hooks/useChatSearch.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "the search and its older page. Both write only this hook's own results, which live in ChatArea under `key={peerId}`, so a room switch discards them; a newer search outdates both through `searchSeq`",
  },
  {
    file: "hooks/useChatDelete.tsx",
    kind: "subscribe",
    count: 1,
    verdict: "chat SSE carrying deleted_ts for deletes made elsewhere; writes only the deleted-id map, unsubscribed in the effect cleanup, and the room is this mount",
  },
  {
    file: "components/MemberActivity.tsx",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "the activity clock's re-render tick. It writes only this component's own `now` (no peer id, no thread state); the header word renders under `ChatArea`, mounted under `key={peerId}`, so a conversation switch destroys the timer, and the effect's cleanup clears it on every re-arm and on unmount",
  },
  {
    file: "components/ChatThreadLoading.tsx",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "\u{1F534} THE SPINNER'S SHOW-AFTER DELAY (T-48 fix12). It writes ONE boolean, `shown`, into this component's own state, and this component is mounted only while `useChat.initialLoading` is true \u2014 i.e. only while the pane it belongs to is still empty. Every way the wait can end unmounts it, and the effect's cleanup clears the timer on that same unmount, so the callback cannot run after the content it was covering has arrived. There is no room identity to get wrong either: it is rendered under `ChatArea`, which is mounted under `key={peerId}`, so a conversation switch destroys the timer with the component. \u26a0\ufe0f It is a DELAY, not a minimum display time \u2014 nothing here keeps the spinner up once the thread has landed",
  },
  {
    file: "components/MentionHighlight.tsx",
    kind: "Observer",
    count: 1,
    verdict:
      "the mention layer's ResizeObserver on the composer textarea. Its only write is `mirror()`: inline geometry and scrollTop on this component's OWN layer node, read from the same textarea it observes, so a late callback copies the box as it is now and cannot land on another room's draft. Disconnected in the same effect's cleanup, and the layer is rendered inside ChatArea under `key={peerId}`, so a conversation switch unmounts both",
  },
  {
    file: "components/MentionHighlight.tsx",
    kind: "addEventListener",
    count: 1,
    verdict:
      "the composer textarea's `scroll`, so the mention layer follows a reader's own scroll. Same single write as the observer beside it (`mirror()` onto this component's own layer node, from the element the listener sits on); removed in the same effect's cleanup and unmounted with ChatArea's `key={peerId}`",
  },
  {
    file: "components/ChatArea.tsx",
    kind: "Observer",
    count: 2,
    verdict:
      "(2) the search-highlight MutationObserver: it repaints the CSS highlight registry from this mount's own messages box and writes no React state; disconnected (and its highlight cleared) in the same effect's cleanup, which also runs when the query, the thread or the room changes. (1) the PURE-READ latestInView observer (T-48). It writes one boolean derived from this mount's own scroller and nothing else — no scrollTop — so a callback that lands after the screen has moved on can only re-answer a question about a room React has already discarded; disconnected in the same effect's cleanup",
  },
  {
    file: "hooks/useChat.ts",
    kind: "await",
    count: 27,
    verdict:
      "one hook instance per room (R13-3), so a commit from a room the owner has left lands in a discarded component; the generation clock is what orders the commits WITHIN a room. 🔴 17 → 23 (T-48): every one of the six thread-writing paths now goes through `lib/threadCommit`, which awaits the page's WAITING reply cards before the rows reach the view — resetToLatest / refetch / load() / loadAround each traded a bare setter for `await commit(seq, …)`, and loadOlder for `await mergeHistory(…)`. The re-signed verdict is the same one: the extra awaits widen the window a newer load can commit inside, and `commit` is where the ticket is re-asked AFTER its own await. 🔴 23 → 24 (T-48 fix12): the forward PAGER is gone and `fetchToLatest` is here instead — a loop that awaits `listChatWindow` once per 100 rows, from the jump anchor to the live tail. It is by far the longest await window in this file (79 round trips at 8,000 rows, measured) and it is also the only one that CANNOT land in the wrong place, because it commits nothing: it accumulates into a local array and hands the finished thread to `loadAround`, which makes the single ticketed commit. A load that lands inside that window is not raced by it — it is judged by `commit` in the ordinary way, once, at the end. 🔴 24 → 27: the unread-entry fetcher awaits `getFirstUnreadChat`, then `loadAroundFrom` or `resetToLatest` (and `settleFirstLoad` after the latter). Its own write is `entryUnreadId`, a state of this instance; every thread write goes through those two doors and their ticketed `commit`. After each await it asks `walkAliveRef` and stops when the owner has left, so a late lookup fetches nothing for a room that is gone",
  },
  {
    file: "hooks/useChat.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "load()'s arms; the effect's own `alive` flag, re-asked after every await",
  },
  {
    file: "hooks/useChat.ts",
    kind: "subscribe",
    count: 1,
    verdict: "the SSE delta sink; unsubscribed in the same cleanup",
  },
  {
    file: "hooks/useQuotedMessageOverlay.tsx",
    kind: "await",
    count: 1,
    verdict:
      "open(); its state dies with the room that opened it (R13-5), and `busyRef` keeps one click to one request",
  },
  {
    file: "hooks/useAttachmentStaging.ts",
    kind: "FileReader/Image handler",
    count: 2,
    verdict:
      "🔴 R9-1 lived here with ZERO guard and no `await` to hint at one. Now the commit NAMES ITS SLOT: `updateChatDraftAttachments(peer, …)` writes into the draft of the room the file was picked for, whatever is on screen and whether or not any composer is mounted. R9-1, R10-4 and R11-2 have no shape left to happen in (S12/S13/S14/S18/S19/S20)",
  },
  {
    file: "hooks/useAttachmentStaging.ts",
    kind: "subscribe",
    count: 1,
    verdict:
      "the one `subscribe` callback both `useSyncExternalStore` calls share, onto this peer's draft slice; React unsubscribes on unmount, and a per-mount caller gets `peerId === null` and subscribes to nothing at all",
  },
  {
    file: "lib/chatDraftStore.ts",
    kind: "subscribe",
    count: 1,
    verdict:
      "the per-peer draft subscription; each composer unsubscribes on unmount, and a write is delivered to whoever is showing that peer — which is the point",
  },
  {
    file: "lib/chatDraftStore.ts",
    kind: "queueMicrotask",
    count: 2,
    verdict:
      "two scope closes, each one microtask late (R16 D-2) so StrictMode's synchronous setup→cleanup→setup cannot destroy a refusal raised before the mount. The chat page's drops only the peers that had a notice AT CLOSE TIME and bails if a surface reopened the scope; a reply-card / task-box draft key's drops only THAT key, only if its notice is still the one it had at close time, and bails if a composer for that key reopened it — so neither can sweep the other's notice or a FileReader refusal landing in the gap",
  },
  {
    file: "hooks/useDraftText.ts",
    kind: "subscribe",
    count: 1,
    verdict:
      "a reply-card / task-box composer's text slice of its draft key; React unsubscribes on unmount, and a write is delivered to whoever shows that key — which is how a box remounted during an in-flight send sees the send clear (or restore) it",
  },
  {
    file: "lib/outbox.ts",
    kind: "subscribe",
    count: 2,
    verdict:
      "the per-slot outbox subscription and its `useOutgoing` hook; each surface subscribes to the slot it shows and unsubscribes on unmount, and a write notifies only that slot — a room's queued message cannot reach another room",
  },
  {
    file: "components/ReplyCardBody.tsx",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "the one-second pause of 同意 after an external answer on screen changed; it only sets this card's own mark of which version may be approved, to the version that armed it, and is cleared on unmount and when the version changes again, so it reaches neither another card nor another room",
  },
  {
    file: "components/ReplyCardBody.tsx",
    kind: "subscribe",
    count: 2,
    verdict:
      "a reply card's quoted-passage and picked-options slices of its own draft key (answer or 重新決定, minted from the card id); React unsubscribes on unmount, and the key cannot name a chat room",
  },

  // ─── Rendered by ChatArea without a key of their own — they live and die
  //     with ChatArea, which lives and dies with the conversation. ───
  {
    file: "components/ChatGalleryPanel.tsx",
    kind: ".then/.catch/.finally",
    count: 1,
    verdict:
      "gallery fetch, landed through `failedReads.land`; `alive` + deps [member.id], and the panel dies with the room",
  },
  {
    file: "components/ChatSelectionReply.tsx",
    kind: "addEventListener",
    count: 8,
    verdict:
      "selectionchange / scroll / resize re-read the live selection into the button's own state; removed on unmount, and the reply target it hands back is read from this room's DOM at click time. (4) pointerdown only notes which kind of pointer made the selection (a ref, no state). (5) the selection-mode bar's selectionchange only (re)arms its settle timer, see that row. (6-8) guardSelectionMode's click, auxclick and keydown capture listeners: an outside tap calls the host's onOutside, which clears the selection and the mount's selection state, and an action inside the selected row is swallowed (no state written); the host's effect removes all three in its cleanup, which runs when the row changes or the host unmounts",
  },
  {
    file: "components/ChatSelectionReply.tsx",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "the selection-mode bar's settle timer after a selectionchange. It writes no React state: only the thread's scrollTop, and only when the selection, re-read from the DOM when it fires, still ends inside the selected row near the bar. Cleared on every selectionchange and in the cleanup, so it never fires after the mode or the room has gone",
  },
  {
    file: "components/ChatSelectionReply.tsx",
    kind: "Observer",
    count: 2,
    verdict:
      "the selection-mode bar's ResizeObserver on itself and the selected row, and its MutationObserver on the thread that acts only when the selected row's place in the list moved. Neither writes React state: the room the bar covers (a CSS variable on the thread's parent pane) and, only while that row is under the bar and its top is still below the thread's top (never upwards), the thread's scrollTop (the thread handed in as `root`), both re-measured from the DOM as it is now. The bar is mounted only while that one message is in selection mode, so leaving the mode or the room disconnects both and removes the variable in the same cleanup",
  },
  {
    file: "components/IdChips.tsx",
    kind: "await",
    count: 1,
    verdict:
      "the copy under a click on an id chip; it copies the chip's own value, captured at render, and the only write after it is that chip's own copied flag, which a discarded mount drops",
  },
  {
    file: "components/IdChips.tsx",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict: "the 1.6s copied flash on the same chip; cleared on unmount, carries no room's data",
  },
  {
    file: "hooks/useDueSoonLeadMinutes.ts",
    kind: ".then/.catch/.finally",
    count: 1,
    verdict:
      "the workspace's due-soon lead read for a chat card's task box, landed through `failedReads.land`; `alive` guards the write and the value is the workspace's, the same in every room",
  },
  {
    file: "hooks/useDueSoonLeadMinutes.ts",
    kind: "subscribe",
    count: 1,
    verdict: "task deltas that name no task re-read the lead; unsubscribed in the effect cleanup",
  },
  {
    file: "components/ChatGalleryPanel.tsx",
    kind: "addEventListener",
    count: 1,
    verdict: "Escape layer; removed on unmount",
  },
  {
    file: "components/ChatGalleryPanel.tsx",
    kind: "subscribe",
    count: 1,
    verdict: "gallery SSE; unsubscribed on unmount",
  },
  {
    file: "components/Avatar.tsx",
    kind: "JSX onLoad/onError",
    count: 1,
    verdict:
      "<img onError>; records the URL that failed, which can never match another avatar, and the [personal, theme] effect clears it",
  },
  {
    file: "components/Avatar.tsx",
    kind: ".then/.catch/.finally",
    count: 1,
    verdict:
      "first-frame conversion for the selected image; the effect's `live` latch drops a landing after the URL or the Animation setting changed, and the frame is stored with the URL it belongs to, so it is only shown for that URL",
  },
  {
    file: "components/Avatar.tsx",
    kind: "addEventListener",
    count: 1,
    verdict:
      "(hover: none) media-query change; it only decides whether stills are wanted on this device, removed by the effect cleanup",
  },
  {
    file: "lib/stillCanvas.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "a canvas still is written only while the theme's watcher is live (`live` latch, cleared on cancel); the cache's catch turns a failure into null. Neither touches a conversation",
  },
  {
    file: "lib/stillCanvas.ts",
    kind: "addEventListener",
    count: 1,
    verdict: "(hover: none) change for the canvas still; removed on cancel",
  },
  {
    file: "lib/stillCanvas.ts",
    kind: "await",
    count: 5,
    verdict:
      "fetch, decode and re-encode of one image into a blob URL; the result is the image's own first frame, keyed by that image's URL, never a room's value",
  },
  {
    file: "lib/stillCanvas.ts",
    kind: "other async primitive",
    count: 1,
    verdict: "Promise around canvas.toBlob inside the same conversion",
  },
  // ⚠️ WHO UNMOUNTS THIS OVERLAY — four mount points, two owners, and the
  // eleventh review caught this line claiming one of them for all four (R11-10).
  // `ChatArea` mounts it three times from `mdPreview`; `AttachmentStrip` mounts
  // it a fourth time from its own `preview`, and a strip is not inside a
  // conversation at all — two of its three call sites are a reply card and the
  // task-artifacts popover. That one is bounded instead by the list it renders:
  // the preview is looked up in `attachments` every render, so it cannot survive
  // the list it was opened from (R11-1).
  {
    file: "components/MarkdownPreviewOverlay.tsx",
    kind: ".then/.catch/.finally",
    count: 3,
    verdict:
      "blob fetch; writes only this overlay's own state, and the overlay dies with whatever opened it",
  },
  {
    file: "components/ContentView.tsx",
    kind: ".then/.catch/.finally",
    count: 1,
    verdict:
      "YAML syntax check; writes only this view's own verdict state, guarded by a `live` flag reset whenever the text changes, and the verdict is read back only for the exact text it was computed on",
  },
  {
    file: "components/ContentView.tsx",
    kind: "JSX onLoad/onError",
    count: 1,
    verdict:
      "<video onError>; writes only this view's own unplayable flag, which the effect keyed on the video's address clears, and the view unmounts with whatever opened it",
  },
  {
    file: "components/ContentView.tsx",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "the 90s wait of a video that ran out of data; writes only this view's own unplayable flag, and is cleared when the video plays or pauses and in the cleanup of the effect keyed on the video's address, which also runs on unmount",
  },
  {
    file: "lib/formatContent.ts",
    kind: "await",
    count: 1,
    verdict: "loads the YAML parser chunk; commits nothing, it only returns the verdict to its caller",
  },
  {
    file: "hooks/useShareHref.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "share-link mint; writes only the calling surface's own link state, guarded by an `alive` flag reset whenever the attachment id changes",
  },
  {
    file: "components/MarkdownPreviewOverlay.tsx",
    kind: "addEventListener",
    count: 15,
    verdict:
      "keydown pager, wheel/touch/gesture zoom, resize, pointermove, document scroll pin (window scroll/resize); all removed on unmount, and the overlay unmounts with whatever opened it",
  },
  {
    file: "lib/unsavedInput.ts",
    kind: "addEventListener",
    count: 1,
    verdict:
      "document focusin that records a field's text when it gains focus; removed by the stop() its caller holds, and writes only that tracker's own map",
  },
  {
    file: "components/DocComments.tsx",
    kind: "await",
    count: 3,
    verdict:
      "comment send (the page source it reads to place page selections, then the message); the draft it clears is keyed by attachment id, and the rest writes only the panel's own state, which is keyed by that id too, or closes the overlay it lives in",
  },
  {
    file: "components/DocComments.tsx",
    kind: "addEventListener",
    count: 5,
    verdict:
      "selection tracking, image picks on the document root and the bubble re-measure on resize; removed on unmount, and the panel unmounts with its overlay",
  },
  {
    file: "components/DocComments.tsx",
    kind: "Observer",
    count: 1,
    verdict:
      "bubble re-measure when the document reflows; writes only the panel's own bubble positions, read from the root it observes, and is disconnected in the same effect's cleanup",
  },
  {
    file: "components/DocComments.tsx",
    kind: "setTimeout/setInterval",
    count: 2,
    verdict:
      "end of the 1.5s flash on a listed comment or a document passage; clear only the panel's own state or a mark it set, and are cleared in the effect's cleanup",
  },
  {
    file: "lib/docCommentFrame.ts",
    kind: "addEventListener",
    count: 1,
    verdict:
      "an HTML page's postMessage; only messages from the iframe mounted now count (a new attachment's page gets a new iframe), they write only the overlay's or its comment panel's own state, and the listener is removed on unmount",
  },
  {
    file: "components/MarkdownPreviewOverlay.tsx",
    kind: "JSX onLoad/onError",
    count: 1,
    verdict: "<img onLoad> sizing; writes only this overlay's own layout",
  },
  // ⚠️ READ THIS BEFORE TRUSTING ANY VERDICT HERE. The five rows above used to
  // point at an exemption reading: `.md-preview` is `position: fixed; inset: 0`
  // with a backdrop, so while it is open nothing can change the peer. It was
  // careful, explicit about its own assumptions, and WRONG — the site routes on
  // the hash, so back/forward changed the peer under the open overlay, and this
  // census had nothing to say about it because a verdict is a human's claim.
  // That has now cost one live bug, so it is a demonstrated limit rather than a
  // theoretical one.

  // ─── The comparison screen, reached from that same overlay (T-59). Both files
  //     enter this walk through `MarkdownPreviewOverlay`, which ChatArea mounts
  //     three times from `mdPreview` — so the exemption the ⚠️ note above
  //     demolishes (a fixed overlay means the peer cannot change) is NOT
  //     available to them either, and neither verdict below leans on it. What
  //     they lean on instead is that a comparison is addressed by `params`, not
  //     by a conversation: the same link opened from any room reads the same
  //     pair, so there is no room's value here for a late commit to carry
  //     across. ───
  {
    file: "components/DiffScreen.tsx",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "the one `GET /api/diff` read's two arms. The screen CAN move on inside it — the hash route can change the peer under the open overlay — and what stops the write landing wrong is the effect's own `alive` flag, set false by the cleanup and re-asked at the top of BOTH arms (the `.catch` also logs unconditionally, which writes nothing). The deps are the five address fields, so a re-addressed comparison tears the old read down rather than racing it, and the only state either arm writes is this mount's own `pair`/`failed`, derived from those deps and from nothing about the conversation",
  },
  {
    file: "components/ShareLinkButton.tsx",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "the mint started when the share dialog opens (and its swallowed rejection). The `mint` closure was captured from the host when the dialog mounted, so a late resolve can only carry the link for the file or comparison the reader clicked share on; both arms write only this dialog's own `link`/`error`, guarded by its `alive` ref, and the overlay keys the button by attachment id so paging to another file unmounts the dialog rather than reusing it",
  },
  {
    file: "components/ShareLinkButton.tsx",
    kind: "await",
    count: 2,
    verdict:
      "copy: wait for that same mint when it has not landed yet, then `clipboard.writeText`. Same subject as the row above (the clicked file or comparison, never a room's value); writes only `copied`/`error`, guarded by `alive`",
  },

  // ─── Global / conversation-independent ───
  {
    file: "components/ChatGroupPanel.tsx",
    kind: "addEventListener",
    count: 5,
    verdict:
      "in the walk only because ReplyCardBody imports `OutsourceTaskLine` from OutsourcePanel, which imports this file; ChatArea never renders the group menus or dialogs that own these. All five are the office chat list's own menu/sheet plumbing: the one-shot capture click/pointerdown pair that swallows the click after an outside press, the visualViewport resize/scroll that sizes a phone sheet, and the outside-press pointerdown that closes a menu. They only close or size that menu, read no server data, carry no conversation's value, and are removed by their own cleanup (the swallow pair by its next press)",
  },
  {
    file: "components/HintBubble.tsx",
    kind: "addEventListener",
    count: 2,
    verdict:
      "scroll + resize while a hint is shown; both only close the one hint on screen, carry no conversation's value, and are removed by the effect cleanup when the hint closes or its host unmounts",
  },
  {
    file: "components/InstantHint.tsx",
    kind: "addEventListener",
    count: 1,
    verdict:
      "the capture-phase document click while a hint is shown (Escape goes through useEscapeLayer); it only closes this mount's own hint, carries no conversation's value, and is removed by the effect cleanup when the hint closes or the host unmounts",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    kind: ".then/.catch/.finally",
    count: 9,
    verdict:
      "the shared channel-status read, the re-read queued behind any read in flight (after this browser joins, or for a caller that needs a fresh answer), and this browser presenting its key again when a new station's enforce mode is pending: writes only module state (the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place)",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    kind: "addEventListener",
    count: 2,
    verdict:
      "this browser's join-finished event and the page's visibilitychange (pauses the poll while hidden, resumes it on return), both added by the first subscriber and removed with the last; they only re-read the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "the 30 s poll of the shared channel status, started by the first subscriber, stopped while the page is hidden and cleared with the last; the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    kind: "subscribe",
    count: 1,
    verdict:
      "useSyncExternalStore subscription to the shared channel status; the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/sharedServerSettings.ts",
    kind: "addEventListener",
    count: 2,
    verdict: "storage + auth invalidation; global, not per conversation",
  },
  {
    file: "hooks/useIsMobile.ts",
    kind: "addEventListener",
    count: 1,
    verdict: "matchMedia breakpoint; global",
  },
  {
    file: "hooks/useWindowActive.ts",
    kind: "addEventListener",
    count: 3,
    verdict: "focus/blur/visibility; global",
  },
  {
    file: "hooks/useNowSeconds.ts",
    kind: "setTimeout/setInterval",
    count: 2,
    verdict:
      "the local-midnight re-render and the caller's optional wake-at re-render; each only bumps this mount's own counter so the next render re-reads the clock, reads no server data and carries no conversation's value, and is cleared on unmount (the wake-at timer also when wakeAt changes)",
  },
  {
    file: "hooks/useReplyCards.tsx",
    kind: ".then/.catch/.finally",
    count: 9,
    verdict:
      "the 請示卡 waiting/handled lists; mounted once app-wide (AuthGate) and read through a provider, so a landing writes the one global snapshot, never one room's value into another. The chat surface only reads it (the inline tag's 已延後). Refetches commit only while their generation ticket is the latest (waitingGenRef/handledGenRef); the initial-load landing is gated by `alive`. Two only swallow the rejection of those same refetches when a return to the page sends them again, and two that of the re-read after an external card's write",
  },
  {
    file: "hooks/useReplyCards.tsx",
    kind: "await",
    count: 14,
    verdict:
      "the same global lists: the refetches' awaits land behind their generation tickets, and the owner-write awaits adopt the server's receipt by card id (held until a snapshot agrees; those that leave the card waiting, and the end of a link, are followed by a new read instead), so nothing written belongs to a conversation",
  },
  {
    file: "hooks/useReplyCards.tsx",
    kind: "setTimeout/setInterval",
    count: 2,
    verdict:
      "the snooze-return re-split (bumps the provider's own clock) and the count's next-change refetch; both global, cleared when their deps change or on unmount",
  },
  {
    file: "hooks/useReplyCards.tsx",
    kind: "subscribe",
    count: 1,
    verdict:
      "re-reads the lists on reply_card / task deltas; global, the callback only starts a generation-guarded read, and the unsubscribe runs on unmount",
  },
  {
    file: "hooks/useKeyedSuggestedReplies.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "the owner's keyed 建議回覆 maps (chat: by member id; task manuals: by type key); each is mounted once in App and read through a provider, so a landing writes that one global map, never one room's value into another. The read lands only if it is the newest op (opRef/latestReadRef/lastWriteRef); the PUT landing advances its own queue and, on failure, puts back only that key's last acknowledged list (unless a newer edit for that key is queued). `aliveRef` stops setState after unmount",
  },
  {
    file: "hooks/useKeyedSuggestedReplies.ts",
    kind: "subscribe",
    count: 1,
    verdict:
      "re-reads on its source's delta (`chat_suggested_reply`, `task_manual_suggested_reply`); global, not per conversation, and the callback only starts a read. The unsubscribe runs on unmount.",
  },
  {
    file: "components/ReminderList.tsx",
    kind: "await",
    count: 2,
    verdict:
      "a form's save, and the delete behind its confirm box; each commits only its own busy / error state and closes itself. The write names its reminder id, or the target captured when the form was submitted, and both die with the room or the task card",
  },
  {
    file: "hooks/useReminders.tsx",
    kind: ".then/.catch/.finally",
    count: 1,
    verdict:
      "after a write, `.then` only starts a read. The read lands through `freshRead` with `alive`, in an effect keyed by the filter; the office keys the scope by member, so one member's rows never show in another's room",
  },
  {
    file: "hooks/useReminders.tsx",
    kind: "subscribe",
    count: 1,
    verdict: "re-reads its filter's reminders on a `reminder` delta; the callback only starts a read. The unsubscribe runs when the filter changes or the view goes",
  },
  {
    file: "hooks/useOwnerName.tsx",
    kind: ".then/.catch/.finally",
    count: 4,
    verdict: "the owner's own nickname; global, one provider",
  },
  {
    file: "hooks/useSuggestedReplies.ts",
    kind: "subscribe",
    count: 1,
    verdict:
      "useSuggestedRepliesChat re-reads on a `settings` delta; global, not per conversation, and the callback only starts a read. The unsubscribe runs on unmount.",
  },
  {
    file: "hooks/useSuggestedReplies.ts",
    kind: ".then/.catch/.finally",
    count: 3,
    verdict:
      "the owner's 建議回覆; global, not per conversation. FOUR lists (請示卡 / 任務 / 傳承 / 聊天室) behind ONE loader: the hook picks by a constant argument fixed at the call site, so a landing writes the same value a new mount would write, whichever box it belongs to. useSuggestedRepliesChat has its own landing (`failedReads.land`), which also takes the re-read it starts on a `settings` delta; what lands is still the one global list, so it cannot carry one room's value into another. The `alive` latches keep React quiet about a setState after unmount",
  },
  {
    file: "hooks/unlistedMembers.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "the one read per member who is off the roster, into a module cache keyed by member id. An id names the same member in every room, so a late landing writes what a fresh mount would write anyway; one from a previous session is dropped (`session`), and one sent before the member left the list does not replace the marked row (`outdated`)",
  },
  {
    file: "hooks/unlistedMembers.ts",
    kind: "addEventListener",
    count: 2,
    verdict:
      "sign-in and session expiry, for the life of the page: both only forget that cache",
  },
  {
    file: "hooks/sharedRoster.ts",
    kind: "await",
    count: 1,
    verdict:
      "readRow: one member's row into the one shared roster, by member id. A landing from a previous session is dropped (`mine !== order`), and `order` keeps a newer row over an older answer",
  },
  {
    file: "hooks/sharedRoster.ts",
    kind: "subscribe",
    count: 1,
    verdict:
      "the shared roster's one SSE sink, held for the signed-in session rather than by any room; it only marks what changed and starts reads whose answers are ordered",
  },
  {
    file: "hooks/sessionStore.ts",
    kind: "addEventListener",
    count: 3,
    verdict:
      "sign-in, session expiry and sign-out, for the life of the page: each only drops the session's shared values (sign-in also re-reads them for the mounted views)",
  },
  {
    file: "lib/deltaSink.ts",
    kind: "queueMicrotask",
    count: 1,
    verdict:
      "one coalescing decision per burst; the sink is torn down with its subscription",
  },
  {
    file: "lib/escapeLayers.ts",
    kind: "addEventListener",
    count: 1,
    verdict: "the shared Escape stack; layers deregister on unmount",
  },
  {
    file: "lib/hashRoute.ts",
    kind: "addEventListener",
    count: 2,
    verdict:
      "hashchange and popstate; they are the thing that CHANGES the conversation, not something that outlives one (popstate only unpins the route)",
  },
  {
    file: "lib/hashRoute.ts",
    kind: "setTimeout/setInterval",
    count: 1,
    verdict:
      "the fallback that unpins the route if a refused walk-back never lands; it touches only the URL bookkeeping, never a room's state",
  },
  {
    file: "lib/hashRoute.ts",
    kind: "subscribe",
    count: 1,
    verdict: "route subscribers; same",
  },
  {
    file: "lib/clipboard.ts",
    kind: "await",
    count: 4,
    verdict:
      "`copyText` / `copyPendingText` resolve a boolean to their caller and commit nothing themselves; the caller is registered here (ChatMessageCopyButton)",
  },
  {
    file: "lib/clipboard.ts",
    kind: ".then/.catch/.finally",
    count: 1,
    verdict: "turns the pending text into the Blob the ClipboardItem waits for; commits nothing",
  },
  {
    file: "lib/shareLink.ts",
    kind: "await",
    count: 2,
    verdict:
      "`attachmentShareLinkUrl` and `diffShareLinkUrl` each await the server's mint and absolutize it; both RETURN or throw, hold no React state or module table, so a resolve after the screen moved on can only hand a value back to a caller that is itself registered here (useShareHref, ShareLinkButton)",
  },
  {
    file: "lib/failedReads.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "the first notes whether a read failed, per watch; it commits no data, and a watch whose view is gone records nothing (`stopped`). The second (`land`) hands an answer to its caller's own callback only when no later read of the same watch has answered; whether the screen moved on is that callback's question (`alive`, or the keyed mount), answered in the caller's row",
  },
  {
    file: "lib/freshRead.ts",
    kind: ".then/.catch/.finally",
    count: 3,
    verdict:
      "the one read loop behind the roster and the open-task counts; both are global, not per conversation. An answer from a previous session is dropped (`epoch`), and one older than the answer already held is not handed on (`order > landed`). Another only passes the request's outcome to that same landing. The third starts the limit on an unanswered request once it may be sent; it commits nothing, and starts nothing for a request already answered (`settled`)",
  },
  {
    file: "lib/freshRead.ts",
    kind: "setTimeout/setInterval",
    count: 2,
    verdict:
      "one sends the read that spaced changes waited for, and commits nothing itself; `reset` clears it with the session. The other is the limit on one unanswered request: it sends that read again or reports it failed, does nothing for a previous session (`epoch`) or a request already superseded, and is cleared by the answer",
  },
  {
    file: "lib/sharedSnapshot.ts",
    kind: ".then/.catch/.finally",
    count: 2,
    verdict:
      "single-flight settings snapshot; global generation, not per conversation. The second is the microtask a refresh waits for, which commits nothing",
  },
];

/** MODULE-LEVEL MUTABLE STATE, across the whole walk (T-48, R14-3.1 / R16 D-3).
 *
 * A module-level table outlives every mount, so it is the one place a value can
 * still cross from one conversation into another now that `key={peerId}` takes
 * the component state with the room. Each row says WHAT KEYS IT — and "keyed by
 * peer" is the only answer that makes a per-conversation table safe. The
 * deleted `liveComposers` (a second peer-keyed table, in `ChatArea.tsx`, not in
 * the store) is the shape this exists to catch coming back — under any NAME, and
 * in any file the chat surface imports.
 *
 * 🔴 "UNDER ANY NAME" IS THE TRUE HALF; "IN ANY SHAPE" WAS NEVER CLAIMED AND
 * MUST NOT BE READ IN (R17 A-7). Renaming and moving are closed: the rule is
 * about declarations and write-throughs, not about spellings. The SHAPE of the
 * declaration is a different axis and it has a ceiling, written out on
 * scanModuleState. This sentence used to run the two together, and sixty lines
 * below it the ceiling contradicted it — two sentences in one file disagreeing
 * about the same guarantee, with the confident one on top.
 *
 * WHAT COUNTS AS STATE is decided by the AST, not by a line pattern — see
 * `scanModuleState` for the three clauses and, more importantly, for the shapes
 * that still get past them. The regex this replaced was anchored on
 * `(\s*)\s*;?\s*$`, so an end-of-line comment walked through the exact shape
 * the census advertised catching, and array/object literals were not in its
 * grammar at all — which is why `escapeLayers.ts`'s `layers` sat in the walk,
 * beside a registered sibling, unseen.
 *
 * 🔴 THE POPULATION INCLUDES `src/api` (R16 D-3). It did not, by inheritance
 * from the async census's exclusion — and that exclusion's stated reason is
 * about await COUNTS, which says nothing about whether one room's value can
 * reach another. The eight rows below from `api/http.ts` are the answer to
 * that: the SSE transport is exactly where a per-room cache would be put. */
const MODULE_STATE = [
  {
    file: "lib/cardToggle.ts",
    name: "pressedOn",
    verdict:
      "the element the mouse last went down on, whatever the room; keyed by nothing because there is one mouse, and the next press replaces it before a click can read it",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "presentedAt",
    verdict:
      "when this browser last presented its key again for a pending enforce mode, whether that was refused, and whether it is in flight; keyed by the station, not by any conversation, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "presentRefused",
    verdict:
      "when this browser last presented its key again for a pending enforce mode, whether that was refused, and whether it is in flight; keyed by the station, not by any conversation, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "presenting",
    verdict:
      "when this browser last presented its key again for a pending enforce mode, whether that was refused, and whether it is in flight; keyed by the station, not by any conversation, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "current",
    verdict:
      "the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "failed",
    verdict:
      "the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "inflight",
    verdict:
      "the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "listeners",
    verdict:
      "the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "subscribers",
    verdict:
      "the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "lastReadAt",
    verdict:
      "when the station-wide encrypted-channel status was last asked for, so a return to the page reads it only if a poll fell due; keyed by the station, not by any conversation, so a room switch cannot land it in the wrong place",
  },
  {
    file: "hooks/useChannelStatus.tsx",
    name: "timer",
    verdict:
      "the station-wide encrypted-channel status (enforce, joined machines, members on the old connection), one read for the whole app; it is no conversation's value, so a room switch cannot land it in the wrong place",
  },
  {
    file: "lib/unsavedInput.ts",
    name: "unsavedWork",
    verdict:
      "the unsaved-work checks pages register so a reload for a newer build or for the encrypted channel waits; app-wide, added and removed by the page that holds the work, carries no conversation's value",
  },
  {
    file: "lib/unsavedInput.ts",
    name: "pageTextFieldEdited",
    verdict:
      "the page-wide text-field tracker's question, set while the build-update banner is mounted; app-wide, answers only whether some field was edited and carries no conversation's value",
  },
  {
    file: "lib/stillCanvas.ts",
    name: "stills",
    verdict:
      "image URL → its first-frame blob URL (or null); an image's first frame is the same in every room, so a value read in another room is the right one",
  },
  {
    file: "lib/hashRoute.ts",
    name: "navigationGuard",
    verdict:
      "the one unsaved-work guard asked before the URL route changes, or null; installed and removed by the page that holds the unsaved work, carries no conversation's value",
  },
  {
    file: "lib/hashRoute.ts",
    name: "acceptedHash",
    verdict:
      "the last hash the navigation guard let through, so a refused change can be put back; it is the URL itself, app-wide, not any room's value",
  },
  {
    file: "lib/hashRoute.ts",
    name: "acceptedIdx",
    verdict:
      "the history-entry index of the URL the navigation guard last let through, used to step a refused Back/Forward back with history.go(); it describes the browser history, not any room",
  },
  {
    file: "lib/hashRoute.ts",
    name: "restoreTimer",
    verdict:
      "the fallback timer that unpins the route if a walk-back never lands; one app-wide timer about the URL, no room's value",
  },
  {
    file: "lib/hashRoute.ts",
    name: "restoring",
    verdict:
      "true only while a refused Back/Forward is being walked back, so the route reads the accepted hash in that gap; describes the URL, not any room",
  },
  {
    file: "lib/hashRoute.ts",
    name: "acceptedLength",
    verdict:
      "history.length when the accepted entry was taken, to tell a typed new hash from an old entry reached by Back; app-wide history bookkeeping, no room's value",
  },
  {
    file: "lib/hashRoute.ts",
    name: "listeners",
    verdict:
      "the route subscribers behind the one hashchange listener; each removes itself on unmount, and only the URL is handed to them",
  },
  {
    file: "api/client.ts",
    name: "writesInFlight",
    verdict:
      "the app-wide set of sent, unanswered write requests, read only as a count to hold off an automatic page reload; each request removes itself when answered or failed, and no room's value is stored here",
  },
  {
    file: "api/client.ts",
    name: "sentThroughWorker",
    verdict:
      "the app-wide weak set of requests sent while the channel's worker carried the page, read only when that same request's answer arrives to decide whether the worker still carries the page; it holds no conversation's value, and a request drops out with the request itself",
  },
  {
    file: "api/client.ts",
    name: "credentialSwap",
    verdict:
      "the one request in flight that may replace the session's owner token (turning enforce mode on), or null; app-wide, read only to decide whether a 401 for the old token signs out. It holds no conversation's value, and it clears itself when that request settles",
  },
  {
    file: "lib/escapeLayers.ts",
    name: "watchers",
    verdict:
      "callbacks told about every Escape without taking it, keyed by nothing: the app-wide hint layer registers its own close while a hint shows and removes it when the hint goes. No conversation's value is stored here",
  },
  {
    file: "components/HintBubble.tsx",
    name: "closeOpenHint",
    verdict:
      "the close callback of the one hint on screen, or null; keyed by nothing because at most one hint shows app-wide. It carries no conversation's value — calling it only closes that mount's own hint — and the mount clears it when its hint closes or it unmounts",
  },
  {
    file: "api/http.ts",
    name: "sseSubscribers",
    verdict:
      "the set of delta sinks on the ONE app-wide EventSource; a subscriber is a callback that its own hook removes on unmount, and no room's data is stored here — only who to hand a delta to",
  },
  {
    file: "api/http.ts",
    name: "sseSource",
    verdict:
      "the single live EventSource, or null; a connection is not per conversation and holds no room's value",
  },
  {
    file: "api/http.ts",
    name: "sseLastResyncAt",
    verdict:
      "when the last resync of that connection ran; a timestamp, no room's value",
  },
  {
    file: "api/http.ts",
    name: "ssePageLeft",
    verdict:
      "whether the page was left since the last return; about the window, not any room",
  },
  {
    file: "api/http.ts",
    name: "sseReturnListening",
    verdict:
      "whether the page-return listeners are attached; global",
  },
  {
    file: "api/http.ts",
    name: "sseState",
    verdict:
      "the connection's own state machine (idle/connecting/open/…); describes the socket, not any room",
  },
  {
    file: "api/http.ts",
    name: "sseStateSubscribers",
    verdict:
      "repaint callbacks for that connection banner; each unsubscribes on unmount, and the value delivered is the socket's state",
  },
  {
    file: "api/http.ts",
    name: "sseRetryTimer",
    verdict:
      "the reconnect backoff timer handle; one connection, one timer, no room in it",
  },
  {
    file: "api/http.ts",
    name: "sseRetryAttempt",
    verdict:
      "the backoff index for that timer; a counter, not a value any room can read back",
  },
  {
    file: "api/http.ts",
    name: "sseGapPending",
    verdict:
      "one boolean saying a resync is owed after a silence the page was hidden for; it triggers a refetch in every mounted hook rather than carrying data itself",
  },
  {
    file: "api/http.ts",
    name: "sseLastDataAt",
    verdict:
      "when that one connection last delivered anything; a liveness timestamp for the socket, no room's value",
  },
  {
    file: "api/http.ts",
    name: "sseStallTimer",
    verdict:
      "the stall watchdog's interval handle; one connection, one timer, no room in it",
  },
  {
    file: "api/errorCodes.ts",
    name: "ERROR_CODE_VOCABULARY",
    verdict:
      "the closed error-code vocabulary, built once from the checked-in spec JSON and only ever asked `.has(…)`; a lookup table, identical for every room",
  },
  {
    file: "hooks/useAttachmentStaging.ts",
    name: "pendingAttachmentSeq",
    verdict:
      "a monotonic key mint for staged rows; carries no per-conversation meaning and is never read back",
  },
  {
    file: "hooks/useAttachmentStaging.ts",
    name: "NO_ROWS",
    verdict:
      "the one empty list handed to a caller with no peer, so `useSyncExternalStore` sees a stable snapshot; never written to, and a peerless composer has no room to leak into",
  },
  {
    file: "hooks/unlistedMembers.ts",
    name: "cache",
    verdict:
      "keyed by member id, which names one member in every room alike; forgotten with the session",
  },
  {
    file: "hooks/unlistedMembers.ts",
    name: "outdated",
    verdict:
      "the same ids, marked to be read again; not per conversation",
  },
  {
    file: "hooks/unlistedMembers.ts",
    name: "retryAfterNextList",
    verdict:
      "the same ids, whose re-read failed; not per conversation",
  },
  {
    file: "hooks/unlistedMembers.ts",
    name: "inflight",
    verdict:
      "the same ids, de-duplicating requests; not per conversation",
  },
  {
    file: "hooks/unlistedMembers.ts",
    name: "failedReads",
    verdict:
      "the same ids, each with the watch over its read; it holds no row",
  },
  {
    file: "hooks/unlistedMembers.ts",
    name: "listeners",
    verdict:
      "repaint callbacks for that cache, by id; each unsubscribes on unmount",
  },
  {
    file: "hooks/unlistedMembers.ts",
    name: "session",
    verdict:
      "a counter that retires reads of a previous session",
  },
  {
    file: "hooks/sharedRoster.ts",
    name: "order",
    verdict:
      "the read order of the one shared roster, by member id; replaced with the session",
  },
  {
    file: "hooks/sharedRoster.ts",
    name: "workersOf",
    verdict:
      "a WeakMap from a roster array to its sorted outsource rows; derived, and the same in every room",
  },
  {
    file: "components/Markdown.tsx",
    name: "BARE_URL_RE",
    verdict:
      "🔴 A `g`-FLAGGED REGEX, so it really does carry mutable state across calls — `lastIndex` — and that is why it is here rather than filed as a constant (clause 2 sees it: `BARE_URL_RE.lastIndex = 0`). What keys it: NOTHING, and it needs no key, because the value it can carry between calls is an offset into a string, not a room's content — there is no conversation in a scan cursor, and the pattern itself is the same in every room. Nor can the offset survive one call: `autolinkBareUrls` is its ONE reader (measured: `BARE_URL_RE` appears in no other file and in no other function) and it resets `lastIndex = 0` as its first statement, so a residue left by an earlier scan — or by a `return`/throw out of the middle of the loop — is overwritten before the next `exec`. The scan is synchronous and non-reentrant: the loop body calls only `trimUrlTail` (pure) and `createElement`, never back into itself, so no second string can interleave with a first",
  },
  {
    file: "lib/outbox.ts",
    name: "slots",
    verdict:
      "keyed by SLOT — a chat PEER id, or a reply-card / task-box / 傳承 draft key that no peer id can equal; survives a room switch on purpose, because a sent message is the owner's until the server has it",
  },
  {
    file: "lib/outbox.ts",
    name: "listeners",
    verdict: "keyed by SLOT; a write notifies only that slot's subscribers",
  },
  {
    file: "lib/outbox.ts",
    name: "seq",
    verdict: "the client id counter for queued messages; a counter, carrying no room",
  },
  {
    file: "lib/chatDraftStore.ts",
    name: "drafts",
    verdict:
      "keyed by PEER — the one table that survives a room switch on purpose, because a draft is what the owner has composed and not yet sent",
  },
  {
    file: "lib/chatDraftStore.ts",
    name: "attachErrors",
    verdict:
      "keyed by PEER, and dropped when the last chat surface closes its scope (R14-2.1 / R16 D-2) so a refusal cannot outlive the surface that raised it",
  },
  {
    file: "lib/chatDraftStore.ts",
    name: "listeners",
    verdict: "keyed by PEER; a write notifies only that room's subscribers",
  },
  {
    file: "lib/chatDraftStore.ts",
    name: "attachErrorScopes",
    verdict:
      "how many chat surfaces hold the notice scope open (R16 D-2); a count, so no room's value can be stashed in it — the peers a close will drop live in that close's own closure",
  },
  {
    file: "lib/chatDraftStore.ts",
    name: "draftErrorScopes",
    verdict:
      "keyed by DRAFT KEY (a reply-card or task-box key, never a chat peer id): how many composers hold that key's notice scope open, so a close drops only that key's notice and only when the last composer for it is gone",
  },
  {
    file: "lib/chatDraftStore.ts",
    name: "scopeEpoch",
    verdict:
      "which scope-close a deferred sweep belongs to, so StrictMode's synchronous remount cancels the sweep its own fake cleanup queued (R16 D-2); a counter, carrying no peer",
  },
  {
    file: "lib/escapeLayers.ts",
    name: "layers",
    verdict:
      "🔴 REGISTERED BY R16 D-3, having been in the walk and invisible to the regex census the whole time. The Esc stack: one entry per dismissible surface, pushed by that surface's effect and spliced out by the same effect's cleanup. Not keyed at all and deliberately so — the owner of a key press is decided by DOM CONTAINMENT at dispatch time, not by any id — and it holds callbacks, never a room's data, so a stale entry is impossible rather than merely unlikely (a forced unmount still runs the cleanup, which is the only release path)",
  },
  {
    file: "lib/escapeLayers.ts",
    name: "listening",
    verdict:
      "one boolean saying whether the shared keydown listener is attached; layers deregister on unmount",
  },
  {
    file: "api/firstStreamOpen.ts",
    name: "state",
    verdict:
      "where the session's one event stream stands; connection-wide, names no room",
  },
  {
    file: "api/firstStreamOpen.ts",
    name: "mayHaveMissed",
    verdict:
      "whether the next open re-reads everything; connection-wide, and a needless true costs one round of requests",
  },
  {
    file: "api/firstStreamOpen.ts",
    name: "released",
    verdict:
      "resolvers of reads held while the first stream opens; each lets its own request go and carries no data",
  },
  {
    file: "api/firstStreamOpen.ts",
    name: "limit",
    verdict:
      "the one timer bounding that hold; cleared on every change of `state` away from opening",
  },
  {
    file: "lib/failedReads.ts",
    name: "owed",
    verdict:
      "callbacks that send a failed read again; each belongs to one mounted view and is removed when it stops, and no data is stored here",
  },
  {
    file: "lib/sharedSnapshot.ts",
    name: "registry",
    verdict:
      "the set of global settings snapshots to reset on auth change; global by definition, not per conversation",
  },
  {
    file: "lib/themeBundleCore.ts",
    name: "THEME_TOKEN_SET",
    verdict:
      "a closed allowlist built once from the generated THEME_COLOR_TOKENS and only ever asked `.has(…)`; a lookup table, identical for every room",
  },
  {
    file: "lib/themeBundleCore.ts",
    name: "THEME_FONT_TOKEN_SET",
    verdict:
      "the same, over THEME_FONT_TOKENS; read-only membership, no room in it",
  },
  {
    file: "lib/themeBundleCore.ts",
    name: "RESERVED_THEME_IDS",
    verdict:
      "the built-in and seasonal theme ids, fixed at build time and only ever asked `.includes(…)`; read-only, no room in it",
  },
  {
    file: "lib/themeBundleCore.ts",
    name: "PICKER_BUILTIN_THEMES",
    verdict:
      "the built-in theme ids and name keys, fixed at build time and only read for the pickers; read-only, no room in it",
  },
  {
    file: "lib/themeBundleCore.ts",
    name: "SAFE_FONT_STACK_SET",
    verdict:
      "the same, over SAFE_FONT_FAMILIES' stacks; the font-injection allowlist, read-only",
  },
  {
    file: "lib/themeWording.ts",
    name: "MESSAGE_KEY_SET",
    verdict:
      "a closed allowlist built once from the generated MESSAGE_KEYS and only ever asked `.has(…)`; a lookup table, identical for every room",
  },
];

/** THE ONE FILE THAT MAY HOLD THE THREAD (T-48).
 *
 * 🔴 WHY IT IS A LINT AND NOT A COMMENT. The chat thread's reply cards are
 * fetched separately from and later than its messages, so a WAITING card above a
 * scroll target grows after the fact and pushes the target down (measured +254px
 * at 1280 wide; NOT 0 at 390 — that half of this sentence was wrong until
 * 2026-09-04: visual-guards/chat-jump-card-shift.ct.spec.tsx measures +200px
 * there and 08_unread_jump +215.78px in the browser. Only a card ABOVE THE FOLD
 * is absorbed by `overflow-anchor: auto`, which is a placement, not a width). The
 * fix is that every commit must hold those cards BEFORE the rows reach the view
 * — and the way that fix fails is N hand-written `await prefetch(...)` calls at
 * N commit points, one of which the next reader forgets. That failure has a
 * measured record on this very ticket: four silent regressions in one night,
 * every one with a green suite.
 *
 * So the raw `useState<Thread>` setter lives in `lib/threadCommit.ts`'s closure
 * and does not come out. This rule is what stops a second home for it growing —
 * the same call `conversationLatches` made when it took the mutable fields out
 * of the latch type, and enforced the same way: not by asking whether a call
 * site is careful, but by making the careless form unwritable.
 *
 * 🟠 "UNWRITABLE" IS A CLAIM WITH A BOUNDARY, AND IT IS WRITTEN DOWN. The rule
 * asks the TYPE CHECKER whether a `useState`/`useReducer`/`useRef` holds
 * something with `messages: ChatMessage[]` in it (or a React setter for such a
 * thing), so no spelling — no annotation at all, a renamed import, an alias, an
 * inferred object literal — gets past it. What DOES get past it is a thread
 * whose messages are not `ChatMessage`: a locally redeclared twin of that
 * interface, or `unknown[]`. See `declaresThreadState` for why the anchor is
 * there and not somewhere looser.
 *
 * It runs over the WALK, so a new hook the chat surface starts calling is
 * covered without anybody adding it to a list. */
const THREAD_STATE_OWNER = "lib/threadCommit.ts";

/** Does this file declare React state over the chat thread, or a setter for one?
 *
 * 🔴 IT ASKS THE TYPE CHECKER, NOT THE TEXT (T-48, independent review F2). This
 * used to match on the SPELLING of a type annotation: a `useState`/`useReducer`/
 * `useRef` whose type argument text matched `/\bThread\b/`, or a binding
 * annotated `SetStateAction<…Thread…>`. All three shapes therefore needed
 * somebody to have WRITTEN the word `Thread`, and the screen does not consume
 * that name — it consumes `messages: ChatMessage[]`. So the rule's own claim
 * ("the careless form is unwritable") was only true of the annotated form:
 *
 *     const EMPTY2 = { messages: [] as ChatMessage[], hasMore: true,
 *                      gapSuspected: false, hasNewer: false };
 *     const [xthread, setXThread] = useState(EMPTY2);
 *
 * was a second thread state with a second setter, and both this census and
 * `tsc --noEmit` passed it. (Measured, in `useChat.ts`, before this rewrite.)
 *
 * What it asks now is a question about the TYPE, which no spelling can dodge:
 *   · `carriesThread` — does this type structurally have a property `messages`
 *     whose type is an array of the `ChatMessage` INTERFACE ITSELF (type
 *     identity against `api/adapter.ts`, not a name match)? An inferred object
 *     literal, a type alias, an import rename, `typeof EMPTY2` and a hand-
 *     written `{ messages: ChatMessage[]; … }` are all the same type here.
 *   · …or is it a REACT SETTER for such a type — a call signature whose first
 *     parameter is a union of that shape and of a function returning it, which
 *     is what `Dispatch<SetStateAction<T>>` IS structurally. Written that
 *     narrowly on purpose: a plain updater `(prev: Thread) => Thread` is NOT a
 *     union and so does not fire, which keeps every `commit(seq, next)` call
 *     site in `useChat` out of the rule.
 *
 * 🟠 WHAT IT STILL DOES NOT CATCH, SAID PLAINLY — and this list is what the
 * failure message is held to, so keep the two in step. Three residues, each an
 * anchor the rule cannot give up without firing on everything:
 *   · the ELEMENT TYPE. A thread whose messages are held under a locally
 *     declared twin of `ChatMessage`, or under `unknown[]`/`any[]`, is
 *     invisible — `ChatMessage` from `api/adapter` is where identity is
 *     anchored, and anything the chat surface can actually render comes from
 *     there.
 *   · the PROPERTY NAME. `{ rows: ChatMessage[]; … }` passes (measured, review
 *     F-D case D). The rule asks for a property literally named `messages`;
 *     firing on ANY property holding `ChatMessage[]` would redden every list
 *     view in the tree.
 *   · the MODULE ANCHOR on the callee. `reactHookOf` recognises React's hooks
 *     by the specifier `"react"` and the exported name, not by symbol identity
 *     against `@types/react` — see there for why. A hook re-exported through a
 *     local barrel is out of reach.
 *
 * ⚠️ AND ONE WAY IT DIES LOUDLY RATHER THAN SILENTLY: the anchor is looked up
 * as an INTERFACE declaration in `api/adapter.ts`. Refactoring `ChatMessage`
 * into a `type` alias resolves nothing, and the vacuity check below then fails
 * the run — noisy, not silent, but it is the next reader's first surprise.
 *
 * Over-approximating is otherwise the safe direction — a false positive is one
 * line of argument in review, a false negative is the defect back. */
function threadTypeProbe() {
  if (threadProbe) return threadProbe;
  // ONE program over the walked files. React's own types need not resolve (a
  // temp-tree run under ASYNC_LANDING_SRC has no node_modules beside it) — the
  // rule reads the type ARGUMENT or the type of the INITIAL VALUE, both of
  // which are the caller's own code and resolve through relative imports.
  const program = ts.createProgram(
    files,
    {
      target: ts.ScriptTarget.Latest,
      jsx: ts.JsxEmit.Preserve,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      skipLibCheck: true,
      noEmit: true,
      strict: true,
    },
  );
  const checker = program.getTypeChecker();
  const adapter = program.getSourceFile(join(SRC, "api", "adapter.ts"));
  let chatMessage = null;
  for (const st of adapter?.statements ?? []) {
    if (ts.isInterfaceDeclaration(st) && st.name.text === "ChatMessage") {
      chatMessage = checker.getTypeAtLocation(st);
    }
  }
  threadProbe = { program, checker, chatMessage };
  return threadProbe;
}
let threadProbe = null;

const REACT_HOOKS = /^use(State|Reducer|Ref)$/;
const REACT_MODULE = "react";

/** The module specifier the import that DECLARED this binding names, or null. */
function importedFrom(decl) {
  const imp = ts.isImportSpecifier(decl)
    ? decl.parent.parent.parent
    : ts.isNamespaceImport(decl)
      ? decl.parent.parent
      : ts.isImportClause(decl)
        ? decl.parent
        : null;
  const spec = imp?.moduleSpecifier;
  return spec && ts.isStringLiteral(spec) ? spec.text : null;
}

/** WHICH React hook does this callee actually name — resolved, not spelled?
 *
 * 🔴 THE OTHER HALF OF RULE 7 USED TO BE A LITERAL IDENTIFIER TEST (T-48,
 * independent review F-D). `/^use(State|Reducer|Ref)$/.test(callee.text)` while
 * the TYPE half asked the checker, and the rule's own message promised it fires
 * "however the shape is spelled". It did not. Measured on a temp tree, with the
 * author's own un-annotated mutant as a positive control (rc=1, rule 7 fires):
 *
 *     React.useState(EMPTY2)                          rc=0  passed
 *     const us = useState; us(EMPTY2)                 rc=0  passed
 *     import { useState as useStore } … useStore(…)   rc=0  passed
 *
 * All three are ordinary spellings, and all three were a second thread setter
 * that this census called clean. So the callee is now RESOLVED to the binding
 * it came from: a named import (through its `propertyName`, so a rename is the
 * export's own name again), a namespace or default import of `react`, and a
 * local alias chased through its initialiser.
 *
 * 🟠 WHAT THIS IS NOT. It is not symbol identity against React's own
 * declarations — that would need `@types/react` in the program, and this script
 * has to run over a temp tree with no `node_modules` beside it (see
 * `threadTypeProbe`). The anchor is therefore the MODULE SPECIFIER `"react"`
 * plus the EXPORTED name, both read off the import that declared the binding.
 * A hook re-exported through a local barrel is out of reach that way, and so is
 * a call whose callee resolves to nothing at all — so the old literal name test
 * stays on as a floor, ORed with the resolution rather than reached only when
 * nothing resolved, because losing coverage is the one direction this rule may
 * not move in. A barrel import resolves to a declaration, just not one of the
 * recognised ones, and it was the `decls.length === 0` shape of this floor that
 * let `export { useState } from "react"` through (measured: old script rc=1,
 * new rc=0 on the same tree). */
function reactHookOf(callee, checker, depth = 0) {
  if (depth > 8) return null;
  if (ts.isPropertyAccessExpression(callee)) {
    // `React.useState(…)` — the property name is React's export name; what has
    // to be resolved is that `React` really is the react module.
    if (!REACT_HOOKS.test(callee.name.text)) return null;
    const obj = unwrap(callee.expression);
    if (!ts.isIdentifier(obj)) return null;
    const decls = checker.getSymbolAtLocation(obj)?.getDeclarations?.() ?? [];
    return decls.some(
      (d) =>
        (ts.isNamespaceImport(d) || ts.isImportClause(d)) &&
        importedFrom(d) === REACT_MODULE,
    )
      ? callee.name.text
      : null;
  }
  if (!ts.isIdentifier(callee)) return null;
  const decls = checker.getSymbolAtLocation(callee)?.getDeclarations?.() ?? [];
  for (const d of decls) {
    if (ts.isImportSpecifier(d)) {
      // `import { useState as useStore }` — `propertyName` is `useState`.
      const exported = (d.propertyName ?? d.name).text;
      if (importedFrom(d) === REACT_MODULE && REACT_HOOKS.test(exported))
        return exported;
    }
    if (ts.isVariableDeclaration(d) && d.initializer) {
      // `const us = useState` / `const us = React.useState` — chase it.
      const via = reactHookOf(unwrap(d.initializer), checker, depth + 1);
      if (via) return via;
    }
  }
  // THE FLOOR, and it is an OR — not a fallback for `decls.length === 0`. A
  // callee that resolves to a declaration this function does not recognise (a
  // local re-export barrel, a global, an unresolvable module) still fires on
  // its NAME, because that is the set the rule covered before it learned to
  // resolve anything, and losing coverage is the one direction it may not move.
  return REACT_HOOKS.test(callee.text) ? callee.text : null;
}

/** How many callees rule 7 resolved to a React hook over the whole walk. Zero
 * means the resolution above matched nothing anywhere, i.e. the rule is looking
 * at no call sites at all — reported rather than passed. */
let reactHookCallsSeen = 0;

function declaresThreadState(file) {
  const { program, checker, chatMessage } = threadTypeProbe();
  const source = program.getSourceFile(file);
  if (!source || !chatMessage) return [];

  const isChatMessageArray = (t) => {
    if (!t) return false;
    const el = checker.getElementTypeOfArrayType?.(t);
    return !!el && el === chatMessage;
  };
  /** The thread's own shape: `messages: ChatMessage[]`, however spelled. */
  const isThreadShape = (t) => {
    if (!t || typeof t.getProperty !== "function") return false;
    const p = t.getProperty("messages");
    if (!p) return false;
    return isChatMessageArray(checker.getTypeOfSymbolAtLocation(p, source));
  };
  /** `Dispatch<SetStateAction<thread>>`, structurally: one call signature whose
   * first parameter is a union holding BOTH the value and an updater for it. */
  const isThreadSetter = (t) => {
    if (!t || typeof t.getCallSignatures !== "function") return false;
    return t.getCallSignatures().some((sig) => {
      const p = sig.getParameters()[0];
      if (!p) return false;
      const pt = checker.getTypeOfSymbolAtLocation(p, source);
      if (!pt.isUnion?.()) return false;
      const parts = pt.types;
      return (
        parts.some(isThreadShape) &&
        parts.some((c) =>
          (c.getCallSignatures?.() ?? []).some((s) =>
            isThreadShape(checker.getReturnTypeOfSignature(s)),
          ),
        )
      );
    });
  };
  const carriesThread = (t) => isThreadShape(t) || isThreadSetter(t);

  const hits = [];
  eachNode(source, (n) => {
    const hook = ts.isCallExpression(n)
      ? reactHookOf(unwrap(n.expression), checker)
      : null;
    if (hook) {
      reactHookCallsSeen += 1;
      const types = [
        ...(n.typeArguments ?? []).map((a) => checker.getTypeFromTypeNode(a)),
        ...n.arguments.map((a) => checker.getTypeAtLocation(a)),
      ];
      if (types.some(carriesThread)) {
        hits.push(`${hook}(…) over a { messages: ChatMessage[] } shape`);
      }
    }
    if (
      (ts.isVariableDeclaration(n) ||
        ts.isParameter(n) ||
        ts.isPropertySignature(n)) &&
      n.type &&
      isThreadSetter(checker.getTypeFromTypeNode(n.type))
    ) {
      hits.push(`a React setter for that shape, stashed in a binding`);
    }
  });
  return [...new Set(hits)];
}

/** The ONE caller `useQuotedMessageOverlay` is allowed to have (T-48, R14-1.6).
 * The hook dropped its own visit stamp because `ChatArea` is keyed, so its
 * state dies with the room. That reasoning is about the CALLER, not the hook: a
 * second caller mounted under a card id (`ChatReplyCard`, `ReplyComposer`) does
 * not unmount on a room switch, and would paint room A's message full-screen
 * over room B. Adding a caller here is a decision to re-check that, not a
 * formality. */
const QUOTED_OVERLAY_CALLERS = ["components/ChatArea.tsx"];

// ── THE AST LAYER (T-48, R16 D-3) ────────────────────────────────────────────
// The module-state and caller censuses used to be REGEXES over lines, and the
// sixteenth review walked through both of them five different ways: an
// end-of-line comment defeated the `\(\s*\)\s*;?\s*$` anchor on the very shape
// the census advertised; array and object literals were not in the grammar at
// all; a renamed import (`import { X as Y }`) defeated the caller substring;
// and a line break before `(` did too. Every one of those is a LEXICAL accident
// — the parser has no such accidents, and `typescript` is already a dependency
// of this repo. So both censuses now read the syntax tree.
//
// 🔴 WHAT THIS DOES AND DOES NOT BUY. It closes the whole class of "same
// meaning, different spelling": comments, whitespace, line breaks, type
// arguments, `as const`, renamed and namespaced imports, re-exports. It does
// NOT make the rule below omniscient — see the note on scanModuleState for the
// shapes that still get through and why the boundary is where it is.
const astCache = new Map();
function ast(file) {
  let a = astCache.get(file);
  if (!a) {
    a = ts.createSourceFile(
      file,
      readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      /* setParentNodes */ true,
      /\.tsx$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    astCache.set(file, a);
  }
  return a;
}

function eachNode(node, fn) {
  fn(node);
  ts.forEachChild(node, (c) => eachNode(c, fn));
}

const resolveSpec = (fromFile, spec) => {
  if (!spec.startsWith(".")) return null;
  const base = join(dirname(fromFile), spec);
  for (const c of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    // `existsSync` alone matched the DIRECTORY `./foo` for `import "./foo"`,
    // which only ever stayed harmless because the scope filter dropped it
    // before anything tried to read it (R16 D-3).
    if (existsSync(c) && statSync(c).isFile() && !/\.(css|json|svg)$/.test(c))
      return c;
  }
  return null;
};

/** Path aliases the walk cannot follow. `resolveSpec` returns null for anything
 * not starting with `.`, which is correct for `react` and wrong for `@/lib/x`.
 * No alias is configured today, so the walk is complete — but the day someone
 * adds one, files would drop out of the population SILENTLY, which is the exact
 * failure mode (R10-5 B1/B2/B3) this census has already been bitten by twice.
 * A loud stop is the cheap half of the fix; teaching `resolveSpec` the mapping
 * is the other half, and it belongs to whoever adds the alias. */
function unfollowableAliases() {
  const tsconfig = join(dirname(SRC), "tsconfig.json");
  if (!existsSync(tsconfig)) return [];
  const { config } = ts.parseConfigFileTextToJson(
    tsconfig,
    readFileSync(tsconfig, "utf8"),
  );
  const co = config?.compilerOptions ?? {};
  const names = Object.keys(co.paths ?? {});
  if (co.baseUrl !== undefined) names.push(`baseUrl: ${co.baseUrl}`);
  return names;
}

/** Every module `file` imports, in EVERY syntax — static, `export … from`,
 * side-effect, dynamic `import()`, `require()`. `ts.preProcessFile` is the
 * compiler's own answer to this question, so a syntax nobody here thought of is
 * still found. */
function importedSpecs(file) {
  return ts
    .preProcessFile(readFileSync(file, "utf8"), true, true)
    .importedFiles.map((r) => r.fileName);
}

/** The population: everything reachable from ChatArea through `scope`. */
function walkFromChatArea(scope) {
  const seen = new Set();
  const queue = [ENTRY];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of importedSpecs(file)) {
      const r = resolveSpec(file, spec);
      if (r && !r.includes(".test.") && scope.test(rel(r))) queue.push(r);
    }
  }
  return [...seen].sort();
}

// ── MODULE-LEVEL MUTABLE STATE, BY AST ───────────────────────────────────────
const MUTATING_METHODS = new Set([
  "set",
  "add",
  "delete",
  "clear",
  "push",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "fill",
  "copyWithin",
]);
const CONTAINER_CTORS = new Set([
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "Array",
  "Object",
]);

const unwrap = (e) => {
  while (
    e &&
    (ts.isAsExpression(e) ||
      ts.isParenthesizedExpression(e) ||
      ts.isSatisfiesExpression(e) ||
      ts.isTypeAssertionExpression(e) ||
      ts.isNonNullExpression(e))
  ) {
    e = e.expression;
  }
  return e;
};

/** The name a write lands ON, dug out from under whatever was wrapped around it.
 *
 * 🔴 THE WRAPPERS ARE NOT DECORATION — one of them was a live hole (R17 A-7).
 * `roomBuf.get(peer)!.push(v)` mutates a per-room table and the census passed it,
 * because the receiver of `.push` is a CallExpression under a `!` rather than a
 * bare identifier. That is the FIFTH evasion of this rule and it was not on the
 * ceiling list, which made the list itself misleading: a reader would have taken
 * the four named shapes for the whole boundary.
 *
 * So this walks calls, non-null assertions, parens and casts as well as property
 * and element access. It OVER-approximates on purpose — `makeTable().rows.push(x)`
 * is attributed to `makeTable` — and over-approximating can only ever ADD a row
 * to the register, never hide one (see mutatedNames). */
const rootIdentifier = (e) => {
  for (;;) {
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e))
      e = e.expression;
    else if (ts.isCallExpression(e)) e = e.expression;
    else if (ts.isNonNullExpression(e)) e = e.expression;
    else if (ts.isParenthesizedExpression(e)) e = e.expression;
    else if (ts.isAsExpression(e) || ts.isTypeAssertionExpression(e))
      e = e.expression;
    else break;
  }
  return ts.isIdentifier(e) ? e.text : null;
};

/** Every identifier WRITTEN THROUGH anywhere in the population: `x.set(…)`,
 * `x.push(…)`, `x[k] = …`, `x.k += …`, `delete x[k]`. By NAME rather than by
 * binding, deliberately: an exported table mutated by its importer must count,
 * and over-approximating (two files, same name) only ever adds a row to the
 * register — it can never hide one. */
function mutatedNames(files) {
  const out = new Set();
  for (const file of files) {
    eachNode(ast(file), (n) => {
      if (
        ts.isCallExpression(n) &&
        ts.isPropertyAccessExpression(n.expression) &&
        MUTATING_METHODS.has(n.expression.name.text)
      ) {
        const r = rootIdentifier(n.expression.expression);
        if (r) out.add(r);
      }
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
        n.operatorToken.kind <= ts.SyntaxKind.LastAssignment &&
        !ts.isIdentifier(n.left)
      ) {
        const r = rootIdentifier(n.left);
        if (r) out.add(r);
      }
      if (ts.isDeleteExpression(n)) {
        const r = rootIdentifier(n.expression);
        if (r) out.add(r);
      }
    });
  }
  return out;
}

/** Top-level consts across the population, for resolving `new Set(TOKENS)`. */
function topLevelInitializers(files) {
  const out = new Map();
  for (const file of files) {
    for (const st of ast(file).statements) {
      if (!ts.isVariableStatement(st)) continue;
      for (const d of st.declarationList.declarations) {
        if (ts.isIdentifier(d.name)) out.set(d.name.text, d.initializer);
      }
    }
  }
  return out;
}

/** Is this initializer STATICALLY, VISIBLY non-empty — i.e. does the file make
 * it obvious that the container is a fixed lookup table rather than something
 * to be filled in later? Only a literal with elements, or an identifier that
 * resolves to one, qualifies. Anything clever (`new Map(Object.entries({}))`,
 * a spread, a call) does NOT, and falls to the state side: the default is
 * "register it and say what keys it", not "assume it is a constant". */
function provablyNonEmpty(init, consts, depth = 0) {
  const e = unwrap(init);
  if (!e || depth > 2) return false;
  if (ts.isArrayLiteralExpression(e)) {
    return (
      e.elements.length > 0 && e.elements.every((x) => !ts.isSpreadElement(x))
    );
  }
  if (ts.isObjectLiteralExpression(e)) {
    return (
      e.properties.length > 0 &&
      e.properties.every((x) => !ts.isSpreadAssignment(x))
    );
  }
  if (ts.isIdentifier(e) && consts.has(e.text)) {
    return provablyNonEmpty(consts.get(e.text), consts, depth + 1);
  }
  return false;
}

const containerArgs = (init) => {
  const e = unwrap(init);
  if (!e) return null;
  if (ts.isArrayLiteralExpression(e) || ts.isObjectLiteralExpression(e))
    return [e];
  if (
    ts.isNewExpression(e) &&
    ts.isIdentifier(e.expression) &&
    CONTAINER_CTORS.has(e.expression.text)
  ) {
    return [...(e.arguments ?? [])];
  }
  return null;
};

/** Top-level mutable state declared in `file`, by AST.
 *
 * 🔴 THE RULE, AND ITS CEILING (T-48, R16 D-3). A binding is module state when:
 *
 *   1. it is a top-level `let`/`var` — it can be reassigned, full stop; or
 *   2. it is a top-level `const` that is WRITTEN THROUGH somewhere in the
 *      population (`.set`/`.push`/`x[k] =`/`delete x[k]`); or
 *   3. it is a top-level `const` bound to a mutable container (array literal,
 *      object literal, `new Map/Set/WeakMap/WeakSet/Array/Object`) that is not
 *      provably non-empty at construction.
 *
 * Clause 2 is the load-bearing one and it is SOUND for the question asked: a
 * container that is never written to after module init cannot carry a value
 * from one room to another — every room sees exactly what the module literally
 * put there at load time. It is also what finally sees
 * `const layers: Layer[] = []` in `escapeLayers.ts`, an instance that was
 * sitting in the walk, next to a sibling that WAS registered, for the whole life
 * of the regex version. Clause 3 is a cheap extra that catches a table declared
 * before it is wired up — an empty container is a promise to write to it — which
 * is the shape the sixteenth review's mutants took.
 *
 * WHAT STILL GETS THROUGH, said plainly rather than discovered later: a table
 * obtained from a factory and never touched syntactically here
 * (`const t = makeStore();` then `t` handed to something that fills it), a class
 * static field, and state stashed on an imported object. A module-level regex's
 * `lastIndex` used to be named here too and it is only HALF out of reach: the
 * one in the walk (`Markdown.tsx`'s `BARE_URL_RE`) assigns `lastIndex`
 * explicitly, which is clause 2 and is why it carries a row — a `g` regex that
 * only ever calls `.exec` would still walk past. Those are not closed by adding a fourth clause of the same
 * kind — the honest boundary is "declared here, or written through here", and
 * anything outside it is a REVIEW's job, not this script's.
 *
 * 🔴 THIS LIST WAS WRONG ONCE, AND THE WAY IT WAS WRONG IS THE WARNING (R17 A-7).
 * It named four shapes and a fifth was live: `roomBuf.get(peer)!.push(v)` — seed
 * the table, then append into a room's slot. It is now CLOSED (rootIdentifier
 * digs through calls, `!`, parens and casts, and the selftest pins it), but the
 * lesson is not the shape, it is that a list of exceptions reads as a boundary.
 * A reader takes "here are the four" for "there are four". If you find a sixth,
 * the list was never the boundary — "declared here, or written through here" is.
 *
 * 🔑 AND THE REASON IT STAYED OPEN WAS A MEASUREMENT NOBODY RE-TOOK. Widening
 * this rule was refused on the grounds that a shape-only prototype produced 82
 * register rows, and an unread register is the failure mode. That number was
 * real — for a DIFFERENT rule. It came from matching on shape alone (every
 * top-level container, written to or not); this widening only changes WHERE a
 * write-through is allowed to point, so the population it admits is the same
 * one. Measured after the change: still 26 rows. ⇒ An estimate taken against
 * one design does not transfer to another that merely sounds similar, and the
 * cost of re-measuring here was one command. */
function scanModuleState(file, mutated, consts) {
  const names = [];
  for (const st of ast(file).statements) {
    if (!ts.isVariableStatement(st)) continue;
    const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0;
    for (const d of st.declarationList.declarations) {
      if (!ts.isIdentifier(d.name)) continue;
      if (!isConst || mutated.has(d.name.text)) {
        names.push(d.name.text);
        continue;
      }
      const args = containerArgs(d.initializer);
      if (
        args &&
        !(args.length > 0 && args.every((a) => provablyNonEmpty(a, consts)))
      ) {
        names.push(d.name.text);
      }
    }
  }
  return names;
}

// ── useQuotedMessageOverlay's CALLERS, BY AST ────────────────────────────────
const OVERLAY_FILE = join(SRC, "hooks", "useQuotedMessageOverlay.tsx");
const OVERLAY_EXPORT = "useQuotedMessageOverlay";

/** For every file: the local names that ARE the hook, and the namespace
 * bindings through which it can be reached. Renames (`import { X as Y }`),
 * namespace imports (`import * as Q`) and re-export chains (`export { X as Y }
 * from "…"`, `export * from "…"`) all resolve here, because two of the three
 * were ways past the old substring match and the third only worked by accident.
 * A fixpoint, because a re-export chain can be any length. */
/** Joins `<alias> <module>` in the namespace set. It is U+001F UNIT SEPARATOR
 * and NOT a NUL: two literal NUL bytes used to live in this file, and a NUL
 * makes `grep` treat the whole file as binary and print NOTHING — not "binary
 * file matches", nothing at all. Every grep-based CI check and every human
 * grepping this file got a silent, confident "no hits" (pre-existing; origin/main
 * has 0, c7b6a7d8 already had 2). U+001F cannot occur in an identifier or a
 * module specifier either, and greps fine. */
const NS_SEP = "\x1f";

function overlayBindings(files) {
  const exportedAs = new Map([[OVERLAY_FILE, new Set([OVERLAY_EXPORT])]]);
  const locals = new Map();
  const namespaces = new Map();
  const get = (m, k) => {
    let v = m.get(k);
    if (!v) m.set(k, (v = new Set()));
    return v;
  };
  for (let pass = 0; pass <= files.length + 1; pass += 1) {
    let grew = false;
    const note = (set, name) => {
      if (!set.has(name)) {
        set.add(name);
        grew = true;
      }
    };
    for (const file of files) {
      for (const st of ast(file).statements) {
        const spec = st.moduleSpecifier;
        const target =
          spec && ts.isStringLiteral(spec)
            ? resolveSpec(file, spec.text)
            : null;
        if (ts.isImportDeclaration(st) && target) {
          const b = st.importClause?.namedBindings;
          if (b && ts.isNamespaceImport(b)) {
            note(get(namespaces, file), `${b.name.text}${NS_SEP}${target}`);
          }
          if (b && ts.isNamedImports(b)) {
            for (const el of b.elements) {
              const source = (el.propertyName ?? el.name).text;
              if (exportedAs.get(target)?.has(source))
                note(get(locals, file), el.name.text);
            }
          }
        }
        if (ts.isExportDeclaration(st)) {
          if (target && !st.exportClause) {
            for (const n of exportedAs.get(target) ?? [])
              note(get(exportedAs, file), n);
          }
          if (st.exportClause && ts.isNamedExports(st.exportClause)) {
            for (const el of st.exportClause.elements) {
              const source = (el.propertyName ?? el.name).text;
              const known = target
                ? exportedAs.get(target)?.has(source)
                : locals.get(file)?.has(source) ||
                  (file === OVERLAY_FILE && source === OVERLAY_EXPORT);
              if (known) note(get(exportedAs, file), el.name.text);
            }
          }
        }
      }
    }
    if (!grew) break;
  }
  return { locals, namespaces, exportedAs };
}

function overlayCallers(files) {
  const { locals, namespaces, exportedAs } = overlayBindings(files);
  const callers = [];
  for (const file of files) {
    if (file === OVERLAY_FILE) continue;
    const local = locals.get(file) ?? new Set();
    const ns = [...(namespaces.get(file) ?? [])].map((s) => s.split(NS_SEP));
    let hit = false;
    eachNode(ast(file), (n) => {
      if (!ts.isCallExpression(n)) return;
      const callee = unwrap(n.expression);
      if (ts.isIdentifier(callee) && local.has(callee.text)) hit = true;
      if (
        ts.isPropertyAccessExpression(callee) &&
        ts.isIdentifier(callee.expression) &&
        ns.some(
          ([alias, target]) =>
            alias === callee.expression.text &&
            exportedAs.get(target)?.has(callee.name.text),
        )
      ) {
        hit = true;
      }
    });
    if (hit) callers.push(rel(file));
  }
  return callers.sort();
}

/** Every source file under the scanned root — NOT just the walk. A new caller of
 * the quoted-message overlay is exactly the file nobody has imported from
 * ChatArea yet, so the walk is the wrong population for that one question. */
function allSourceFiles(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...allSourceFiles(full));
      continue;
    }
    if (!/\.tsx?$/.test(e.name) || /\.test\.tsx?$/.test(e.name)) continue;
    out.push(full);
  }
  return out;
}

function scan(files) {
  const found = new Map();
  for (const file of files) {
    const lines = readFileSync(file, "utf8").split("\n");
    for (const [kind, re] of KINDS) {
      let n = 0;
      for (const line of lines) {
        const t = line.trim();
        // Prose about a landing point is not a landing point.
        if (t.startsWith("//") || t.startsWith("*")) continue;
        // 🔴 OCCURRENCES, NOT LINES (R10-5 B5): a second `setTimeout` appended
        // to an already-counted line used to be free.
        n += line.match(re)?.length ?? 0;
      }
      if (n > 0) found.set(`${file.slice(SRC.length + 1)} | ${kind}`, n);
    }
  }
  return found;
}

const problems = [];

// 1. The shapes scanned for are the shapes that have ever been scanned for.
const kinds = KINDS.map(([k]) => k);
if (JSON.stringify(kinds) !== JSON.stringify(KIND_NAMES)) {
  problems.push(
    `the scanned SHAPES changed:\n  scanning: ${kinds.join(", ")}\n  pinned:   ${KIND_NAMES.join(", ")}`,
  );
}

// 2. Every registered row says something.
for (const r of REGISTRY) {
  if (r.verdict.trim().length < 20) {
    problems.push(
      `${r.file} | ${r.kind}: an entry with nothing said about it is not an entry`,
    );
  }
}

// 3. The population is WALKED, not typed in. Two walks, two boundaries: the
//    async census keeps `src/api` out (126 unrelated `await`s), the state census
//    does not (an SSE transport is where a per-room cache would land).
const files = walkFromChatArea(ASYNC_SCOPE);
const stateFiles = walkFromChatArea(STATE_SCOPE).filter(
  (f) => !STATE_SKIP.test(rel(f)),
);

// 3b. A path alias the walk cannot follow drops files SILENTLY, which is how a
//     population census dies. There is no alias today; if one appears, stop.
const aliases = unfollowableAliases();
if (aliases.length > 0) {
  problems.push(
    `tsconfig declares module path aliases the walk cannot resolve (${aliases.join(", ")}).\n  resolveSpec follows RELATIVE specifiers only, so any file imported through an alias silently leaves the population — teach resolveSpec the mapping before using it.`,
  );
}
if (!files.includes(join(SRC, "hooks", "useAttachmentStaging.ts"))) {
  problems.push(
    "the walk no longer reaches hooks/useAttachmentStaging.ts — it is derived from ChatArea's imports, and R9-1 lived in a file nobody had typed in",
  );
}
if (files.length <= 30) {
  problems.push(
    `the walk reached only ${files.length} files; it used to reach more than 30, so something stopped being followed`,
  );
}

// 4. Both directions at once: a NEW landing point with no verdict, a count that
//    grew, and a register row describing code that no longer exists all read out
//    of the same comparison.
const found = scan(files);
const registered = new Map(
  REGISTRY.map((r) => [`${r.file} | ${r.kind}`, r.count]),
);
const rows = (m) => [...m].map(([k, n]) => `${k} | ${n}`).sort();
const foundRows = rows(found);
const regRows = rows(registered);
const missing = foundRows.filter((r) => !regRows.includes(r));
const stale = regRows.filter((r) => !foundRows.includes(r));
if (missing.length > 0) {
  problems.push(
    `landing points in the code that the register does not match:\n${missing.map((r) => `    + ${r}`).join("\n")}`,
  );
}
if (stale.length > 0) {
  problems.push(
    `register rows that no longer match the code:\n${stale.map((r) => `    - ${r}`).join("\n")}`,
  );
}

// 5. Module-level mutable state, both directions, over the SAME walk. A table
//    that outlives every mount is the only place left for one room's value to
//    reach another; an unregistered one is an unanswered question about which
//    room it belongs to.
const mutated = mutatedNames(stateFiles);
const consts = topLevelInitializers(stateFiles);
const foundState = [];
for (const file of stateFiles) {
  for (const name of scanModuleState(file, mutated, consts)) {
    foundState.push(`${rel(file)} | ${name}`);
  }
}
const regState = MODULE_STATE.map((r) => `${r.file} | ${r.name}`);
for (const r of MODULE_STATE) {
  if (r.verdict.trim().length < 20) {
    problems.push(
      `${r.file} | ${r.name}: module state with nothing said about what keys it is not registered`,
    );
  }
}
const newState = foundState.filter((r) => !regState.includes(r)).sort();
const goneState = regState.filter((r) => !foundState.includes(r)).sort();
if (newState.length > 0) {
  problems.push(
    `module-level state the register does not know about — say what keys it, and if that key is not the PEER say why one room's value may reach another:\n${newState.map((r) => `    + ${r}`).join("\n")}`,
  );
}
if (goneState.length > 0) {
  problems.push(
    `registered module-level state that no longer exists:\n${goneState.map((r) => `    - ${r}`).join("\n")}`,
  );
}

// 7. The thread's setter has exactly ONE home. Over the walk, so a hook the
//    chat surface starts calling tomorrow is covered without an edit here.
for (const file of files) {
  const where = rel(file);
  const hits = declaresThreadState(file);
  if (hits.length > 0 && where !== THREAD_STATE_OWNER) {
    problems.push(
      `${where} declares the chat thread's own state (${hits.join(", ")}).\n  Only ${THREAD_STATE_OWNER} may hold it. Every write to the thread must go through its commit / mergeHistory / clear doors, because those are what await the page's WAITING reply cards before the rows reach the view — a second setter is a second way to paint messages whose cards are still in the air, and the scroll target then moves under the reader (measured +254px at 1280).\n  Both halves are RESOLVED, not spelled. The shape is asked of the TYPE CHECKER (identity against \`ChatMessage\` in src/api/adapter.ts), so no annotation, an inferred literal, an alias or an import rename makes no difference; the callee is resolved back to the import that declared it, so \`React.useState(x)\`, \`const us = useState; us(x)\` and \`import { useState as useStore }\` all fire (measured).
  IT DOES NOT FIRE ON, and this list is exhaustive: (1) a thread whose messages are not \`ChatMessage\` — a locally redeclared twin, \`unknown[]\`; (2) a thread whose property is not literally named \`messages\` (\`{ rows: ChatMessage[] }\` passes); (3) a React hook reached through a local re-export barrel AND renamed on the way (\`useState\` re-exported as \`useStore\`) — the resolved anchor is the module specifier "react" plus the exported name, not symbol identity with @types/react, because this script must run over a tree with no node_modules, and a barrel is out of that anchor's reach; the barrel keeping the hook's own name still fires, on the literal-name floor the resolution is ORed with. See declaresThreadState for why each anchor is where it is.`,
    );
  }
}
if (threadTypeProbe().chatMessage === null) {
  problems.push(
    `rule 7 could not resolve the \`ChatMessage\` interface from src/api/adapter.ts, so its structural test compares against nothing and every file passes it vacuously. Point it at wherever the chat message type lives now.`,
  );
}
// Only meaningful once the anchor above resolved: `declaresThreadState` returns
// early without a `ChatMessage`, so the counter would be 0 for that reason and
// this message would blame the wrong half.
if (threadTypeProbe().chatMessage !== null && reactHookCallsSeen === 0) {
  problems.push(
    `rule 7 resolved NO callee anywhere in the walk to React's useState/useReducer/useRef, so its callee test is matching nothing and every file passes that half vacuously. Either the chat surface stopped using React state entirely, or reactHookOf's anchor (the module specifier "react" plus the exported name) no longer describes how these files import their hooks.`,
  );
}
if (declaresThreadState(join(SRC, "lib", "threadCommit.ts")).length === 0) {
  problems.push(
    `${THREAD_STATE_OWNER} no longer declares the thread's state — the rule above would then be vacuously true of every file, which is how a census dies quietly. If the state moved, move this rule with it.`,
  );
}

// 6. The quoted-message overlay's caller list, over the WHOLE tree. Its state
//    is protected by its caller's key and by nothing else.
const callers = overlayCallers(allSourceFiles(SRC));
if (
  JSON.stringify(callers) !== JSON.stringify([...QUOTED_OVERLAY_CALLERS].sort())
) {
  problems.push(
    `useQuotedMessageOverlay's callers changed:\n    calling:    ${callers.join(", ") || "(nobody)"}\n    registered: ${QUOTED_OVERLAY_CALLERS.join(", ")}\n  The overlay keeps NO room stamp of its own — it relies on its caller being unmounted by a room switch. A caller keyed on anything but the peer paints one room's message over another (R8-3).`,
  );
}

if (problems.length > 0) {
  console.error(
    "[async-landing] FAIL — the chat surface's async census is out of date.",
  );
  console.error(
    "Each row answers: when this callback commits, can the screen have moved on — and what stops the write from landing in the wrong place?",
  );
  for (const p of problems) console.error(`  ${p}`);
  console.error(
    "Fix by updating REGISTRY in frontend/scripts/check-async-landing-points.mjs, with a verdict for anything new.",
  );
  process.exit(1);
}

console.log(
  `[async-landing] ok — ${files.length} files walked from ChatArea (${stateFiles.length} incl. src/api for the state census), ${found.size} (file, shape) pairs and ${foundState.length} module-level state declarations on the register, ${callers.length} quoted-overlay caller(s)`,
);
