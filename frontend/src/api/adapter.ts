// api/adapter.ts — the typed api client seam (structural, not a class).
//
// `Api` is the ONE interface the UI programs against. Two implementations
// satisfy it: `mockApi` (mock.ts, wired in M1) and `httpApi` (http.ts, the real
// backend stub). The swap point is index.ts — the UI never imports mock/http.
//
// All methods return view-model shapes (`Member` / `ChatMessage`), never wire
// DTOs: the wire→view mapping is the adapter's job (see mappers.ts).

import type { DiffParams } from "../lib/diffLink";
import type { AvatarState, ThemeBundle } from "../lib/themeBundle";
import type { BackgroundMode } from "../lib/themeBundleCore";
import type { ThemeScheduleEntry } from "../lib/themeSchedule";
import type { ThemeSet, ThemeSetItem } from "../lib/themeSets";
import type {
  Member,
  MemberActivity,
  MemberAvatarStateUrls,
  RuntimeLoginWarning,
  ModelCallWarning,
  MemberLifecycle,
  MemberActivateResult,
  MemberRelocateResult,
  MonitoringView,
  VersionView,
  ReleaseCheckView,
  BackupHealthView,
  SigningKeyView,
  ChannelStatusView,
  ChannelMigrationAskOutcome,
  DiskCleanupAskOutcome,
  LoreCleanupAskOutcome,
  BrowserChannelKeyView,
  SecretView,
  PasskeyView,
  PasskeyCeremonyView,
  SecretCreateInput,
  SecretUpdateInput,
  SharedDocView,
  SharedDocDetailView,
  SharedDocVersionView,
  SharedDocCreateInput,
  SharedDocReplaceInput,
  AuthStatusView,
  MfaEnrollView,
  MfaStateView,
  GlobalContextView,
  BootDocKind,
  BootDocView,
  DocumentKind,
  DocumentHistoryEntryView,
  DocumentHistoryView,
  DocumentRevisionView,
  DocumentSeedView,
  DiffPairView,
  RoleSummaryView,
  RoleDefView,
  InsightView,
  OnboardResultView,
  DeleteResultView,
  UninstallResultView,
  RuntimeLoginView,
  RuntimeLoginRuntime,
  RuntimeUpgradeView,
  RuntimeUpgradeRuntime,
  TeardownHereResultView,
  BootstrapResultView,
  MachineView,
  ReminderView,
} from "../types";

/**
 * A chat message in view-model form. Mirrors what the composer/thread render;
 * derived from `WireChatMessage` by the adapter. `ts` stays an epoch number
 * (presentation formats it) so we never fabricate a display string here.
 */
export interface ChatMessage {
  id: string;
  from: string;
  to: string;
  body: string;
  ts: number;
  /** The message's attachments (0..N; files + images mixed). Empty array ⇒ the
   * message carries none. Honest passthrough of the wire `attachments` list —
   * never fabricated. The old singular `attachment*` / `imageUrl` fields were
   * REMOVED (beta — no compat shims, no dual-read path). */
  attachments: ChatAttachmentView[];
  /** The reply card riding this message (`meta.reply_card_id`, stamped by the
   * server when an agent opens a card — the ask IS a chat message). Non-null ⇒
   * the thread renders the message as an inline reply card (B3); null ⇒ a
   * plain message. Honest passthrough — never fabricated. */
  replyCardId: string | null;
  /** Read-time join of the carried card's CURRENT status (`reply_card_status`):
   * `"waiting"` | `"answered"` | `"expired"`, or null when the message carries no card. Lets
   * the inline ChatReplyCard label its COLLAPSED row (待回覆 / 已回覆 / 已作廢)
   * WITHOUT a per-card GET.
   *
   * ⚠️ It used to say this field decides AT MOUNT whether to load eagerly
   * (waiting) or lazily (answered). It does not any more: since T-48
   * (`rc-d8844e709f42`) EVERY chat card mounts collapsed regardless of status
   * and fetches only on expand, so what this field decides is what the row SAYS
   * while nothing has been fetched. `TaskReplyCard` is unchanged.
   *
   * OPTIONAL so hand-built test fixtures stay valid (same precedent as
   * `ReplyCard.task`); the mapper always sets it (null when the wire carries
   * ""). */
  replyCardStatus?: "waiting" | "answered" | "expired" | null;
  /** The same join: the card is an external one (`reply_card_external`). */
  replyCardExternal?: boolean;
  /** The sender's DISPLAY name, resolved server-side from the roster (wire
   * `from_name`). `from` stays the ADDRESS and never changes meaning — this
   * rides ALONGSIDE it, never instead of it. `""` when the sender does not
   * resolve to a roster row: an HONEST empty, and a reader that back-fills the
   * id into it is fabricating a name. OPTIONAL so hand-built fixtures stay
   * valid (same precedent as `replyCardStatus`); the mapper always sets it. */
  fromName?: string;
  /** The addressee's DISPLAY name (wire `to_name`), resolved the same way and
   * carrying the same honest-empty rule as `fromName`. */
  toName?: string;
  /** `ts` rendered BY THE SERVER for a reader as `YYYY-MM-DD HH:MM:SS ±HH:MM`
   * in the server's own zone (wire `ts_display`).
   *
   * 🔴 The cockpit renders THIS STRING and never formats `ts` itself. A second
   * formatter here would be a second answer to "when was this" — and it would
   * be the WRONG one: the studio has no configured timezone, so a browser-side
   * format silently re-states the message in the viewer's zone while the agent
   * reading the same snapshot sees the server's. Same payload, two different
   * times. `""` outside the wake snapshot (`list_chat` does not render one). */
  tsDisplay?: string;
  /** COLLAPSE marker (wire `body_omitted_chars`): how many characters of THIS
   * message's body the wake snapshot folded away; `0` = the body is here in
   * full. The folded text is STILL ON THE SERVER — `get_chat` re-reads it.
   *
   * 🔴 This is NOT `MemberResumeSummaryView.chatEarlierOmitted`. That one
   * reports whole messages that are ABSENT from the payload. One shortened
   * message versus messages not carried at all — reading one as the other is
   * how a reader concludes it has seen a conversation it has not seen, so the
   * two must never share a word on screen. */
  bodyOmittedChars?: number;
  /** The reply card this message carries, FOLDED IN PLACE onto the message
   * that opened it (wire `card`) — so the decision reads IN the chat stream
   * rather than in a second, separately-joined card list. null ⇒ no card. */
  card?: ChatInlineReplyCardView | null;
  /** The id of the message this one is REPLYING TO (wire `reply_to`), or null
   * when it replies to nothing. It is the ONE fact about whether this message
   * is a reply, and it never goes away. It may name a message in ANOTHER
   * conversation (owner ruling, 2026-08-21). */
  replyTo?: string | null;
  /** WHAT this message is replying to (wire `reply_to_chat`) — the quoted
   * sender and a server-shortened line of what they said, rebuilt by the server
   * on every read, plus the reply's own `replyExcerpt` when it quoted a piece.
   * null when `replyTo` is null, and null ALSO when `replyTo` is set but the
   * quoted message no longer exists.
   *
   * 🔴 THE UI READS THIS AND NOTHING ELSE (T-4e95, owner ruling 2026-08-21).
   * There is no lookup, no fallback to the loaded window, no re-fetch and no
   * retry: either the snapshot is here or the original is gone, and "gone" is a
   * settled answer that renders as one fixed sentence. The shape this replaced
   * shipped the id alone and made the browser go and find the rest, which meant
   * a request that could fail, a temporary lie on screen while it had failed,
   * and a story about healing that lie later — three states that look identical
   * to the eye whether they are right or wrong. */
  replyToChat?: ChatReplyQuote | null;
  /** Epoch seconds the owner deleted this message (wire `deleted_ts`); `0` =
   * not deleted. Listings carry a deleted message only when asked
   * (`include_deleted`), body intact. OPTIONAL so hand-built fixtures stay
   * valid; the mapper always sets it. */
  deletedTs?: number;
  /** The AI tool the owner's message came through (`meta.via_mcp`); absent for
   * one typed in OffiCraft. */
  viaMcp?: string;
  /** The task this message belongs to (`meta.task_id`), or null. Task messages
   * cannot be deleted. OPTIONAL like `deletedTs`. */
  taskId?: string | null;
}

/** The quoted message a reply carries with it (wire `ChatReplyQuoteDTO`).
 *
 * `from` / `fromName` and `to` / `toName` are `ChatMessage`'s own convention:
 * the bare id is the ADDRESS and always present, the name beside it is `""` on
 * the reads that resolve no names (everything but the wake snapshot) — so the
 * thread resolves the name from its roster exactly as it does for any other
 * participant rather than trusting this one to be filled.
 *
 * 🔴 `to` IS THE QUOTED MESSAGE'S OWN ADDRESSEE, never the peer of the thread
 * the reply is drawn in. A quote may come out of another conversation entirely
 * (owner ruling 2026-08-21), and that is exactly when the two differ — which is
 * the case the field exists for. */
export interface ChatReplyQuote {
  id: string;
  from: string;
  fromName: string;
  to: string;
  toName: string;
  /** One line of the quoted body, already whitespace-collapsed and shortened BY
   * THE SERVER (the length is defined there and nowhere else). `""` is an
   * ordinary value — an attachment-only message has no text to quote. */
  content: string;
  /** The piece of the quoted message the REPLY selected (wire
   * `reply_excerpt`), verbatim as sent. Absent when the reply quoted the whole
   * message; when present, quote surfaces draw it instead of `content`. */
  replyExcerpt?: string;
  /** The quoted message was deleted; `content` and `replyExcerpt` are then
   * empty, so a quote never carries a deleted message's text. OPTIONAL so
   * hand-built fixtures stay valid; the mapper always sets it. */
  deleted?: boolean;
}

/** One reply card folded onto the chat message that opened it (view model of
 * `ChatInlineReplyCardDTO`) — the DECISION and nothing else: the options as
 * they were offered, which one was picked, the free text, and when. The card's
 * summary/body/kind/attachments are deliberately NOT here (the message this
 * rides on already carries the ask). */
export interface ChatInlineReplyCardView {
  /** The frozen quick-reply choices as offered, each carrying its OWN
   * `aiPick`. Empty for a card opened without options. */
  options: ReplyCardOption[];
  /** Indices into `options` of EVERY option that was circled; null when
   * answered with free text only, or not answered yet. Deduped + ascending as
   * the server stored it. */
  answerOptionIdxs: number[] | null;
  /** The free-text answer; "" when none was given. */
  answerText: string;
  /** The passage of the card's question the answer quotes; absent when none. */
  answerReplyExcerpt?: string;
  /** Epoch seconds the card was answered; 0 while still waiting. */
  answeredTs: number;
  /** `answeredTs` rendered by the SERVER in the same full date + time + offset
   * form as `ChatMessage.tsDisplay`, for the same reason. "" while unanswered.
   * The cockpit prints it as given and never re-formats `answeredTs`. */
  answeredAtDisplay: string;
  /** Present only when someone outside OffiCraft answered; the member's
   * snapshot carries the length of that person's text, never the text. */
  externalAnswer?: {
    notice: string;
    optionIdxs: number[] | null;
    textChars: number;
    /** How many files came with it. */
    attachments: number;
    secretProvided: boolean;
  };
}

/** ONE attachment on a chat message, in view-model form. `url` is the served
 * GET path (`/api/chat/attachment/<id>`): the server serves an image inline and
 * a non-image as a download (Content-Disposition: attachment). */
export interface ChatAttachmentView {
  /** Opaque attachment blob id. */
  id: string;
  /** Optional backing chat attachment id when `id` is a UI entity key. */
  backingAttachmentId?: string;
  /** Served GET path for the blob (gated — render via authedAttachmentUrl). */
  url: string;
  /** Original upload filename (for the download-chip label); "" when none. */
  filename: string;
  /** The blob's OWN name, when it differs from the DISPLAY name in `filename`
   * above — a task artifact pinned under a human title is the case that has
   * one (`name` = 「稽核報告」, blob = `audit-2026-09.md`).
   *
   * 🔴 FOR CONTENT-TYPE DETECTION ONLY, never for display. It is the extension
   * a reader needs when the mime cannot answer (`application/octet-stream`),
   * and a display name has no extension in it.
   *
   * Absent ⇒ `filename` IS the blob's name, which is the case for every chat
   * attachment: there the two were never separate things. */
  blobFilename?: string;
  /** Stored blob mime. */
  mime: string;
  /** true ⇒ render inline `<img>`; false ⇒ render a download chip. */
  isImage: boolean;
}

/** ONE flattened gallery row (`GET /api/chat/attachments?with=<member_id>`):
 * an attachment plus its message's sender identity + send time, spanning the
 * member's WHOLE perspective — owner↔member both directions AND the member's
 * inter-agent conversations. `fromName` is the server-resolved display name
 * ("" for the owner — the UI renders its own 「我」 label — and for an
 * unresolvable sender; never fabricated). */
export interface GalleryAttachment extends ChatAttachmentView {
  /** The carrying message id (stable row key). */
  messageId: string;
  /** Verified sender id ("owner" or a member id). */
  from: string;
  /** Server-resolved sender display name; "" ⇒ owner / unresolvable. */
  fromName: string;
  /** Addressee id. */
  to: string;
  /** Message send time (epoch seconds). */
  ts: number;
}

/**
 * A per-conversation read receipt in view-model form. Mirrors one
 * `domain.ChatReadReceipt`: `readerId` has read this conversation with `peerId`
 * up to `lastReadTs` (a monotonic last-read watermark). The chat UI reads these
 * to show a "read ✓" badge on the owner's own messages once the peer's watermark
 * covers them.
 */
export interface ChatReadReceipt {
  readerId: string;
  peerId: string;
  lastReadTs: number;
}

/**
 * What `markChatRead` answers (T-133). NOT a `ChatReadReceipt`: the write route
 * used to hand back the READ surface, of which the caller already knew every
 * field — the reader is the caller and the watermark is the number just sent.
 * `advanced` is the part it could not know: the watermark is monotonic, so a
 * stale report is a 200 that changed nothing, and `lastReadTs` is what is in
 * force AFTER that clamp.
 */
export interface ChatMarkReadReceipt {
  peerId: string;
  lastReadTs: number;
  advanced: boolean;
}

export interface ChatSearchPage {
  messages: ChatMessage[];
  /** Absent when there is nothing older to fetch. */
  nextCursor?: string;
  /** Matches in the whole conversation, not just this page. */
  matchCount: number;
}

/** Page size of a conversation keyword search. */
export const CHAT_SEARCH_PAGE_SIZE = 30;

/** The scrollback keyset cursor (T-bf82): the (ts, id) of the OLDEST message
 * the caller already holds — `listChat` with this returns the page strictly
 * OLDER than that point. Composite on purpose: `ts` (epoch REAL) can collide,
 * so the message id tie-breaks; messages are immutable, so a cursor stays
 * valid forever. */
export interface ChatCursor {
  beforeTs: number;
  beforeId: string;
}

/** The T-48 anchor window: locate ONE message by its id and page outwards from
 * it. Both ends are INCLUSIVE and both take a message id (not a (ts, id)
 * keyset), which is what makes them usable from a link that only carries an id.
 *
 * `startId` walks TOWARDS THE NEWEST — the anchor plus the `limit`-1 messages
 * that FOLLOW it. That direction is the one `before_ts`/`before_id` cannot
 * express at all, and its absence is why "跳到原訊息" used to have to guess.
 * `endId` walks TOWARDS THE OLDEST — the anchor plus the `limit`-1 before it.
 * Either answer still comes back oldest→newest.
 *
 * Given TOGETHER the pair bounds one window; `limit` still caps it and the
 * truncation happens at the `startId` (older) end, i.e. the window stays
 * anchored on `endId`. Contradictory pairs, an unknown id, mixing these with
 * `before_ts`/`before_id`, and a `limit` outside 1..200 are all errors on the
 * server — never a quietly empty page. */
export interface ChatAnchor {
  startId?: string;
  endId?: string;
}

/** An attachment carried on a posted chat message, task message or reply-card
 * answer: the id `uploadAttachment` answered for a file already uploaded. */
export interface ChatAttachmentInput {
  id: string;
}

/** Browser-owned Web Push endpoint. These are encryption keys from the
 * PushSubscription API, never owner credentials. */
export interface PushSubscriptionInput {
  endpoint: string;
  expirationTime: number | null;
  keys: { p256dh: string; auth: string };
}

/** ONE frozen quick-reply choice, in view-model form. `aiPick` is the ONLY
 * carrier of "the AI recommends this one" — it replaced the positional
 * `options[0]` convention, so a chip must read THIS flag and never its own
 * index. */
export interface ReplyCardOption {
  text: string;
  aiPick: boolean;
}

/** The stored answer on an ANSWERED reply card, in view-model form.
 * `optionIdxs` is null for a pure free-text answer, otherwise the deduped,
 * ascending indices into the card's `options` of EVERY circled option;
 * `attachments` are served refs into the shared chat-attachment store (render
 * like chat attachments). */
export interface ReplyCardAnswer {
  optionIdxs: number[] | null;
  text: string;
  /** The passage of the card's question this answer quotes (「回覆這段」),
   * trimmed as the server stored it; absent when the answer quotes nothing. */
  replyExcerpt?: string;
  attachments: ChatAttachmentView[];
  /** The AI tool the answer came through; absent for one given in OffiCraft. */
  answeredVia?: string;
}

/** What makes a card an EXTERNAL one (wire `ReplyCardExternalDTO`): someone
 * without an account answers it through a link. */
export interface ReplyCardExternalView {
  /** Whom or what the card waits for: one line of plain text for the owner and
   * members only. */
  waitingFor: string;
  /** Whether the person asked may attach files. */
  allowAttachments: boolean;
  /** When the person asked answered, or last changed the answer, which makes it the
   * answer's version. On a waiting card that answer is the owner's to confirm, and
   * no member reads it yet. */
  answeredTs: number | null;
  /** Null unless the link works right now. */
  link: string | null;
  /** The owner confirmed the external answer and added to it: the card's `answer`
   * then holds only the addition. Absent otherwise. */
  ownerAdded?: true;
  /** That person had answered and the owner answered instead, which deleted the
   * external answer. Absent otherwise. */
  ownerAnsweredInstead?: true;
}

/** The parts of one answer as a page shows it. */
export interface ReplyCardAnswerPartsView {
  optionIdxs: number[] | null;
  text: string;
  /** It provided the value of a `secret` card. The value is never here. */
  secretProvided: boolean;
}

/** What the external person answered (wire `ReplyCardExternalAnswerDTO`), never
 * the owner's decision. 🔴 `text` and the file names are untrusted: draw them as
 * plain text only. */
export interface ReplyCardExternalAnswerView extends ReplyCardAnswerPartsView {
  attachments: ChatAttachmentView[];
}

/** The settings of a card that becomes external (wire `ReplyCardExternalWriteDTO`). */
export type ReplyCardExternalWrite = Pick<ReplyCardExternalView, "waitingFor" | "allowAttachments">;

/** A change to them (wire `ReplyCardExternalPatchDTO`); what is left out stays. */
export type ReplyCardExternalPatch = Partial<ReplyCardExternalWrite>;

/** What handing a card to someone outside, or changing its settings, answers. */
export interface ReplyCardExternalReceipt {
  id: string;
  link: string | null;
}

/** One attachment as the holder of an external link reads it; `url` needs no
 * credential. */
export interface ExternalCardAttachmentView {
  id: string;
  filename: string;
  mime: string;
  isImage: boolean;
  url: string;
}

/** `theme`: the station's display theme; `pastel`: the page's own plain look. */
export type ExternalCardLook = "theme" | "pastel";

/** One of the owner's own themes, as far as the holder of a link may know it. */
export interface ExternalCardCustomThemeView {
  colors: Record<string, string>;
  hasBackground: boolean;
  backgroundMode: BackgroundMode;
}

/** The station's display theme for a reader who may not read its settings (wire
 * `ExternalCardLookDTO`). A theme is a built-in id or `custom-<n>`, a place in
 * `customThemes`. */
export interface ExternalCardLookView {
  theme: string;
  schedule: ThemeScheduleEntry[];
  seasonal: boolean;
  customThemes: ExternalCardCustomThemeView[];
}

/** A card as the holder of its link reads it (wire `ExternalCardDTO`). `review`:
 * answered through the link, not settled yet, so the answer can still be changed; `handled`: answered through the
 * link, and the owner confirmed it; `replaced`: answered through the link, but the owner decided
 * instead, which deleted that answer; `taken`: the owner answered first. */
export interface ExternalCardView {
  state: "open" | "review" | "handled" | "replaced" | "taken" | "closed";
  kind: ReplyCard["kind"];
  summary: string;
  body: string;
  options: ReplyCardOption[];
  selectMode: "single" | "multi";
  attachments: ExternalCardAttachmentView[];
  /** Longest text an answer may carry, in Unicode characters after trimming. */
  textMaxChars: number;
  /** How much may be attached to the answer; null when nothing may be. */
  attachmentLimits: AttachmentLimits | null;
  /** What was answered through the link; null when nothing was. */
  externalAnswer: ExternalCardAnswerView | null;
  /** Null when the page keeps the plain look. */
  look: ExternalCardLookView | null;
}

export interface AttachmentLimits {
  maxCount: number;
  /** Per file. */
  maxBytes: number;
}

/** The answer as the person who gave it reads it: their files can be named, not opened. */
export interface ExternalCardAnswerView extends ReplyCardAnswerPartsView {
  /** Which version of the answer this is: every change gets a later one. */
  answeredTs: number;
  attachments: ExternalCardAnswerFileView[];
}

export interface ExternalCardAnswerFileView {
  filename: string;
  /** In bytes. */
  size: number;
}

export interface ExternalCardAnswerInput {
  optionIdxs?: number[];
  text?: string;
  files?: { file: Blob; filename: string }[];
  /** `answeredTs` of the answer this one replaces whole; left out for the first. */
  replaces?: number;
  /** Which files of that answer stay, by their place in its `attachments`; the others
   * are deleted. */
  keepAttachmentIdxs?: number[];
}

/** Where a `secret` card's value stands (wire `ReplyCardSecretDTO`). Never the value. */
export interface ReplyCardSecretView {
  state: "waiting" | "provided" | "retrieved" | "replied" | "expired";
  providedTs: number | null;
  retrievedTs: number | null;
  /** When the value is destroyed; null when there is none to destroy. */
  expiresTs: number | null;
}

/**
 * One reply card (請示卡) in view-model form. `status` is the closed set
 * `waiting` | `answered` | `expired` — the only transitions are
 * waiting→answered via an answer (the owner's positive close; no generic
 * close/skip surface anywhere) and waiting→expired via the expire action, open to
 * the card's own author as well as the owner / an admin agent (作廢 — NOT an
 * answer; terminal, no reopen; T-1b88 widened T-6020's admin floor); a revised answer
 * (重新決定) keeps `answered`. Each entry of `options` carries its own
 * `aiPick` (position means nothing) and `selectMode` says how many of them the
 * owner may circle. `chatMessageId` links the chat message the card rides in —
 * the jump-to-origin anchor (B3 uses it to locate + highlight the message in
 * the member's chat; B2 only navigates to the chat room). `answeredTs`/
 * `answer` are null unless answered; `expiredTs` is null unless expired.
 */
export interface ReplyCard {
  id: string;
  /** The initiating member id (verified JWT sub at create time). */
  from: string;
  /** "decision" (needs the owner's call) | "action" (needs the owner to act) |
   * "secret" (asks the owner for one value only the author can retrieve). */
  kind: string;
  summary: string;
  body: string;
  options: ReplyCardOption[];
  /** How many options the owner may circle: "single" (at most one — a second
   * pick REPLACES the first) | "multi" (toggle any number). A separate axis
   * from `kind`, which says what the owner must DO. */
  selectMode: "single" | "multi";
  status: "waiting" | "answered" | "expired";
  /** QUESTION-side attachments the initiator opened the card with (T-5e8a) —
   * served refs into the shared chat-attachment store, rendered like chat
   * attachments on every card face regardless of status. Always an array
   * ([] when none), same posture as `answer.attachments`. */
  attachments: ChatAttachmentView[];
  createdTs: number;
  answeredTs: number | null;
  /** Epoch seconds of the expire action (whoever pressed it — the card's author,
   * the owner, or an admin agent); null unless expired.
   * OPTIONAL so hand-built test fixtures stay valid (same precedent as
   * `task`); the mapper always sets it. */
  expiredTs?: number | null;
  chatMessageId: string;
  answer: ReplyCardAnswer | null;
  /** The task this ask was armed from (a task gate, wire `task` — SPEC §3.6
   * 請示 → 任務跳轉): the jump anchor id + the type for the 精簡任務資訊 row.
   * Absent/null ⇒ a pure chat ask (no task info, no jump). OPTIONAL so
   * hand-built test fixtures stay valid (same precedent as Member.roleName);
   * the mapper always sets it (null when the wire carries none). */
  task?: TaskRefView | null;
  /** The owner's 延後: epoch seconds the card stays out of the badge and the
   * waiting list until. The server sends it only on a waiting card while that
   * time is ahead; null otherwise. OPTIONAL for hand-built fixtures; the mapper
   * always sets it. */
  snoozedUntilTs?: number | null;
  /** Present only on a `secret` card. */
  secret?: ReplyCardSecretView | null;
  /** Present only on an external card. */
  external?: ReplyCardExternalView | null;
  /** What the external person answered. It is the card's answer while `answer` is
   * null or only adds to it (`external.ownerAdded`): once the owner answers
   * instead, `answer` holds that and this stays for the owner to read. */
  externalAnswer?: ReplyCardExternalAnswerView | null;
}

/**
 * ONE ROW of a reply-card PANE (`GET /api/reply-cards`, wire
 * `ReplyCardListItemDTO`) — the list's ONLY shape since the `?view=full`
 * projection was removed (owner 2026-09-07).
 *
 * 🔴 IT IS NOT A `ReplyCard` AND MUST NEVER BE WIDENED INTO ONE. The body, the
 * full option text, the untruncated answer, the question attachments and the
 * chat anchor are simply not on this wire, so a row cannot render a card: the
 * pane draws these rows COLLAPSED and reads `getReplyCard` for the ONE card the
 * owner opens. Keeping the two types apart is what makes that impossible to get
 * wrong silently — a fabricated `body: ""` on a row would render as a card with
 * its question missing and nothing thrown.
 *
 * The answered row's decision digest is deliberately NOT mapped beyond whether
 * there is one (`ownerAnswered`): nothing renders it (the expanded card is the
 * full read), and an unrendered field would only invite somebody to render it
 * and get a preview where the answer belongs.
 */
export interface ReplyCardRow {
  id: string;
  /** The initiating member id — the 開卡人 axis and the identity row. */
  from: string;
  /** "decision" | "action" | "secret". */
  kind: string;
  /** The ask's title: what the collapsed row shows. */
  summary: string;
  status: "waiting" | "answered" | "expired";
  createdTs: number;
  answeredTs: number | null;
  /** Epoch seconds of the expire action; null unless expired. OPTIONAL for the
   * same reason `ReplyCard.expiredTs` is — hand-built fixtures. */
  expiredTs?: number | null;
  /** The task this ask was armed from; null/absent ⇒ a pure chat ask. */
  task?: TaskRefView | null;
  /** Same field as `ReplyCard.snoozedUntilTs`. */
  snoozedUntilTs?: number | null;
  /** Same field as `ReplyCard.secret`. */
  secret?: ReplyCardSecretView | null;
  /** Present only on an external card. */
  external?: ReplyCardExternalView | null;
  /** The answer is the owner's own, not one he confirmed for someone outside,
   * whether or not he added to it.
   * Absent on hand-built rows, where it reads as false. */
  ownerAnswered?: boolean;
}

/** What `PUT /api/reply-cards/{id}/snooze` answers: the snooze as stored. */
export interface ReplyCardSnoozeReceipt {
  id: string;
  snoozedUntilTs: number | null;
}

/** What the three reply-card WRITES answer (wire `ReplyCardReceiptDTO`, T-91):
 * ONLY the transition the write performed. The question, its options, its
 * attachments and its task ref are NOT decided by answer/re-answer/expire, so
 * they stopped riding the response — fold this into the card already on screen
 * via `lib/replyCardReceipt.ts`'s `mergeReplyCardWrite` rather than treating it
 * as a card. It is deliberately NOT a subtype of `ReplyCard`: making it one
 * would let a receipt be stored where a card is rendered, which is exactly the
 * silent blanking this shape exists to make impossible. */
export interface ReplyCardWriteReceipt {
  id: string;
  status: "waiting" | "answered" | "expired";
  answer: ReplyCardAnswer | null;
  answeredTs: number | null;
  expiredTs: number | null;
  /** `answer` only adds to the external answer this write confirmed. */
  ownerAdded?: true;
}

/** The LIGHT task reference riding a reply card that names a task (wire
 * TaskRefDTO). `id` is the #tasks jump anchor and, on the 請示 page's task row,
 * the task number shown (the number IS the id); the inline chat card still
 * shows only the title. */
export interface TaskRefView {
  id: string;
  typeKey: string;
  title: string;
  /** The task's own status / priority / due date / due-soon lead, read by the
   * server when the response was built (a later task change shows on the next
   * read). OPTIONAL for hand-built fixtures; the mapper always sets them. */
  status?: string;
  priority?: string;
  dueTs?: number | null;
  dueSoonLeadMinutes?: number | null;
}

/** The owner's answer to a reply card: the quick-reply `optionIdxs` and/or
 * free `text`, plus optional staged `attachments` (same input shape + limits as
 * chat attachments). At least one of the three must be present — the server
 * rejects an empty answer (400), and an EMPTY `optionIdxs` list counts as empty
 * rather than as an answer, so a caller with nothing circled omits the field
 * instead of sending `[]`. Order and duplicates do not matter to the server
 * (it stores the list deduped + ascending), but the cockpit sends it already
 * sorted so two owners who ticked the same boxes in different orders produce a
 * byte-identical body. */
export interface ReplyCardAnswerInput {
  optionIdxs?: number[];
  text?: string;
  /** The selected passage of the card's question. Not an answer on its own,
   * and a re-answer without it stores an answer that quotes nothing. */
  replyExcerpt?: string;
  attachments?: ChatAttachmentInput[];
}

/** What the owner adds to an external answer he confirms: an answer without
 * options. A `replyExcerpt` alone is refused (400). */
export type ReplyCardAdditionInput = Omit<ReplyCardAnswerInput, "optionIdxs">;

/** Mirrors `ReplyCardCountDTO`. `waiting` drives the nav badge; `answered` +
 * `expired` are the recently-answered / recently-expired (24h) counts. */
export interface ReplyCardCounts {
  waiting: number;
  answered: number;
  expired: number;
  /** When `waiting` next changes by itself (the earliest snooze running out);
   * null when nothing is snoozed. OPTIONAL for hand-built fixtures. */
  waitingNextChangeTs?: number | null;
}

// ── Tasks (M3 任務卡) view models ─────────────────────────────────────────────

/** One workflow node of a task timeline, in view-model form. `status` is the
 * closed set `pending` | `in_progress` | `waiting_owner` | `waiting_external` |
 * `done` | `superseded`. `isGate` marks an approval step (declared in the plan,
 * or set for good by the server once a reply card is bound); `replyCardId` is
 * the latest bound card. `startedTs`/`finishedTs` are 0 until real. */
export interface TaskStepView {
  id: string;
  name: string;
  /** Definition of Done — the node's acceptance criterion. */
  dod: string;
  status: string;
  isGate: boolean;
  /** "" ⇒ no card bound yet; non-empty ⇒ the latest bound M2 reply card. */
  replyCardId: string;
  /** Read-time join of the bound card's CURRENT status (`reply_card_status`):
   * `"waiting"` | `"answered"` | `"expired"`, or null when the step carries no card. Lets the
   * task-embedded TaskReplyCard decide AT MOUNT whether to load eagerly
   * (waiting) or lazily (answered — collapsed one-line summary, fetch on
   * expand) WITHOUT a per-card GET. OPTIONAL so hand-built test fixtures stay
   * valid; the mapper always sets it. */
  replyCardStatus?: "waiting" | "answered" | "expired" | null;
  /** The same join: the card is an external one (`reply_card_external`). */
  replyCardExternal?: boolean;
  /** One-line reason the step is parked in `waiting_external`; "" otherwise
   * (T-9ca5). The task's display `waitingReason` mirrors the highest-priority
   * waiting step's reason. OPTIONAL so hand-built fixtures stay valid (the
   * replyCardStatus precedent); the mapper always sets it. */
  waitingReason?: string;
  /** How many characters of working note this step has ON THE SERVER (T-66).
   *
   * 🔴 THE NOTE TEXT IS NOT ON THIS VIEW MODEL, and that is the whole shape of
   * the ticket (owner rc-4c8065fb30a5:「整個拿掉…座艙改成點開才抓」). The task
   * read no longer carries it, so this number is what the card has to work
   * from: `> 0` draws the 備註 entry, `0` draws nothing because the step
   * genuinely has none. The text arrives from `getTaskStep` when someone opens
   * it. A component that wants to SHOW a note and finds only this number is
   * being told, correctly, to go and fetch it.
   *
   * OPTIONAL so hand-built fixtures stay valid (the replyCardStatus
   * precedent); the mapper always sets it. */
  noteSizeChars?: number;
  /** Non-empty ⇒ this leaf runs inside a parallel stage (同時進行 · N 項並行);
   * consecutive steps sharing the group render as one parallel block. */
  parallelGroup: string;
  orderIdx: number;
  startedTs: number;
  finishedTs: number;
  /** The server's answer at the time of the read; null = the step has not
   * started. OPTIONAL so hand-built fixtures stay valid; the mapper always sets it. */
  waitedBeforeStartSecs?: number | null;
  /** The server's answer at the time of the read; null = the step was never
   * marked started. OPTIONAL like `waitedBeforeStartSecs`. */
  workedSecs?: number | null;
}

/** ONE step in FULL (T-66) — what `getTaskStep` answers, and the only place the
 * cockpit ever holds a step note's text. Everything a `TaskStepView` carries,
 * plus the `note` itself and the two size numbers.
 *
 * `detailLevel` is carried across from the wire rather than dropped: it is the
 * payload's own statement that this is the whole step, the mirror of the task
 * view's `"summary"`. Keeping it means a caller that somehow received the wrong
 * projection can say so instead of silently rendering a blank note. */
export interface TaskStepDetailView extends TaskStepView {
  detailLevel: string;
  note: string;
  noteSizeChars: number;
  noteCapChars: number;
}

/**
 * One task (M3 任務卡) in view-model form. `status` is the SERVER-DERIVED closed
 * set (`not_started` | `in_progress` | `waiting_owner` | `waiting_external` |
 * `ready_for_done` | `done` | `terminated` | `duplicated`; the last three
 * terminal, and `ready_for_done` — a finished plan nobody has closed yet — is
 * NOT one of them) — `reassigning` is NOT a status any more (it moved to the
 * orthogonal `lock`, T-9ca5);
 * `priority` is `high` | `mid` |
 * `low` | `frozen` (凍結 is a priority, NOT a status). `executorKind`
 * "outsource" with an EMPTY `executorId` is the transient unassigned state
 * (只有外包任務會經歷). `progressDone`/`progressTotal` are the SERVER-computed
 * leaf counts — the UI never recomputes progress from steps. `deps` are
 * blocking task IDS (display markers only — a blocked task stays in_progress).
 */
/** One entry of {@link TaskView.depTasks} — a blocking task resolved to what the
 * dep row shows (wire `TaskDepRefDTO`, T-a3e4). `taskNo` is filled even for a
 * dep whose task is gone — it IS the id (T-5291), so naming the dep never
 * needed the dep's row to exist; `title`/`status` are "" in exactly that case,
 * and the row then says 查無此任務 rather than inventing a status. */
export interface TaskDepRefView {
  id: string;
  taskNo: string;
  title: string;
  status: string;
}

/** `GET /api/tasks/count`: the nav badge's open count + the unfiltered total
 * (T-a3e4 — what makes 目前沒有任務 an honest claim under a filtered list). */
export interface TaskCountView {
  open: number;
  total: number;
  /** Open tasks whose due date has passed. */
  overdue: number;
  /** Open tasks inside their due-soon lead (the task's own, else the
   * workspace's), not yet passed. */
  dueSoon: number;
  /** When `overdue`/`dueSoon` next change on their own (epoch seconds); null
   * when no open task has a future due date. */
  dueNextChangeTs: number | null;
}

/** How the 任務 page splits its list into lanes (`group_by`). */
export type TaskGroupBy = "none" | "due" | "priority" | "executor" | "type" | "status";

/** The 任務 page's filter, asked of the server by both the list and the count
 * (`GET /api/tasks`, `GET /api/tasks/count`). Every set ANDs with the others;
 * an empty or omitted set is no constraint. `executors` keys are
 * `outsource` / `unassigned` / a staff member id, `types` a type_key or
 * `adhoc`, `due` `overdue` / `soon`. `lane` picks one lane of `groupBy`. */
export interface TaskPageQuery {
  statuses?: string[];
  executors?: string[];
  types?: string[];
  due?: string[];
  ids?: string[];
  q?: string;
  groupBy?: TaskGroupBy;
  lane?: string;
}

/** `GET /api/tasks/count` asked with the page's filter: the badge counts as
 * {@link TaskCountView}, plus the server's counts for that list. */
export interface TaskPageCountView extends TaskCountView {
  /** 負責人 option counts over the statuses / types / due / q scope — the
   * executor and id axes left out; a zero count is absent. */
  executorCounts: Record<string, number>;
  /** The non-empty lanes in display order (empty under `groupBy` none). */
  lanes: { key: string; count: number }[];
  listTotal: number;
  /** The server time the due buckets were judged at. */
  now: number;
  /** When the filtered list, its counts or its lanes next change with no task
   * write (epoch seconds on the server's clock); null when never. */
  listDueNextChangeTs: number | null;
}

/**
 * The executor track a task runs on — the closed set the server enforces
 * (`task.executor_kind`, and the same word `reassigned_from_kind` speaks).
 *
 * It is ONE word for ONE thing as of T-101: the roster calls a permanent member
 * `staff`, and the task side used to call the identical distinction `member`, kind-vocab-guard:legacy
 * so an agent reading both in one turn had to guess whether `member` named a
 * third kind of身分. The task side was renamed to match. `warden` is absent on
 * purpose — machines never execute tasks.
 *
 * Every field on this axis is typed as this union rather than `string` so a
 * stale spelling fails to COMPILE. A bare `string` lets `x === "member"` keep
 * type-checking forever while being false at runtime, which renders the wrong
 * branch and reports nothing.
 */
export type TaskExecutorKind = "staff" | "outsource";

export interface TaskView {
  id: string;
  /** The task NUMBER, which IS `id` (T-5291): the wire sends it and the card
   * shows it verbatim, so what a human copies off the screen is exactly what
   * `#tasks/<id>` and MCP `get_task(task_id)` accept. It used to be a four-hex
   * projection ("T-7d40") that was display-only and could never be pasted
   * back; that projection is gone. Kept as its own field because it is what
   * the SERVER sends (`task_no`) — not because it differs from `id`. */
  taskNo: string;
  title: string;
  /** The task type / playbook key; "" ⇒ 自由代辦 (ad-hoc). */
  typeKey: string;
  description: string;
  status: string;
  /** ORTHOGONAL handover lock (T-9ca5): "" | "reassigning". A reassigned task
   * keeps its honest DERIVED `status` (e.g. in_progress) and carries
   * `lock="reassigning"` until the new executor claims it — `reassigning` is no
   * longer a `status` value. The cockpit's 轉派中 indicator keys off THIS, not
   * status. Optional-additive: the mappers always set it, but it post-dates many
   * fixtures, so it stays optional (read as `?? ""`). */
  lock?: string;
  priority: string;
  /** The executor track. A UNION, not a bare string, ON PURPOSE (T-101): it is
   * the closed set the server enforces, so a stale spelling anywhere in the SPA
   * stops compiling instead of comparing false at runtime and rendering the
   * wrong branch in silence. Renamed from "member" to "staff" so the task side kind-vocab-guard:legacy
   * and the roster side say one word for one thing. */
  executorKind: TaskExecutorKind;
  /** Member id / outsource worker id; "" under kind=outsource ⇒ unassigned. */
  executorId: string;
  /** The verified token sub of whoever created the task: a member id, an
   * outsource worker id, or the literal "owner". "" on tasks created before
   * the server stored a creator (老任務) — the card renders that as "—". */
  creatorId: string;
  /** The PREDECESSOR the task was last handed over from (T-ba04 轉派交接): a
   * member id or an outsource worker id. "" when the task was never reassigned
   * — the card then shows no 前任 row. Optional-additive (T-ba04): the mappers
   * always set it, but the field post-dates many test fixtures, so it stays
   * optional to avoid a churn of unrelated fixture edits (read as `?? ""`). */
  reassignedFrom?: string;
  /** The kind of {@link reassignedFrom} ("staff" | "outsource"), so the card
   * resolves the id the right way (roster name vs outsource codename). "" when
   * reassignedFrom is "". Optional-additive — see {@link reassignedFrom}. */
  reassignedFromKind?: TaskExecutorKind | "";
  /** The manual-derived identity key value (dedupe key); "" for ad-hoc. When
   * the value is a URL the badge renders an external link (spec 識別鍵). */
  dedupeKey: string;
  /** Blocking task IDS (被依賴擋住, 可多筆). The card prints each id as-is —
   * task_no IS the id (T-5291), so there is no display conversion. */
  deps: string[];
  /** The SERVER's resolution of every id in {@link deps} (wire `dep_tasks`,
   * T-a3e4): one entry per dep, same order, carrying what the 「等 <task id> <標題>」
   * row prints. The card renders straight from this — it no longer
   * looks deps up in the loaded task list, which is why the page no longer has
   * to download the closed population just so a finished blocker can be named.
   *
   * 🔴 THREE states, and they are not interchangeable: an entry with a
   * `status` is a resolved dep; an entry whose `status` is "" is a dep whose
   * task is GONE (查無此任務); the whole field being `undefined` means the
   * SERVER did not resolve deps at all (a pre-T-a3e4 server, or a hand-built
   * fixture) — that is "cannot name it yet", NOT "does not exist". This is the
   * same honesty split `closedLoaded` used to carry, moved to where the fact
   * actually lives. Optional-additive: the mappers pass the wire field through
   * verbatim, absent stays absent. */
  depTasks?: TaskDepRefView[];
  /** One-line reason while status is waiting_external; "" otherwise. */
  waitingReason: string;
  /** The ORIGINAL task's id this one duplicates; "" unless status is
   * "duplicated". The card renders "重複於 <task id>" as a link that jumps to it —
   * depth-1 by construction, so the link always resolves in one hop. */
  duplicateOf: string;
  createdTs: number;
  updatedTs: number;
  /** Epoch when the task closed (done/terminated/duplicated); null while open. */
  closedTs: number | null;
  /** Due date, epoch seconds; null = none. Optional only so hand-built
   * fixtures stay valid — the mappers always set it. */
  dueTs?: number | null;
  /** Minutes before `dueTs` the task counts as due soon; null = the workspace
   * setting applies. Optional for the same reason as `dueTs`. */
  dueSoonLeadMinutes?: number | null;
  /** Who forced this task closed and why (wire `forced_done_by` /
   * `forced_done_reason`, T-182 — surfaced on the card by T-192). Non-empty
   * ONLY on a task closed through `force_task_done`; a task that closed itself
   * through `mark_task_done` carries "" on both, which is exactly how the card
   * tells the two apart.
   *
   * 🔴 THE LIGHT LIST DOES NOT CARRY THEM. `TaskListItemDTO` declares neither
   * field (`spec/openapi.json`), so `toTaskListItem` sets neither and they read
   * `undefined` on every collapsed row that has not been hydrated. That is NOT
   * the same as "" — "" is the server saying "this close was not forced", while
   * `undefined` is "this projection does not answer the question", and the card
   * must not print 強制結案 information from a projection that cannot deny it.
   * Optional for that reason, and the card renders the row only on a truthy
   * `forcedDoneBy` (so `undefined` renders nothing, never a blank 強制結案 row).
   *
   * The reason may be "" on a task that IS force-closed: the owner's ruling
   * rc-a92a6252c3bd made it optional server-side. `forcedDoneBy` is the carrier
   * of "this was forced"; the reason never was. */
  forcedDoneBy?: string;
  forcedDoneReason?: string;
  progressDone: number;
  progressTotal: number;
  steps: TaskStepView[];
  /** Number of pinned deliverables — the collapsed card's 「產物 N」 badge (0 ⇒
   * badge hidden), and since T-92 the ONLY thing a task response says about
   * them. BOTH projections now read it from the server's `artifact_count`: the
   * light list always did, and the full task carries the same field instead of
   * an array whose length the card had to take.
   *
   * 🔴 THERE ARE NO ARTIFACT ROWS ON THIS VIEW MODEL AT ALL (T-92, owner
   * rc-15016959ad4d:「只有 ID 好像也沒用」). T-66 had already cut them to id +
   * label; the ids went too, because a caller holding one is about to act on
   * that artifact and needs the whole row anyway. `listTaskArtifacts` answers
   * the whole ticket in one call — which is what `TaskArtifactsPopover` does the
   * moment someone opens it, and has done since before this change.
   *
   * OPTIONAL so hand-built fixtures stay valid; the mapper always sets it. */
  artifactCount?: number;
}

/** ONE pinned deliverable on a task's artifact set (T-3dc5, narrowed by T-92),
 * in view-model form. `kind` is the closed set file|image|link, and EVERY kind
 * is backed by a chat-attachment blob. For file/image, `url` is the blob serve
 * path and `mime` is that blob's content type (render it exactly like a chat
 * attachment). For link, `url` is the external address read out of that link's
 * `text/uri-list` blob, whose `mime` is `text/uri-list`. `filename`, `isImage`,
 * `attachmentId` and the old single `label` are all GONE FROM THIS ROW — and
 * for `attachmentId` read that literally: it is gone from THIS VIEW MODEL, not
 * from the wire. It came back to the wire under owner rc-91e29b576ad8 and this
 * adapter simply does not map it. The rest of the sentence is unchanged: `name`
 * replaces the label (server-derived, never empty), the filename is what that
 * derivation reads, and isImage is a prefix test on `mime`. Honest passthrough —
 * never fabricated. */
export interface TaskArtifactView {
  id: string;
  kind: "file" | "image" | "link";
  /** Where the content is — ONE meaning on all three kinds since T-92: the blob
   * serve path for a file/image, the external address for a link. */
  url: string;
  /** The display name. NEVER EMPTY on the wire — the server derives one from
   * the blob's filename, the link target, or the id when the row has no stored
   * name — so a renderer needs no fallback of its own any more. */
  name: string;
  /** The prose half of what used to be one `label`. May be empty, and MAY BE
   * LONGER than the 256-rune write cap: that cap binds new writes only and
   * never touched the migrated values, so never size anything on it. */
  description: string;
  /** The blob's content type. 🔴 LOAD-BEARING: `kind: "file"` covers .md, .pdf
   * and .zip alike, so this is the only field the preview can tell them apart
   * by — `MarkdownPreviewOverlay` makes four separate decisions with it. */
  mime: string;
  createdTs: number;
  createdBy: string;
  /** The BLOB's own name — what the bytes arrived as, NOT what the deliverable
   * is called (`name` is that, and since T-92 it is usually a human sentence).
   * "" for a link, and "" when a file/image's blob is gone: honest-empty, never
   * fabricated.
   *
   * 🔴 IT IS READ FOR ITS EXTENSION AND NOTHING ELSE. `mime` is asked first;
   * when it answers `application/octet-stream` this suffix is the only thing
   * left that separates a report the cockpit can preview from a tarball it
   * cannot. Dropping it from the wire is what stopped
   * .md artifacts previewing after T-92. */
  filename: string;
  /** How many versions this deliverable has, the LIVE one INCLUDED (T-60) — 1
   * for one that has never been replaced, and bounded above because only the
   * most recent few replaced versions are retained.
   *
   * 0 is NOT "no versions": it is what an older server that never sends the
   * field reads as (the wire default). Both readings say the same thing to the
   * screen — there is nothing to list — so the versions entry keys on `> 1`,
   * never on `!== 1`. */
  versionCount: number;
}

/** ONE retained PREVIOUS version of a pinned deliverable (T-60), in view-model
 * form — what the artifact pointed at before a replace, newest first.
 *
 * It carries the version WHOLE (a blob id — every kind is blob-backed since
 * T-92 — plus its name and prose);
 * `id` is the
 * version's own row id and `kind` always equals the live artifact's, which
 * cannot change across versions. `url`, `mime`, `filename` and `isImage` are
 * that version's OWN facts, resolved by the server from the retained blob — a
 * file/image version's `url` is the blob serve path (never empty while the blob
 * is alive), and the mime is this version's, never the live row's.
 *
 * ⚠️ NOT the same resolution the live artifact gets, on ONE kind: for a LINK
 * version the server reads only the blob's BYTES (the uri-list target, into
 * `url`) and leaves `mime`/`filename`/`isImage` empty, whereas the live link
 * artifact does report `text/uri-list`. Never size a link comparison on those
 * three. */
export interface TaskArtifactVersionView {
  id: number;
  kind: "file" | "image" | "link";
  url: string;
  /** This version's stored display name (T-92 split the old single `label`).
   * ⚠️ UNLIKE the live artifact's `name`, this one is NOT derived and CAN be
   * empty — it is the column as it was written, and a version written before
   * names existed has none. That asymmetry is why this row still carries
   * `filename` while the live one does not. */
  name: string;
  /** This version's prose (T-92). May be empty, and may exceed the write cap
   * for the same reason the live artifact's description may. */
  description: string;
  filename: string;
  mime: string;
  isImage: boolean;
  attachmentId: string;
  createdTs: number;
  createdBy: string;
}

/** One LIVE outsource worker, bound to one task. The tasks page resolves
 * an outsource task's 代號 through this list; a released worker drops off
 * (closed tasks fall back to the lazy per-id read, then the bare 外包 label). */
export interface OutsourceWorkerView {
  id: string;
  /** Personal image URL bound to this stable worker id. */
  avatarUrl?: string;
  /** Absent when the worker has no per-state personal image. */
  avatarStateUrls?: MemberAvatarStateUrls;
  /** The worker's name: its task's number, "-n" for the nth worker on it.
   * Workers who left before names followed the task keep an O-7 style one. */
  codename: string;
  /** The owner-CONFIGURED launch trio — what the settings dialog round-trips. */
  runtime?: "claude" | "codex";
  model: string;
  effort: string;
  /** Their REPORTED twins (wire `actual_*`): what the worker's own session
   * says it is running. "" = never reported. Never a fallback to the
   * configured value beside it (T-7f28). */
  actualRuntime?: "claude" | "codex" | "";
  actualModel?: string;
  actualEffort?: string;
  /** The DURABLE last-observed machine — survives the worker going offline,
   * which `machine` (the in-memory dispatch target) does not. */
  actualMachine?: string;
  runtimeLoginWarnings?: RuntimeLoginWarning[];
  modelCallWarnings?: ModelCallWarning[];
  /** Epoch seconds of the newest successful model call; null = none reported. */
  modelCallLastSuccessTs?: number | null;
  /** Same projection as `Member.activity`. */
  activity?: MemberActivity | null;
  /** Worker lifecycle status (assigned → active → released). OPTIONAL so
   * hand-built fixtures stay valid (taskTitle precedent); the mapper always
   * sets it (honest "" when absent). */
  status?: string;
  taskId: string;
  /** The bound task's title/status echoed on the wire (SPEC §4.1: the panel
   * row is 代號 · 任務狀態 + 任務標題 without joining the task list).
   * OPTIONAL so hand-built test fixtures stay valid (Member.roleName
   * precedent); the mapper always sets them (honest "" when absent). */
  taskTitle?: string;
  taskStatus?: string;
  /** Worker mint epoch (wire created_ts; 0 when absent) — the panel's
   * fallback sort key when the bound task cannot be resolved. */
  createdTs?: number;
  /** The bound task's number and type — the panel row is 名稱 / task type +
   * presence 點 / 可點的任務編號 (owner report 2026-07-14, aligned with the
   * member card's three-line shape). The number IS the task id since T-5291
   * (it used to be a four-hex short form), so the row's chip is the string a
   * human can paste straight back into `#tasks/<id>`. WIRE FIELDS since T-a3e4
   * (`task_no` / `task_type_key`): they used to be a CLIENT-side join against
   * the unfiltered `GET /api/tasks`, i.e. the whole task history downloaded on
   * every worker/chat delta to label a handful of rows. Honest "" when the
   * bound task cannot be resolved. */
  taskNo?: string;
  taskTypeKey?: string;
  /** The bound task type's DISPLAY name (T-fa76), wire `task_type_name` since
   * T-a3e4 (was a client-side join against the manuals list); honest "" when
   * the manual is gone or names nothing — the row then falls back to the raw
   * taskTypeKey. */
  taskTypeName?: string;
  /** The bound task's createdTs (wire `task_created_ts`, T-a3e4) — the panel's
   * sort key (依任務建立時間新→舊). 0/absent ⇒ the row falls back to the
   * worker's own {@link createdTs} mint stamp, an honest proxy. */
  taskCreatedTs?: number;
  /** The owner's unread chat count for this worker's conversation (wire
   * `unread_count`, the same watermark inverse the member roster serves) —
   * the row's red badge (owner report 2026-07-14: 外包也要有未讀紅點).
   * OPTIONAL so hand-built fixtures stay valid; the mapper always sets it. */
  unreadCount?: number;

  // ── T-f190: the detail-panel alignment fields (外包詳情頁對齊成員詳情) ──────
  /** REAL-liveness projection on the ONE member presence vocabulary (wire
   * `presence`, A案 P6 — replaces the retired `spawn_state`). Typed as the
   * SAME five-state union the member roster carries (`MemberLifecycle`), NOT a
   * bare string (T-59d6): the union is what makes `tsc` reject a typo'd or
   * unhandled state on every surface that paints presence. `undefined` = no
   * presence to project (released worker / older server that defaulted the
   * field away) — `presenceVisual` resolves that to the offline dot, never a
   * fabricated live green. The mapper narrows the wire string at one shared
   * seam (`toPresence`, used by the member path too); unrecognised words become
   * `undefined`, so a rail row and a detail panel can no longer disagree about
   * an unknown value. */
  presence?: MemberLifecycle;
  /** The machine the worker's session was ACTUALLY dispatched to (wire
   * `machine` — the dispatch target as the machine's alias, else its id), NOT
   * the manual's preference. "" when never dispatched, never a fabricated
   * machine name. */
  machine?: string;
  /** The OWNER-PINNED placement (wire `desired_machine_id`; the relocate
   * target the picker binds): "" = unpinned, else a concrete machine id. */
  desiredMachineId?: string;
  /** Claude account / live context % / live cost — RUNTIME facts folded from
   * the SAME per-actor telemetry+gauge the member roster reads. null when the
   * worker has not reported one → the panel shows a bare dash, never a
   * fabricated value (parity with the member detail's honest gate). */
  account?: string | null;
  contextPct?: number | null;
  compactionCount?: number | null;
  cost?: number | null;
  /** The durable cumulative spend banked on every session end / kill+respawn
   * (wire `banked_cost`, migrations/00021 — member.bankedCost parity). null =
   * nothing banked yet; the panel shows live + banked summed. (T-ba6b) */
  bankedCost?: number | null;
  /** The last folded warden command receipt (worker twin of member.lastOp*),
   * surfaced as the panel's 最近操作 block. lastOpOk is three-valued (null = no
   * receipt yet); lastOpAt is null when 0 (no op → the block hides). */
  lastOp?: string;
  lastOpOk?: boolean | null;
  lastOpLog?: string;
  lastOpReason?: string;
  lastOpAt?: number | null;
  /** The RAW verified sub of the bound task's creator (a member id, the literal
   * "owner", or "" on pre-column / server-scheduled rows). Together with
   * delegatedBy this lets the panel honestly distinguish owner vs member vs
   * unassigned, replacing the former hardcoded "System owner" placeholder. */
  creatorId?: string;
  /** The RESOLVED member display name behind the task's creator (wire
   * `delegated_by`), or "" when the creator is the owner / unknown / a
   * server-scheduled row — the panel then renders the owner label or an honest
   * fallback, NEVER a fabricated name. */
  delegatedBy?: string;
  /** Epoch seconds of the in-flight context-handover stamp (wire
   * `refocus_since`, T-32e1), or null when none — a set value drives the
   * panel's 換手中 acknowledgement (parity with the member panel's refocusSince).
   * The mapper converts the wire 0 → null so the panel never shows a fake time. */
  refocusSince?: number | null;
  /** Which operation opened that window ("" when none), and the epoch it is
   * collected by at the latest (null when none) — the panel says "winding
   * down so your change can take effect" instead of "last handover". */
  refocusOp?: string;
  refocusDeadline?: number | null;
  /** The current stop has already been forced (wire `forced_stop_live`). */
  forcedStopLive?: boolean;
  /** Run-intent, a direct mirror of member.desiredState (wire `desired_state`,
   * T-f190): "online" (system wants it running) or "offline" (owner-explicit
   * stop — presence is then "stopping"/"stopped"). Drives the 停止/喚醒 arm of the
   * worker panel's identity action row. "" from a
   * pre-column row reads as online. */
  desiredState?: string;
  /** The WHOLE ready-to-paste terminal attach command (wire
   * `terminal_attach_command`, T-139), rendered and copied verbatim. Same
   * contract as `Member.terminalAttachCommand`: no session name reaches the
   * client, so no client can assemble one; "" means the station is older than
   * the field, NOT that the row has no session. */
  terminalAttachCommand?: string;
  /* 🔴 NO `relocationPending` / `relocationDeferred` / `activationPending` HERE,
   * and the absence is deliberate rather than an oversight (T-91, owner
   * 2026-09-06). They were response-only signals (T-ed79 #5/#12) that an owner
   * verb left on the worker row it answered with. Every worker WRITE now answers
   * a bounded receipt instead — `AgentRelocateReceiptDTO` and
   * `OutsourceRestartReceiptDTO` carry the three flags — so the only builders of
   * this type are the read faces (`Member.outsource`, `getOutsourceWorker`),
   * where the server never set them. The worker read DTO stopped declaring them
   * in the same change, so there is nothing left for a mapper to pass through.
   * (T-197 then removed that DTO outright — both kinds read back `MemberDTO`,
   * which does not carry the three flags either.)
   * If you need "was this move dispatched?", read the relocate's own answer. */
}

/** Which reminders to list: what this member would get now, its own and those of
 * the tasks it executes, or the ones of these tasks. */
export type ReminderFilter = { recipientId: string } | { taskIds: readonly string[] };

/** A new reminder, on a member or on a task. */
export type ReminderCreate = { body: string; remindTs: number } & (
  | { memberId: string }
  | { taskId: string }
);

export interface ReminderUpdate {
  body?: string;
  remindTs?: number;
}

/** One of the owner's chat-list groups (GET /api/chat/groups). */
export interface ChatGroupView {
  id: string;
  tab: "staff" | "outsource";
  name: string;
  memberIds: string[];
  /** Outsource groups only: task types whose new workers join this group. */
  taskTypeKeys: string[];
}

/** A group in the complete state PUT /api/chat/groups replaces; `id` is null
 * for a group the server has not created yet. */
export type ChatGroupWrite = Omit<ChatGroupView, "id"> & { id: string | null };

/** One task type (任務手冊) in the LIGHT list shape the tasks page needs for
 * its type filter (所有 ／ 各手冊類型 ／ 自由代辦). The full manual editor
 * (設定 › 任務手冊) reads the FULL `TaskManualView` instead. */
export interface TaskTypeView {
  typeKey: string;
  displayName: string;
  purpose: string;
}

// ── Task manuals (設定 › 任務手冊, SPEC §5) view models ───────────────────────

/** One input field of a task manual (Q2 需要哪些資訊): name, 必填/選填, and
 * whether it is (part of) the 識別鍵 (isKey fields — possibly SEVERAL — form
 * the type's composite dedupe identity key). */
export interface TaskManualFieldView {
  name: string;
  required: boolean;
  isKey: boolean;
}

/** The type's 負責成員 setting — who executes tasks of this type. `null` ⇒
 * unset (wire `{}`). Outsource carries the server-side launch knobs: copies
 * (per-type parallel copies, H6; **0 = 無限** — unlimited, spec
 * TaskManualDTO) and machine (the machine this type's workers boot on — a
 * machine id, or `""` for "none chosen". Nothing is substituted: while no
 * machine is chosen, or the chosen one is offline, no worker of the type is
 * started and the reason is recorded on the worker row). */
export type ManualAssigneeView =
  | { kind: "staff"; memberId: string }
  | {
      kind: "outsource";
      runtime?: "claude" | "codex";
      model: string;
      effort: string;
      copies: number;
      machine: string;
    }
  | null;

/** ONE ROW of the manuals list (任務手冊 — a task type / playbook) WITHOUT its
 * long document: the guided definition's short answers (Q1 purpose / Q2
 * fields), the 負責成員 assignee setting, and how big the SOP is.
 * NO internal filename anywhere — manuals are presented as content, not
 * files (spec §5.2 note).
 *
 * 🔴 T-1170 split this off `TaskManualView`. `GET /api/task-manuals` now
 * answers what `?view=list` used to: `sop_md` is NOT on the wire, only its
 * char count and the cap in force. The sub-page that renders that document
 * reads it through `useTaskManual`
 * (`GET /api/task-manuals/{type_key}`). */
export interface TaskManualSummaryView {
  typeKey: string;
  /** Owner/agent-editable label; empty ⇒ the UI falls back to typeKey. */
  displayName: string;
  /** Q1 這是什麼任務 — the intake window's type-matching criterion. */
  purpose: string;
  /** Q2 需要哪些資訊 — the input-field list. */
  fields: TaskManualFieldView[];
  assignee: ManualAssigneeView;
  updatedTs: number;
  /** Size of the STORED SOP in CHARACTERS (Unicode code points), and the cap in
   * force for it. Both are measured/answered PER MANUAL by the server, so
   * neither may be folded into `DOC_CAP_CHARS_DEFAULTS`, which only carries the
   * shipped fallback. The cap here is the SAME number the server refuses a
   * write against (`manualSopCap()`), which is what makes it safe to show as a
   * budget rather than as a hint. */
  sopMdChars: number;
  sopMdCapChars: number;
  /** Ships with OffiCraft: not deletable, resettable to its shipped version. */
  isSeed: boolean;
  /** A built-in served as shipped, with no edit over it. */
  isDefault: boolean;
}

/** One FULL task manual — a list row plus the long document it sizes
 * (Q3 SOP markdown). Answered by `GET /api/task-manuals/{type_key}` and by
 * every manual write; never by the list. */
export interface TaskManualView extends TaskManualSummaryView {
  /** Q3 該怎麼做 — the SOP markdown the AI plans the workflow from. */
  sopMd: string;
}

/** One product-guide doc row (the 使用說明 list): the addressable slug +
 * its display title. The full body is fetched per-slug via getDoc. */
export interface DocSummaryView {
  slug: string;
  title: string;
}

/** One product-guide doc in full: the markdown the 使用說明 doc page renders
 * (relative image paths already rewritten to the served /api/docs/assets/
 * endpoint by the server). */
export interface DocView {
  slug: string;
  title: string;
  markdownMd: string;
}

/** Partial manual edit (only supplied fields change — mirrors
 * TaskManualUpdateDTO). `assignee: null` explicitly UNSETS it (wire `{}`);
 * an omitted `assignee` leaves it untouched. */
export interface TaskManualPatch {
  displayName?: string;
  purpose?: string;
  fields?: TaskManualFieldView[];
  sopMd?: string;
  assignee?: ManualAssigneeView;
}

/** The owner's task-card message to the executor (POST /api/tasks/{id}/message):
 * text and/or attachments (the same input shape as chat — the card's message
 * box stages them via the shared useAttachmentStaging machine). */
export interface TaskMessageInput {
  body: string;
  attachments?: ChatAttachmentInput[];
}

/** The reassign target (`POST /api/tasks/{id}/reassign`): either an ACTIVE
 * roster member below the warden layer, or a FRESH outsource worker the server
 * mints on the spot from these knobs (blank fields are INHERITED server-side:
 * from the type manual for a typed task, else from the dispatching member
 * itself. A blank `machine` that resolves to nothing means no worker starts —
 * an offline machine is never substituted). The manual's per-type `copies` has
 * no analogue here: a reassign
 * mints exactly ONE worker for THIS task. */
export type TaskReassignTarget =
  | { kind: "staff"; memberId: string }
  | {
      kind: "outsource";
      runtime?: "claude" | "codex";
      model: string;
      effort: string;
      machine: string;
    };

/** One reassign (轉派): the new executor + an optional handover note the server
 * stores on the task (handover_note). The task enters the `reassigning` lock;
 * the predecessor keeps writing until the NEW executor calls claim_task. */
export interface TaskReassignInput {
  target: TaskReassignTarget;
  note?: string;
}

// ── Themes (T-83ef 主題包自己一個資源) view models ─────────────────────

/** ONE row of `GET /api/themes` (T-83ef): a saved theme's id and its display
 * name, and NOTHING else. It is a LIST ITEM rather than the bundle on purpose
 * — a theme carries its images EMBEDDED, so a list of whole bundles runs to
 * hundreds of kilobytes or megabytes, which is exactly the payload this
 * resource exists to stop serving. `name` is what the theme list and the
 * profile picker render; `id` is what selects, reads, writes or deletes it.
 * Everything a caller might want a theme FOR is about ONE theme — and that one
 * theme is {@link Api.getTheme}. */
export interface ThemeListItem {
  id: string;
  name: string;
}

/** The receipt of a single-theme write (`PUT /api/themes/{theme_id}`, T-83ef).
 * A RECEIPT and NOT the stored bundle echoed back: echoing it would send the
 * embedded images a second time, i.e. the payload this split exists to remove.
 * `created` distinguishes a theme that did not exist before from one that was
 * replaced; `orderIdx` is its position in the owner's list, which a replace
 * KEEPS (re-colouring a theme does not move it to the bottom); `updatedAt` is
 * the epoch seconds this write landed. */
export interface ThemeWriteReceipt {
  id: string;
  created: boolean;
  orderIdx: number;
  updatedAt: number;
}

/** The receipt of `DELETE /api/themes/{theme_id}` (T-83ef).
 * `displayThemeReset` is the part a caller cannot work out on its own:
 * deleting the ACTIVE theme resets `display_theme` back to `""` in the SAME
 * request (the coupling the old whole-array settings write performed), and
 * this field says whether that happened — so the cockpit does not have to
 * re-read settings to discover its theme changed under it. */
export interface ThemeDeleteResult {
  id: string;
  deleted: boolean;
  displayThemeReset: boolean;
  /** The schedule after the server pruned the deleted theme out of it;
   * undefined from a server that has no schedule. */
  displayThemeSchedule?: ThemeScheduleEntry[];
  /** The theme set the schedule follows after that prune; "" once the prune
   * changed it. Undefined from a server that has no theme sets. */
  displayThemeSet?: string;
  /** Custom sets that lost the deleted theme's day parts and kept 2 or more. */
  themeSetsUpdated?: string[];
  /** Custom sets the delete removed (left with fewer than 2 day parts). */
  themeSetsDeleted?: string[];
}

/** PUT /api/theme-sets/{id}: the set as stored, whether it was new, and the
 * schedule settings after the write (the followed set's new day parts). */
export interface ThemeSetWriteReceipt {
  created: boolean;
  set: ThemeSetItem;
  displayThemeSet: string;
  displayThemeSchedule: ThemeScheduleEntry[];
}

/** DELETE /api/theme-sets/{id}: displayThemeSet is "" when it followed this set. */
export interface ThemeSetDeleteResult {
  id: string;
  deleted: boolean;
  displayThemeSet: string;
}

/** The owner-adjustable server settings in view-model form (`/api/settings`). */
export interface ServerSettingsView {
  /** Owner-login lifetime in seconds (one of 43200/86400/604800/2592000). */
  ownerTokenTtl: number;
  /** Member and outsource-worker lifetime in seconds. */
  agentTokenTtl: number;
  /** Context auto-handover threshold in percent (40..90). */
  handoverPct: number;
  /** The FIRST (soft) offboard point — T-a9d6. `handoverPct` is the second. */
  noticePct: number;
  /** The codex twin of `noticePct`: the SOFT-notice compaction round. */
  codexNoticeRound: number;
  /** Codex context compactions before automatic refocus (1..10). */
  codexCompactionThreshold: number;
  /** Minimum seconds between telemetry-triggered monitoring refreshes (1..60). */
  monitoringRefreshSeconds: number;
  /** 加速停止 grace in seconds (10..3600; default 120) — how long a CLOCKED
   * wind-down waits before the server forces the collection. ONE number for BOTH
   * clocked causes (the second context threshold and the owner-pressed
   * 加速停止), so the countdown an agent is quoted and the deadline the server
   * collects on cannot be two different values. It says HOW LONG, never WHO: a
   * soft cause stays uncollected at any value. */
  acceleratedGraceSecs: number;
  /** How long an outsource predecessor under the reassign hold may go without a
   * task update before the server reclaims it, in seconds (60..86400; default 1800). */
  reassignHandoverTimeoutSecs: number;
  /** How often each warden re-checks a Claude/Codex login that last read as
   * logged in, in seconds (30..3600; default 300). */
  runtimeLoginCheckIntervalSecs: number;
  /** How often each warden re-checks a Claude/Codex login that last read as
   * logged out or unknown, in seconds (30..3600; default 30 = every heartbeat). */
  runtimeLoginRecheckIntervalSecs: number;
  /** How often each warden measures OffiCraft's disk usage on its machine, in
   * seconds (600..86400; default 3600). */
  diskUsageIntervalSecs: number;
  /** Days of daily-rotated OffiCraft logs (serve.log, every warden's logs)
   * kept. Default and range in `logKeepDays.ts`. */
  logKeepDays: number;
  /** T-fc53: how long a MACHINE (warden) credential is meant to live, in
   * seconds (86400..34560000; default 2592000 = 30 days). It is BOTH the
   * credential's expiry (the mint stamps `exp = iat + this`, T-fc53 第二段 — it
   * carried no `exp` at all before that) and the ONE input every warden derives
   * its renewal threshold from: a machine replaces its own credential once that
   * credential is two thirds of this old, plus a per-machine stagger of up to an
   * hour so that LOWERING it does not put the whole fleet on the mint endpoint
   * inside one poll. Lowering it never shortens a credential already issued —
   * an `exp` is fixed at mint time. */
  wardenCredentialLifetimeSecs: number;
  /** M3: the GLOBAL cap on concurrently live outsource workers (-1..20;
   * **-1 ⇒ 無限 (unlimited — no global cap)**; 0 ⇒ outsource assignment is
   * PAUSED — the panel annotates it). */
  outsourceMaxParallel: number;
  /** Minutes before its due date a task without its own lead counts as 即將到期
   * (1..43200, i.e. up to 30 days). */
  taskDueSoonLeadMinutes: number;
  /** T-3aeb / T-ae38 / T-30f1: the independent size caps on the accumulating
   * documents, in CHARACTERS (runes) — a role's Duty (role definition), its
   * Insight, and a task manual's sop_md, which answer to one cap EACH. The
   * shipped defaults live in
   * `DOC_CAP_CHARS_DEFAULTS` (docCap.ts, mirroring server/ocserverd/domain.go);
   * Duty's is deliberately much smaller than every other one. Each floor IS that segment's own
   * default and the ceiling is 250000, so a cap only ever goes UP. Numbers are
   * not restated here — they are owner-adjustable settings. */
  docCapCharsDuty: number;
  docCapCharsInsight: number;
  docCapCharsManualSop: number;
  /** T-791e: the two boot-context blocks' caps, on the SAME settings surface
   * and in the same rune unit. `docCapCharsBootSequence` is ONE number across
   * both runtimes — claude and codex are two documents of one block, each
   * measured on its own text. Defaults in `BOOT_DOC_CAP_CHARS_DEFAULTS`
   * (docCap.ts); same floor-is-the-default, ceiling-250000 rule as above. */
  docCapCharsSystemInteraction: number;
  docCapCharsBootSequence: number;
  /** T-c9c0: the 〈停止〉 document's cap, same surface and same rule. */
  docCapCharsOffboard: number;
  /** T-c9b4: the wake snapshot's chat block budget, in the same rune unit.
   * NOT a document cap — it bounds a block the server repacks on every read, so
   * it may be lowered as well as raised, and it has its own ceiling. Default and
   * range in `chatBudget.ts` (mirroring server/ocserverd/domain.go). */
  chatBudgetChars: number;
  /** T-119: the ceiling on ONE task step's working note, in the same rune unit.
   * NOT a document cap — it is enforced only when a note is written, so it may
   * be lowered as well as raised and an over-cap note keeps reading back in
   * full. It governs the step note ALONE: the task-level handover note and a
   * chat message body keep their own 4,000-character server constant. Default
   * and range in `stepNoteCap.ts` (mirroring server/ocserverd/domain.go). */
  stepNoteCapChars: number;
  /** A `secret` card's two durations, in seconds. Each is stamped on the card
   * when the event happens, so a change only reaches later events. */
  secretCardUnretrievedTtlSecs: number;
  secretCardRetrievedRetentionSecs: number;
  /** T-33: the four 傳承 knobs. The first two are FOLD budgets — how much 傳承
   * one member's boot document carries (its `everyone` entries merged with its
   * own), and how much `get_task_manual`
   * appends after a type's SOP. They are never summed: different readers
   * pay them at different moments. The last two bound ONE entry's title and
   * body at write and edit time.
   * NOT document caps — all four may be turned DOWN as well as up; an entry
   * already over a lowered title/body cap stays as stored and an edit of that
   * field is accepted only when it shortens the field. Defaults and the two ranges
   * in `loreCap.ts` (mirroring server/ocserverd/domain.go). */
  loreCapCharsRole: number;
  loreCapCharsManual: number;
  loreCapCharsTitle: number;
  loreCapCharsBody: number;
  /** T-8: N — how many database backup files rotation KEEPS. Everything past N
   * is DELETED from disk. Two things the number does not carry and the settings
   * copy therefore has to say: it counts VERSIONS, not days, and it is PER POOL
   * (routine vs pre-migration), so the directory holds up to 2 × N files.
   * Default and range in `backupRetain.ts` (mirroring server/ocserverd/backup.go). */
  backupRetain: number;
  /** Seconds between scheduled database backups; also sets the backup-health
   * alarm (twice this). Default and range in `backupInterval.ts`. */
  backupIntervalSecs: number;
  /** Whether the GitHub-release update check also admits prereleases
   * (false = official releases only, the default). */
  updaterReceiveBeta: boolean;
  /** Whether the server self-upgrades in the background when GitHub has a
   * newer admissible release (false = manual-only, the default). */
  updaterAutoUpdate: boolean;
  /** Off (the default) locks every boot document except 使用者自訂: the server
   * refuses their writes with 409 until it is turned on. */
  developerMode: boolean;
  /** How often the server re-reads GitHub's release pages in the background
   * (60..3600 seconds; the settings page edits it in minutes). */
  updaterCheckIntervalSecs: number;
  /** Whether the assistant tells the owner, in chat, what a newly reached
   * official release adds (true = on, the default for a never-set server). */
  updaterAnnounceFeatures: boolean;
  /** The owner's display nickname shown in the topbar profile pill (T-0b41).
   * "" = never set — the caller falls back to the localized default (`t.user`). */
  ownerName: string;
  /** The owner's personal avatar (server-relative blob URL); "" = none, so the
   * theme's owner avatar, then the built-in icon, is drawn instead. Written
   * only through updateOwnerAvatar / removeOwnerAvatar. */
  ownerAvatarUrl: string;
  /** The 建議回覆 offered under a 請示卡 reply box (T-122), configured in 參數設定.
   * Empty = the owner configured none, which renders nothing at all. Read
   * through `api/suggestedReplies.ts`, the only module that knows the wire
   * field names. */
  suggestedRepliesReplyCard: string[];
  /** The 建議回覆 offered under a 任務 message box (T-122). A SEPARATE list from
   * the reply-card one by owner ruling — the two boxes are different
   * conversations — so one being empty says nothing about the other. */
  suggestedRepliesTaskMessage: string[];
  /** The 建議回覆 offered under a 傳承 entry's message box (T-33) — the box that
   * writes to the person who WROTE that entry. A THIRD separate list, for the
   * same reason: one being empty says nothing about the other two. */
  suggestedRepliesLoreMessage: string[];
  /** How the page behind an external reply card's link looks. */
  externalCardLook: ExternalCardLook;
  /** The 建議回覆 offered in every member's chat room, after that member's own. */
  suggestedRepliesChat: string[];
  /** Contact email used as this deployment's Web Push VAPID identity. Empty
   * means delivery is disabled until the owner configures a public address. */
  pushContactEmail: string;
  /** The owner's cockpit visual theme (T-0b41-p2). "" = never set — the
   * frontend keeps its localStorage cache / default. Server = cross-device
   * truth, reconciled in at login (see i18n/index.tsx). */
  displayTheme: string;
  /** The owner's cockpit language (T-0b41-p2). "" = never set — same
   * dual-layer contract as displayTheme. */
  displayLanguage: string;
  /** Whether the cockpit uses the WIDE layout (T-756f): the centred ~1040px
   * content column is lifted, the side gutters stay. false = the narrow
   * centred column, the shipped default. Same dual-layer contract as
   * displayTheme, but a plain bool — there is no "never set" third state. */
  displayWide: boolean;
  /** Whether the cockpit takes the built-in seasonal theme while its window is
   * open; display_theme is never rewritten by it. Same dual-layer contract as
   * displayWide; true is the shipped default. */
  displaySeasonalTheme: boolean;
  /** display_theme_schedule, sorted by start; [] = no schedule. */
  displayThemeSchedule: ThemeScheduleEntry[];
  /** The theme set the schedule follows (listThemeSets), "" = the owner's own
   * schedule or none. */
  displayThemeSet: string;
  /** The automatic first-run onboarding report (T-ba62), or null when
   * onboarding never ran on this server (an install predating it, or a
   * database that already had a password). This is how the cockpit can say
   * WHY the assistant is not awake instead of showing an unexplained grey
   * member. Owner-gated: it rides `/api/settings`, never the public
   * first-run probe, because a failed step's detail carries local paths. */
  onboarding: OnboardingReportView | null;
}

/** One step of the automatic first-run onboarding (T-ba62). `name` is a stable
 * machine key (`install_warden` / `wake_assistant`); `reason` is ALWAYS
 * populated on a failure. `detail` is the raw tool log of a failed step. */
export interface OnboardingStepView {
  name: string;
  ok: boolean;
  /** The CLOSED failure vocabulary (T-0648) the cockpit translates — see
   * `onboardingReasonText`. "" on success, and on any report a server wrote
   * before the field existed; that case renders `reason` verbatim. */
  code: string;
  reason: string;
  detail: string;
}

/** The first-run onboarding result (T-ba62). `state` is
 * `running` | `ok` | `failed`. */
export interface OnboardingReportView {
  state: string;
  startedAt: number;
  finishedAt: number;
  steps: OnboardingStepView[];
  /** When the owner pressed 「不再顯示」 on the banner (unix seconds; 0 = never;
   * T-0648). It rides on the REPORT, not on the browser, which is what makes
   * the dismissal survive a new tab. A report row written before this field
   * existed has no stamp, and that absence reads as 0 — never dismissed. */
  dismissedAt: number;
}

/** Partial settings edit — only supplied fields change (server 422s a
 * owner_token_ttl or agent_token_ttl outside their whitelist / a handover_pct outside 40..90 / an
 * outsource_max_parallel outside -1..20; -1 = 無限 unlimited). */
export interface ServerSettingsPatch {
  ownerTokenTtl?: number;
  agentTokenTtl?: number;
  handoverPct?: number;
  noticePct?: number;
  codexNoticeRound?: number;
  codexCompactionThreshold?: number;
  monitoringRefreshSeconds?: number;
  /** 加速停止 grace in seconds. Must be 10..3600. */
  acceleratedGraceSecs?: number;
  /** Reassign handover timeout in seconds. Must be 60..86400. */
  reassignHandoverTimeoutSecs?: number;
  /** Runtime login check interval in seconds. Must be 30..3600. */
  runtimeLoginCheckIntervalSecs?: number;
  /** Runtime login recheck interval in seconds. Must be 30..3600. */
  runtimeLoginRecheckIntervalSecs?: number;
  /** Disk usage measurement interval in seconds. Must be 600..86400. */
  diskUsageIntervalSecs?: number;
  /** Days of rotated logs kept; range in `logKeepDays.ts`. */
  logKeepDays?: number;
  /** T-fc53 warden credential lifetime in seconds. Must be 86400..34560000 —
   * the floor is one day because the last third of the lifetime is the retry
   * window, and at a 15-minute poll a one-day lifetime still leaves ~32
   * attempts to renew before the intended end of life. */
  wardenCredentialLifetimeSecs?: number;
  outsourceMaxParallel?: number;
  /** 1..43200 minutes. */
  taskDueSoonLeadMinutes?: number;
  /** T-ae38 document size caps, in characters. Each must be between
   * `DOC_CAP_CHARS_MIN` (100 since owner 2026-09-07) and 250000 — one shared
   * floor, so every one of them may be lowered as well as raised. */
  docCapCharsDuty?: number;
  docCapCharsInsight?: number;
  docCapCharsManualSop?: number;
  /** T-791e boot-context caps, same range rule. Editable because the version
   * list judges an old revision against these — a cap the cockpit can read but
   * never write would leave the one number the marking depends on unreachable
   * from the only surface that edits settings. */
  docCapCharsSystemInteraction?: number;
  docCapCharsBootSequence?: number;
  docCapCharsOffboard?: number;
  /** T-c9b4 wake-snapshot chat budget; range 1000..13000 (chatBudget.ts). The
   * floor is NOT the shipped default — this one may be turned down. */
  chatBudgetChars?: number;
  /** T-119 step-note cap; range 1000..100000 (stepNoteCap.ts). The floor is NOT
   * the shipped default — this one may be turned down. */
  stepNoteCapChars?: number;
  /** Ranges in secretCardSettings.ts. */
  secretCardUnretrievedTtlSecs?: number;
  secretCardRetrievedRetentionSecs?: number;
  /** T-33 傳承 knobs. The two FOLD budgets take 100..100000 and the two ENTRY
   * bounds take 10..10000 (loreCap.ts) — two ranges, because a title and a boot
   * document are not the same size of thing. NONE of the four floors is the
   * shipped default: all four may be turned down, since an entry cannot be
   * edited and so cannot be stranded by a smaller cap. */
  loreCapCharsRole?: number;
  loreCapCharsManual?: number;
  loreCapCharsTitle?: number;
  loreCapCharsBody?: number;
  /** T-8 backup retention N; range 1..20 (backupRetain.ts). Lowering it DELETES
   * the files it puts out of range on the next backup. */
  backupRetain?: number;
  /** Seconds between scheduled backups; range in `backupInterval.ts`. */
  backupIntervalSecs?: number;
  /** Also admit GitHub prereleases in update checks (default false). */
  updaterReceiveBeta?: boolean;
  /** Arm unattended background self-upgrade (never set = false; a release build's first claim turns it on). */
  updaterAutoUpdate?: boolean;
  developerMode?: boolean;
  /** Background update-check interval, 60..3600 seconds (server 422s outside). */
  updaterCheckIntervalSecs?: number;
  /** The assistant's new-release feature announcements on/off; releases reached while off are never announced later. */
  updaterAnnounceFeatures?: boolean;
  /** The owner's display nickname (T-0b41); trimmed server-side, max 80 runes,
   * "" clears it back to the localized default (server 422s anything longer). */
  ownerName?: string;
  /** The 請示卡 reply-box 建議回覆 (T-122), replaced WHOLESALE. Entries are
   * trimmed server-side; at most 20 of them, each at most 120 runes, and over
   * either bound is a 422 that writes nothing — never a truncation. `[]` is a
   * legal value and clears the list; omit the field to leave it unchanged. */
  suggestedRepliesReplyCard?: string[];
  /** The 任務 message-box 建議回覆 (T-122), replaced WHOLESALE. Same bounds as
   * above, and independent of it: patching one never touches the other. */
  suggestedRepliesTaskMessage?: string[];
  /** The 傳承 message-box 建議回覆 (T-33), replaced WHOLESALE. Same bounds again,
   * and independent of both: patching one never touches another. */
  suggestedRepliesLoreMessage?: string[];
  externalCardLook?: ExternalCardLook;
  /** The all-member chat 建議回覆, replaced WHOLESALE. Same bounds again. */
  suggestedRepliesChat?: string[];
  /** Web Push VAPID contact email; empty clears it and disables delivery. */
  pushContactEmail?: string;
  /** The owner's cockpit visual theme (T-0b41-p2); "" (unset) | a built-in id
   * ("office" / "office-light") | an existing custom theme id. The server 422s anything else. */
  displayTheme?: string;
  /** The owner's cockpit language (T-0b41-p2); "zh" | "en" (or "" to clear).
   * The server 422s anything else. */
  displayLanguage?: string;
  /** Turn the WIDE cockpit layout on/off (T-756f). Omit to leave it
   * unchanged — a plain bool, so there is nothing to "clear" it to. */
  displayWide?: boolean;
  /** Turn the built-in seasonal theme on/off. Omit to leave it unchanged. */
  displaySeasonalTheme?: boolean;
  /** Replace the schedule wholesale; [] turns it off. Resets displayThemeSet
   * to "". */
  displayThemeSchedule?: ThemeScheduleEntry[];
  /** Follow a theme set: the schedule becomes its day parts. "" keeps the
   * schedule as the owner's own. Never sent with displayThemeSchedule. */
  displayThemeSet?: string;
  /** Dismiss (true) or un-dismiss (false) the first-run onboarding banner
   * (T-0648) — it stamps / clears `dismissedAt` on the ONE onboarding report,
   * so 「不再顯示」 outlives the tab it was pressed in. 409 when there is no
   * banner to close: no onboarding report at all, or a report whose state is
   * not `failed`.
   *
   * 🔴 THE `running` REFUSAL IS ABOUT THE WRITE, NOT ABOUT THE STAMP. A stamp
   * laid on a still-`running` report could not silence anything anyway — both
   * paths that reach a terminal state rewrite the row with `dismissedAt` back
   * at 0. What is permanent is the write itself: server-side this is an
   * unlocked read-modify-write of the WHOLE report row, and the only writer
   * that can run CONCURRENTLY with the run (kick, finish and recoverStale are
   * three different goroutines that never run in parallel — boot, the
   * activate request, and the goroutine that request spawns form one
   * happens-before chain), so interleaved with the run reaching its verdict it
   * writes back its pre-verdict copy — the failure is ERASED, the report is
   * stranded in `running` (non-terminal, so no banner draws) and first-run
   * onboarding never re-runs, because a report exists. */
  onboardingDismissed?: boolean;
}

/** Fields the owner may edit on a member (PATCH; every field optional).
 * `model` is a FREE string (spawn --model is a free string; "" ⇒ CLI default);
 * `effort` is the closed low/medium/high/xhigh/max vocabulary (server 422s outside it).
 * Both are LAUNCH INTENTS — a change takes effect on the member's NEXT wake /
 * handover (the reconcile START payload bakes them into the launch command). */
export interface MemberPatch {
  name?: string;
  runtime?: "claude" | "codex";
  model?: string;
  effort?: string;
}

/** Fields the owner may edit on a monitoring alias (machine / account display
 * label). PATCH body carries `display_name`; the view model uses `displayName`.
 * The BE returns a narrow AliasDTO `{id, display_name, owner_id}` (NOT the whole
 * monitoring row) — so these adapter methods return `void`: the caller refetches
 * monitoring to pick up the new label, never merges a PATCH return into one row. */
export interface AliasPatch {
  displayName?: string;
}

/** Optional knobs for onboarding a machine (`onboardMachine`). `ttlDays`
 * overrides the governance token lifetime (maps to the snake_case wire body
 * `ttl_days`); an omitted field is left off the body so the server applies its
 * own default. The display name is now a REQUIRED positional argument (the
 * machine is created by display name only — there is no `host` anymore). */
export interface OnboardOptions {
  ttlDays?: number;
}

/** Fields the owner may edit on a role definition (PATCH; every field optional).
 * Mirrors `RoleDefUpdateDTO {name?, definition_md?}`. */
export interface RolePatch {
  name?: string;
  definitionMd?: string;
}

/** Create ONE custom role + its ONE founding member (M2-2 角色誌新增; mirrors
 * `RoleCreateDTO`). `name` = the role title; `memberName` is OPTIONAL — omitted
 * (the create flow's default) ⇒ the SERVER picks a fresh Mira-style name from
 * its pool, never colliding with an existing roster member; `model` free string
 * / `effort` low|medium|high|xhigh|max are the member's launch knobs (omitted ⇒ server
 * defaults: "" / "medium"). */
export interface RoleCreateInput {
  name: string;
  memberName?: string;
  runtime?: "claude" | "codex";
  model?: string;
  effort?: string;
}

/** What `createRole` MINTED (mirrors `RoleCreateResultDTO`, T-91): the two ids
 * the server assigned, plus the member name it may have picked from the pool
 * when the caller did not name one. Deliberately NOT the role doc and NOT the
 * member row — the write stopped echoing either, and the roster the cockpit
 * renders comes from the LIST read that follows the create (`useRoles.create`).
 * Anything to be SHOWN must be read back; the ids are here so the caller can
 * address what it just made. The founding member is still created OFFLINE
 * (creating never spawns) — that is a property of the write, not of this
 * shape. */
export interface RoleCreateResult {
  roleKey: string;
  memberId: string;
  memberName: string;
}

/** One webhook endpoint bound to a member (M4 回呼端點, view model of
 * `WebhookEndpointDTO`). `token` is the opaque secret the panel composes the
 * callback URL from — it arrives on this owner-facing wire only; the UI masks
 * it visually while copy yields the full URL. `endpointId` is immutable after
 * creation; `purpose` is editable; `status` is the enabled/disabled toggle. */
export interface WebhookEndpoint {
  endpointId: string;
  purpose: string;
  status: "enabled" | "disabled";
  createdTs: number;
  token: string;
  /** Verification preset fixed at creation (M4 §2). `generic` = URL-token only;
   * `slack`/`github` add the platform's challenge/HMAC verification. */
  platform: "generic" | "slack" | "github";
  /** Whether a signing secret is configured. The secret itself is NEVER echoed
   * on any wire — only this boolean (stricter than `token`). */
  hasSigningSecret: boolean;
  /** Epoch seconds of the last `/in` call that resolved to this token
   * (delivered or dropped alike); 0 = never received. */
  lastReceivedTs: number;
  /** Verified payloads delivered to the member as a chat. */
  deliveredCount: number;
  /** Silently discarded calls (failed signature / disabled / member gone).
   * Unknown-token calls have no endpoint to count against. */
  droppedCount: number;
  /** Coarse reason of the latest drop (`sig_failed` | `disabled` |
   * `member_gone`); "" = never dropped. */
  lastDropReason: string;
}

/** The verification presets a webhook endpoint may bind to (M4 §2). */
/** One AI tool the owner allowed (view model of `McpConnectionDTO`). */
export interface McpConnection {
  id: string;
  /** What the tool calls itself; may be "". */
  clientName: string;
  canRead: boolean;
  canWrite: boolean;
  /** Reaches everyone on the roster, later members included; `allOutsource` and
   * `members` then wait. */
  allMembers: boolean;
  /** Reaches every outsource member, later ones included. */
  allOutsource: boolean;
  /** The staff picked one by one. */
  members: McpMember[];
  createdTs: number;
  /** 0 = it has never called a tool. */
  lastUsedTs: number;
  /** What `canRead` and `canWrite` cover, as the server's own tools declare it. */
  readable: McpReadable[];
  writable: McpWritable[];
}

export type McpReadable = "chat" | "reply_cards" | "files" | "tasks";
export type McpWritable = "chat" | "reply_cards";

/** What the owner changes about one connection; a field left out stays. */
export interface McpConnectionChange {
  canRead?: boolean;
  canWrite?: boolean;
  allMembers?: boolean;
  allOutsource?: boolean;
  memberIds?: string[];
}

export interface McpMember {
  id: string;
  name: string;
}

/** The owner's answer on the Allow page. */
export type McpConsentDecision = "allow" | "deny";

/** View model of `McpConsentDTO`. */
export interface McpConsent {
  clientName: string;
  redirectHost: string;
  /** Where to send the browser; "" until the owner has answered. */
  redirectUrl: string;
  readable: McpReadable[];
  writable: McpWritable[];
}

export type WebhookPlatform = "generic" | "slack" | "github";

/** One row of a webhook endpoint's /in debug ring buffer (view model of
 * `WebhookRequestLogDTO`; last 5 raw requests, newest first). `outcome` is
 * the closed classification: `delivered` | `dropped:sig_failed` |
 * `dropped:disabled` | `dropped:member_gone` | `challenge` | `ping`.
 * `headers` is the JSON-serialised request header map (≤4 KiB), `body` the
 * raw payload text (≤16 KiB); `truncated` marks that either was cut. */
export interface WebhookRequestLog {
  ts: number;
  outcome: string;
  headers: string;
  body: string;
  truncated: boolean;
}

/** Create-form payload for a new webhook endpoint. `platform` picks the
 * verification preset (default `generic`); `signingSecret` is the write-only
 * shared secret REQUIRED for `slack`/`github`, ignored for `generic` — it is
 * never echoed back on any wire. */
export interface WebhookCreateInput {
  endpointId: string;
  purpose?: string;
  platform?: WebhookPlatform;
  signingSecret?: string;
}

// ── 定期訊息 · scheduled messages (T-f059) ────────────────────────────────────

/** How often a scheduled message repeats. `weekly` reads `dayOfWeek`,
 * `monthly` reads `dayOfMonth`, `daily` reads neither — those three fire once a
 * day at the single wall-clock reading `hour`/`minute` names.
 *
 * `custom` (T-49e7) reads none of those four: it reads the four sets
 * `customMonths`/`customDays`/`customHours`/`customMinutes` and fires at EVERY
 * reading where all four hold at once, so it is the only cadence that can fire
 * more than once a day. Each set is EXPLICIT — "every day" means listing every
 * day; an empty set is a 422, never a silent "all" and never a silent
 * "never". */
export type ScheduleCadence = "daily" | "weekly" | "monthly" | "custom";

/** One recurring message bound to a member (view model of
 * `ScheduledMessageDTO`) — the clock-driven twin of a webhook endpoint: when a
 * wall-clock slot comes due the server delivers `body` down the ordinary chat
 * path. `status` is the reversible enable/disable toggle, NOT a lifecycle —
 * DELETE is the permanent removal.
 *
 * `lastFiredSlot` is the IDENTIFIER of the slot already delivered (e.g.
 * `2026-08-10T09:00+08:00`), never a "last run at" clock; `lastFiredTs` is the
 * human-facing time of the last ACTUAL delivery and takes no part in the
 * fire/skip decision. */
export interface ScheduledMessage {
  id: string;
  memberId: string;
  label: string;
  body: string;
  cadence: ScheduleCadence;
  /** 0=Sunday … 6=Saturday. Read only by `weekly`. */
  dayOfWeek: number;
  /** 1–31. Read only by `monthly`. A month without that day is SKIPPED whole
   * (RFC 5545), never clamped — so 29/30/31 silently miss some months. */
  dayOfMonth: number;
  hour: number;
  minute: number;
  /** Months of the year `custom` fires on (1–12), sorted and deduplicated.
   * Empty for every other cadence; never empty for `custom` — a row that
   * reaches this view model always LISTS its months, including the whole year.
   * (Absent-means-every-month is a rule of the CREATE/PATCH request only.) */
  customMonths: number[];
  /** Days of the month `custom` fires on (1–31), sorted and deduplicated.
   * EMPTY for every other cadence, and never empty for `custom`. Membership is
   * decided day by day: a listed day the month lacks is dropped for THAT DAY
   * only, so [1,15,31] in February fires on the 1st and the 15th. */
  customDays: number[];
  /** Hours of the day `custom` fires on (0–23), read in `timezone`. Empty for
   * every other cadence; never empty for `custom`. */
  customHours: number[];
  /** Minutes of the hour `custom` fires on (0–59), read in `timezone`. Empty
   * for every other cadence; never empty for `custom`. */
  customMinutes: number[];
  /** IANA zone name the wall-clock slot is computed in. */
  timezone: string;
  status: "enabled" | "disabled";
  lastFiredSlot: string;
  lastFiredTs: number;
  createdTs: number;
}

/** Create-form payload for a new scheduled message (mirrors
 * `ScheduledMessageCreateDTO`). `body`/`cadence`/`timezone` are REQUIRED
 * UNCONDITIONALLY — a defaulted timezone would sooner or later be read as
 * "wherever the server happens to run". The rest is required or ignored
 * ACCORDING TO `cadence`: `daily`/`weekly`/`monthly` need `hour`+`minute`
 * (omitting either is a 422, never a silent midnight), `custom` needs the four
 * sets instead — months being the one it may omit, see `customMonths` — and
 * never reads `hour`/`minute`/`dayOfWeek`/`dayOfMonth`. That
 * is why `hour`/`minute` are optional HERE and required in practice for the
 * calendar cadences — a `custom` schedule must not have to send two values it
 * never reads. `label` omitted = no label; `dayOfWeek` omitted = 0;
 * `dayOfMonth` omitted = 1. */
export interface ScheduledMessageCreateInput {
  label?: string;
  body: string;
  cadence: ScheduleCadence;
  dayOfWeek?: number;
  dayOfMonth?: number;
  hour?: number;
  minute?: number;
  /** 🔴 The ONE set whose ABSENCE carries a meaning: omitted on a `custom`
   * create means EVERY month (1–12), because a client written before round 2
   * never sends it and its schedules always did fire every month. An
   * explicitly EMPTY array is still a 422 — "never fires" and "always fires"
   * may not be one keystroke apart. So `undefined` and `[]` are two different
   * requests here, and nothing between this type and the wire may collapse
   * them. */
  customMonths?: number[];
  /** REQUIRED (and non-empty) when `cadence` is `custom`; ignored otherwise. */
  customDays?: number[];
  customHours?: number[];
  customMinutes?: number[];
  timezone: string;
}

/** Partial edit of a scheduled message (mirrors `ScheduledMessageUpdateDTO`):
 * only the supplied fields change. `status` flips the enable/disable toggle;
 * `id` and `memberId` are immutable and are not editable here. */
export interface ScheduledMessageUpdate {
  label?: string;
  body?: string;
  cadence?: ScheduleCadence;
  dayOfWeek?: number;
  dayOfMonth?: number;
  hour?: number;
  minute?: number;
  /** Switching a schedule TO `custom` must supply the day/hour/minute sets in
   * the SAME request unless the stored row already carries them; switching
   * AWAY leaves them stored and unread, so switching back does not lose the
   * choice.
   *
   * `customMonths` is the exception, and it is the same exception as on
   * create: omitting it on a switch-to-`custom` of a row that has never
   * carried months means EVERY month, while omitting it on a row that already
   * lists months means unchanged. `[]` remains a 422 either way. */
  customMonths?: number[];
  customDays?: number[];
  customHours?: number[];
  customMinutes?: number[];
  timezone?: string;
  status?: "enabled" | "disabled";
}

// ── Resume summary (Resume summary panel section, T-8b0d) ─────────────────────

/** The size/概要 block of a resume snapshot (view model of
 * `ResumeOverviewDTO`) — the peek-then-decide counts/sizes: `chatCount`/
 * `chatChars` describe what THIS snapshot carries, `tasksOpenTotal` is ALL the
 * target's open tasks (may exceed the bounded `tasks` rows), `tasksDetailChars`
 * sums every returned row's `detailChars` (the plan text a full task pull would
 * load), `cardsWaiting`/`cardsAnsweredRecent` count the target's reply cards.
 * `stepsOnAnsweredCard` counts only the bounded task rows carried here; it is
 * a pointer count, not proof that a step is done. */
export interface ResumeOverviewView {
  chatCount: number;
  chatChars: number;
  tasksReturned: number;
  tasksOpenTotal: number;
  tasksDetailChars: number;
  cardsWaiting: number;
  cardsAnsweredRecent: number;
  /** Size of the roster block THIS snapshot carries (T-1b09). Reported
   * separately from `tasksDetailChars` on purpose: that one counts text the
   * snapshot does NOT carry. */
  rosterChars: number;
  /** Size of the machine block THIS snapshot carries (T-1b09). */
  machinesChars: number;
  /** Number of carried task steps whose latest card is answered while the step
   * is still in_progress. This is a pointer to work needing attention, not a
   * completion signal. */
  stepsOnAnsweredCard: number;
  /** Character cost of the answered-card pointers carried in this snapshot. */
  stepsOnAnsweredCardChars: number;
}

/** The CUT POINT of the snapshot's chat (view model of `ResumeChatCutDTO`):
 * whether whole messages exist that this payload does NOT carry, and how to go
 * and get them.
 *
 * 🔴 TRUNCATION, not collapse. `ChatMessage.bodyOmittedChars` reports a message
 * that IS here with part of its text folded away; this reports messages that
 * are NOT here at all. The panel must word the two differently — see the
 * `chatEarlierOmitted` / `bodyOmitted` i18n leaves. */
export interface ResumeChatCutView {
  /** true ⇒ at least one message involving the subject was left out. */
  omitted: boolean;
  /** How to retrieve what was cut, stated concretely by the SERVER. The panel
   * shows it VERBATIM — re-writing it here would be the cockpit inventing a
   * recovery procedure it cannot keep in step with the endpoint. "" when
   * nothing was cut. */
  hint: string;
}

/** One roster entry in the wake snapshot (view model of
 * `ResumeRosterMemberDTO`) — who else is in the studio and how to reach them.
 * `id` is what you address a message to; names are editable and roles repeat,
 * so the panel shows BOTH and never treats the name as an address. */
export interface ResumeRosterMemberView {
  id: string;
  name: string;
  /** `member` | `outsource` — permanent members vs disposable contractors. */
  kind: string;
  /** The role's display name. The wire carries NO `role_key` on this row —
   * only the name — so the panel shows what the server sends and does not
   * synthesise a key. "" for contractors, which carry no role. */
  roleName: string;
  /** The role's own definition text (capped server-side). "" for contractors,
   * which carry `currentTask` instead. */
  duty: string;
  /** The TITLE of the one task a contractor is bound to; "" for members. */
  currentTask: string;
  /** The bound task's status — contractors only. It is also what tells a
   * `0/0` progress apart: non-empty ⇒ a bound task with no steps yet, "" ⇒ no
   * bound task at all. */
  taskStatus: string;
  waitingReason: string;
  progressDone: number;
  progressTotal: number;
  /** Which machine that member runs on (live binding); "" when unbound. */
  machine: string;
  /** The online/offline status the roster block reports. */
  presence: string;
}

/** One machine in the wake snapshot's machine block (view model of
 * `ResumeMachineDTO`). `machineId` is the STABLE id — address a machine by id,
 * never by the name a host reports for itself. */
export interface ResumeMachineView {
  machineId: string;
  displayName: string;
  online: boolean;
}

/** The machine block of the wake snapshot (view model of `ResumeMachinesDTO`):
 * the machine LIST plus which one the subject is standing on. `youAreOn` is the
 * SERVER-RECORDED binding, "" when there is none yet. */
export interface ResumeMachinesView {
  list: ResumeMachineView[];
  youAreOn: string;
}

/** One pointer from a LIGHT task row to a reply card that is already
 * answered while the step remains in_progress. The card body is deliberately
 * absent; read it with `get_reply_card`. This never means the step is done —
 * the answer may require a change rather than approval. */
export interface ResumeAnsweredCardStepView {
  stepId: string;
  stepName: string;
  cardId: string;
  answeredExternally: boolean;
}

/** One LIGHT open-task row inside a resume snapshot (view model of
 * `ResumeTaskDTO`) — NO steps/DoD text; `currentStepId`/`currentStepName` are
 * the first non-terminal step (both "" when the plan is empty or complete),
 * `detailChars` is the size of the plan text this row omits. */
export interface ResumeTaskView {
  id: string;
  taskNo: string;
  title: string;
  typeKey: string;
  status: string;
  priority: string;
  waitingReason: string;
  currentStepId: string;
  currentStepName: string;
  progressDone: number;
  progressTotal: number;
  updatedTs: number;
  detailChars: number;
  /** Steps whose answered reply card has not yet been acted on. Empty is the
   * honest normal case; non-empty is a pointer, never a done state. */
  answeredCardSteps: ResumeAnsweredCardStepView[];
  /** The handover hold (T-91): "" or "reassigning". The wake snapshot was the
   * one task projection that dropped it, so a ticket handed to this member
   * looked like a ticket it had been working on. */
  lock: string;
  /** The predecessor this ticket was last handed over from, "" when never
   * reassigned; `reassignedFromKind` says whether that id is a roster member
   * or an outsource worker. */
  reassignedFrom: string;
  reassignedFromKind: TaskExecutorKind | "";
  /** Ids of the still-open tickets waiting on THIS one (T-91) — the reverse of
   * `deps`. Nothing is messaged about it by owner ruling, so this row is the
   * whole delivery. */
  blocking: string[];
}

/** The Resume summary panel section's snapshot for a TARGET member — the SAME
 * bounded wake snapshot `resume_summary` returns for the caller (view model of
 * `ResumeSummaryDTO`, `GET /api/members/{member_id}/resume-summary`). */
export interface MemberResumeSummaryView {
  identity: string | null;
  chat: ChatMessage[];
  tasks: ResumeTaskView[];
  overview: ResumeOverviewView;
  note: string;
  /** When the snapshot was assembled, `YYYY-MM-DD HH:MM:SS ±HH:MM` in the
   * server's zone. It is the ONLY anchor that turns any `tsDisplay` in this
   * payload into "how long ago", so the panel shows it at the TOP: a reader
   * (agent or owner) has no reliable clock of its own to measure against. */
  generatedAt: string;
  /** The chat CUT POINT — whole messages this payload does not carry. */
  chatEarlierOmitted: ResumeChatCutView;
  /** Who else is in the studio (owner ruling rc-4e98c0481852: "All members and
   * contractors and their online / offline status"). Empty ⇒ the snapshot
   * carries no roster block. */
  roster: ResumeRosterMemberView[];
  /** The fleet the subject can reason about; null ⇒ no machine block. */
  machines: ResumeMachinesView | null;
}

/** Partial edit of a webhook endpoint (status toggle, purpose, and/or a
 * signing-secret rotation). `platform` is immutable and cannot be changed here;
 * `signingSecret` (write-only) sets/rotates the secret. */
export interface WebhookUpdate {
  status?: "enabled" | "disabled";
  purpose?: string;
  signingSecret?: string;
}

/**
 * The IDENTITY-ONLY projection of an SSE delta's `payload` (spec/sse.md §2.2).
 *
 * The wire has always carried a payload; spec §2.2 forbids MERGING it, because
 * it is deliberately partial and lacks every server-derived DTO field. What it
 * does carry losslessly is WHICH entity the write touched, and that is a
 * different thing from the entity's values: naming an item lets a subscriber
 * refetch that one item instead of re-downloading its whole list, with the
 * server still the only source of the values that get rendered.
 *
 * So this type is restricted to the payload's IDENTITY fields by construction —
 * `last_read_ts`, `status`, `priority`, `codename` and friends are dropped at
 * the seam and cannot reach a hook, which makes "never merge a payload" a
 * property of the types rather than a rule to remember. Reading the wire's
 * existing fields is NOT a wire change: no frame shape, topic, or endpoint
 * moves (root AGENTS.md: wire changes are spec-first).
 */
export interface SseDeltaNames {
  /** `member` / `task` / `reply_card` / `chat` (message id). */
  id?: string;
  /** `chat`: the message's sender / recipient. */
  from?: string;
  to?: string;
  /** `chat_read`: WHOSE watermark advanced, and in which conversation. */
  reader?: string;
  peer?: string;
}

/**
 * The health of the delta downlink itself, as the UI is allowed to see it.
 *
 * This exists because a dead downlink is otherwise INDISTINGUISHABLE from a
 * quiet one: both render as "no new anything". Publishing the state is what
 * turns a frozen cockpit from a silent lie into something the owner can see and
 * act on. See the shared-downlink block in api/http.ts for the transitions.
 *
 *   "idle"         — nobody subscribed (logged out / torn down). Not a fault.
 *   "connecting"   — no open stream right now; what is on screen may be stale.
 *   "live"         — open and delivering.
 *   "unauthorized" — the session is dead; retrying has STOPPED on purpose.
 */
/**
 * What a 成本歸零 destroyed, as the server read it immediately before the write.
 *
 * Null on a half means there was nothing to clear there — NOT that zero was
 * cleared. The distinction matters because it is the same null semantics the
 * cost READ side uses, so a caller keeps one rule for both.
 */
export type CostResetReceipt = {
  memberId: string;
  clearedCost: number | null;
  clearedBankedCost: number | null;
};

/**
 * What an ACCOUNT 歸零 destroyed: the account's OWN accumulated spend as it
 * stood immediately before the write.
 *
 * Nothing about any member appears here because nothing about any member
 * changed — the account figure and the per-member figures are cleared
 * independently (owner ruling rc-5c5d7c7c6dcd). Null means there was nothing to
 * clear, NOT that zero was cleared, the same rule the read side uses.
 */
export type AccountCostResetReceipt = {
  account: string;
  clearedCost: number | null;
};

export type SseConnectionState = "idle" | "connecting" | "live" | "unauthorized";

export interface SseDelta {
  topic: string;
  /** The identity fields the payload named — empty for a topic whose payload is
   * null (spec §2.2) and empty on a resync, which means "you may have missed
   * anything" and therefore names nothing. */
  names: SseDeltaNames;
  /** Every value in `names`, de-duplicated — the cheap "does this delta touch
   * something I am holding?" test. Empty ⇒ refetch the lot. */
  ids: string[];
  /** `chat` only: present on the delta of a delete, the delete time (epoch
   * seconds). A hook may apply it without a refetch (spec/sse.md §2.2 names it
   * as an exception): a delete cannot be undone, so it cannot go stale. */
  deletedTs?: number;
  /** Set on the transport's own "you may have missed anything" fan, never on a
   * server delta: a server delta can also name nothing. */
  resync?: boolean;
}

/**
 * The typed api client. Structural type — any object with these methods is an
 * `Api`. Presence contract: `activateMember` writes desired_state=online INTENT only;
 * it never flips the member online (server presence drives that). The UI must
 * refetch after mutations rather than optimistically colouring the dot green.
 */
export interface Api {
  /** The whole roster, staff and outsource alike (`GET /api/members`). Pages read
   * it through hooks/sharedRoster, never from here. */
  listMembers(): Promise<Member[]>;
  getMember(id: string): Promise<Member>;
  /** Owner-only personal avatar mutation; raw PNG/JPEG/WEBP/GIF, max 256 KiB.
   * No `state` = the default image; otherwise the image for that activity state. */
  updateMemberAvatar(id: string, file: File, state?: AvatarState): Promise<string>;
  /** Owner-only removal of the default image, or of one state's image. */
  removeMemberAvatar(id: string, state?: AvatarState): Promise<void>;
  /** The owner's own avatar (one image, replace semantics); same formats and
   * 256 KiB cap as a member avatar. Answers the new image's URL. */
  updateOwnerAvatar(file: File): Promise<string>;
  /** Idempotent removal of the owner's own avatar. */
  removeOwnerAvatar(): Promise<void>;
  /**
   * Write desired_state=online INTENT — and, when `machineId` is given, BIND the agent
   * to that machine (sent as `{machine_id}` in the activate body; the field was
   * renamed from the prior `host`). This is the spawn/wake path AND the permanent
   * "move agent" rebind — passing a new `machineId` sticks the agent to that
   * machine. Omitting `machineId` sends `{}` (no machine override → server
   * default). Does NOT flip online — no optimistic green; the caller refetches.
   *
   * 🔴 RETURNS {@link MemberActivateResult} — do NOT widen this back to
   * `Promise<void>` (T-7fa1). An activate always answers 200 because the intent
   * is persisted before dispatch, so the resolve/reject axis cannot tell the
   * caller whether a START actually reached a warden. `activationPending` is
   * the only signal that distinguishes them, and a `void` signature deletes it
   * at the type level: that is exactly how every wake surface ended up showing a
   * permanent 「喚醒中…」 for a wake that was never sent.
   */
  activateMember(id: string, machineId?: string): Promise<MemberActivateResult>;
  /**
   * Relocate a member to a machine (`POST /api/members/{id}/relocate` {machine_id}).
   * The owner cockpit's 改機器 for a roster member — PLACEMENT ONLY: it writes the
   * owner-pinned desired_machine_id and runs the server's event-driven reconcile
   * (a LIVE member auto-migrates onto the chosen machine; an offline member just
   * re-pins for the next wake), but it NEVER touches desired_state — unlike
   * `activateMember`, a relocate is not a wake. Does NOT flip online; the caller
   * refetches. Distinct from `activateMember(id, machineId)`, which is the
   * spawn/wake path (desired_state=online + machine bind; live sessions stay
   * in place while offline generations use the stop→start handoff).
   *
   * 🔴 RETURNS {@link MemberRelocateResult} for the same reason activateMember
   * does (T-7fa1): a relocate whose recycle STOP/START never reached a warden
   * answers a clean 200, and `relocation_pending` is the only thing that says
   * "scheduled, not landed".
   */
  relocateMember(id: string, machineId: string): Promise<MemberRelocateResult>;
  /**
   * List the machine registry (`GET /api/machines`). Each row carries the stable
   * `machineId` (activate/rebind + teardown target), the renamable `displayName`,
   * and `online` (warden reachability). The machine picker reads the ONLINE ones;
   * address by `machineId`, only ever DISPLAY `displayName`. Honest passthrough —
   * `online` is never fabricated.
   */
  listMachines(): Promise<MachineView[]>;
  /**
   * Graceful STOP (handover 層3): write desired_state=offline + stamp stopping_since,
   * RETAINING the roster row (status stays active — re-spawnable). Backs the
   * "Stop" (online) and "Cancel" (waking) actions. Does NOT flip online — the
   * warden tears the session down and presence reports stopping→stopped back;
   * the caller refetches (no optimistic state change).
   */
  deactivateMember(id: string): Promise<void>;
  /**
   * Force-stop (immediate kill): POST /api/members/{id}/force-stop → the server
   * dispatches the robust STOP straight to the warden NOW (the warden SIGKILLs the
   * session). Not a shortcut past a countdown — the server arms none on this arm.
   * It is the LAST of the three things that end a soft offboard: the agent's own
   * report_stopped, the deadline the owner opens with acceleratedStopMember, and
   * this. Backs the cockpit's "Force stop" escalation, surfaced once a member is
   * already *stopping*. Does NOT flip online — the caller refetches; presence
   * surfaces stopped.
   */
  forceStopMember(id: string): Promise<void>;
  /**
   * 成本歸零: POST /api/members/{id}/cost/reset → clear ONE actor's estimated
   * spend, both halves at once (the durable banked figure AND the live
   * telemetry figure). Serves staff and outsource workers alike, including one
   * that has left — a RELEASED worker (owner ruling rc-1344cc76a24a) or a
   * departed staff member: an actor that has left can still hold a figure, and
   * the reset has to be able to clear it. Only an id that resolves to nobody is
   * a 404.
   *
   * It does NOT move the account card: since rc-5c5d7c7c6dcd that figure is an
   * accumulator of its own with its own button (resetAccountCost), which is why
   * the ruling above reads as being about account totals — that was true of the
   * model it was written under, one day earlier.
   *
   * 🔴 IRREVERSIBLE (owner ruling rc-7dea0deefa63). Nothing is retained and
   * there is no undo route — call it behind a confirm, never optimistically.
   *
   * Resolves with a RECEIPT of what was destroyed, read immediately before the
   * write, because that response is the last moment those numbers exist
   * anywhere. Null on a half means there was nothing to clear there, NOT that
   * zero was cleared — the same null semantics the read side uses, so the
   * caller reuses one summing rule. After the reset the 估計$ cell falls back
   * to the dash on its own; the caller refetches.
   */
  resetMemberCost(id: string): Promise<CostResetReceipt>;
  /**
   * 帳號歸零: POST /api/accounts/cost/reset → set ONE account's own accumulated
   * spend back to 0 (owner ruling rc-5c5d7c7c6dcd「分開：帳號卡自己一份數字，清它
   * 不動成員」).
   *
   * 🔴 It touches NO member or worker figure. Since that ruling the account card
   * is not a fold over the actors on the account — it is an accumulator of its
   * own, fed by the increase each telemetry report brings — so this clears the
   * card and leaves every 估計$ underneath it exactly where it was.
   *
   * IRREVERSIBLE: nothing is retained and there is no undo route, so call it
   * behind a confirm. Resolves with a RECEIPT of the figure destroyed, which is
   * the last moment it exists; null means there was nothing to clear. An account
   * nobody has reported under is not an error — the same 200 with null — so a
   * second press reads as honest rather than broken. Refetch monitoring after
   * it: the card is folded from that read.
   */
  resetAccountCost(account: string): Promise<AccountCostResetReceipt>;
  /**
   * 加速停止 (accelerated stop): POST /api/members/{id}/accelerated-stop → put a
   * wind-down that is ALREADY OPEN on the server's stop.accelerated_grace_secs
   * clock and TELL the member (the write fans an offboard notice whose sentence
   * now quotes a deadline).
   *
   * The MIDDLE rung of 停止 → 加速停止 → 強制停止 (owner 2026-08-21). It
   * ESCALATES; it does not initiate: a member nobody has asked to stop is a 409,
   * because a clock on a member that was told nothing is a deadline it never
   * heard about. So is a member with no live session, and one already cut off by
   * 強制停止. Does NOT flip online — the caller refetches.
   */
  acceleratedStopMember(id: string): Promise<void>;
  /**
   * Dismiss (soft delete): DELETE the member → status=removed + desired_state=offline.
   * PURE SEAM, no UI entry — the 解散 button was removed from MemberDetailPanel
   * per owner acceptance; the backend route (and this client mirror) stays.
   */
  dismissMember(id: string): Promise<void>;
  /** Edit a member's name / runtime / model / effort (`PATCH /api/members/{id}`).
   * PATCH semantics — only supplied fields ride the body. The write answers a
   * bounded receipt (`{id}`, T-91), not the member row, so this resolves VOID:
   * the row it used to parse and return was never read by any caller, and the
   * cockpit refetches. */
  patchMember(id: string, patch: MemberPatch): Promise<void>;
  /** Refocus context (online-only server-side). */
  refocusMember(id: string): Promise<void>;
  /** List a member's webhook endpoints (`GET /api/members/{id}/webhooks`),
   * oldest→newest. Each row carries the opaque token for URL composition. */
  listWebhooks(memberId: string): Promise<WebhookEndpoint[]>;
  /** Create a webhook endpoint on a member (`POST /api/members/{id}/webhooks`).
   * The server mints the token and returns it on the endpoint. Rejects (throws)
   * on a blank/duplicate/invalid endpoint_id (409/422). */
  createWebhook(
    memberId: string,
    input: WebhookCreateInput,
  ): Promise<WebhookEndpoint>;
  /** Toggle status / edit purpose of a webhook endpoint
   * (`PATCH /api/members/{id}/webhooks/{endpointId}`). endpoint_id is immutable. */
  updateWebhook(
    memberId: string,
    endpointId: string,
    patch: WebhookUpdate,
  ): Promise<WebhookEndpoint>;
  /** The AI tools the owner allowed, oldest first (`GET /api/mcp-connections`). */
  listMcpConnections(): Promise<McpConnection[]>;
  /** Change what one may do, from its next call (`PATCH
   * /api/mcp-connections/{id}`, owner only). */
  updateMcpConnection(
    connectionId: string,
    change: McpConnectionChange,
  ): Promise<McpConnection>;
  /** Cut one off (`DELETE /api/mcp-connections/{id}`); answers those left. */
  disconnectMcpTool(connectionId: string): Promise<McpConnection[]>;
  /** Read an AI tool's request to connect (the Allow page's query string), or
   * answer it (`POST /api/mcp-consents`, owner only). */
  answerMcpConsent(query: string, decision?: McpConsentDecision): Promise<McpConsent>;
  /** Permanently revoke a webhook endpoint
   * (`DELETE /api/members/{id}/webhooks/{endpointId}`) — the token dies. */
  deleteWebhook(memberId: string, endpointId: string): Promise<void>;
  /** The endpoint's /in debug ring buffer, newest first (last 5 raw requests;
   * `GET /api/members/{id}/webhooks/{endpointId}/requests`, owner/admin-agent). */
  listWebhookRequests(
    memberId: string,
    endpointId: string,
  ): Promise<WebhookRequestLog[]>;
  /** List a member's scheduled messages, oldest→newest
   * (`GET /api/members/{id}/scheduled-messages`, T-f059). The member may be an
   * assistant OR an `ow-` outsource worker — the recipient rule ordinary chat
   * uses. */
  listScheduledMessages(memberId: string): Promise<ScheduledMessage[]>;
  /** Create a scheduled message on a member
   * (`POST /api/members/{id}/scheduled-messages`). The delivery cursor is
   * seeded to the slot most recently elapsed, so a fresh schedule never fires
   * on the spot. */
  createScheduledMessage(
    memberId: string,
    input: ScheduledMessageCreateInput,
  ): Promise<{ id: string }>;
  /** Edit a scheduled message, including the enable/disable toggle
   * (`PATCH /api/members/{id}/scheduled-messages/{scheduleId}`). Re-aiming any
   * cadence/slot field moves the cursor to the slot most recently elapsed, so
   * an edit never fires the slot it crosses. */
  updateScheduledMessage(
    memberId: string,
    scheduleId: string,
    patch: ScheduledMessageUpdate,
  ): Promise<{ id: string }>;
  /** Permanently remove a scheduled message
   * (`DELETE /api/members/{id}/scheduled-messages/{scheduleId}`) — distinct
   * from `status: disabled`, which is the reversible suspend. */
  deleteScheduledMessage(memberId: string, scheduleId: string): Promise<void>;
  /** The target member's bounded wake snapshot (Resume summary panel section,
   * T-8b0d) — the SAME `resumeSnapshotParts` assembly `resume_summary` uses for
   * the caller, here for `memberId`
   * (`GET /api/members/{member_id}/resume-summary`, owner/admin-agent only —
   * an ordinary agent token → 403). LAZY by contract: the panel calls this
   * only when its Resume summary section is expanded, never on panel mount. */
  getMemberResumeSummary(memberId: string): Promise<MemberResumeSummaryView>;
  /** List the conversation with `withId`, oldest→newest. `limit` mirrors the
   * server's `?limit=` param: omitted → the server's recent window (default
   * 30); `-1` → the WHOLE history (the M2-3 gallery's full-history path — the
   * gallery aggregates every attachment of a conversation, so it must not be
   * truncated to the recent window).
   *
   * `before` (T-bf82 scrollback) is the composite keyset cursor
   * (`?before_ts=&before_id=`, both together): the page becomes the `limit`
   * messages strictly OLDER than that (ts, id) point, still oldest→newest.
   * A page shorter than `limit` means the history is exhausted.
   *
   * READ-ONLY ON EVERY PATH (T-48): listing a conversation advances NO read
   * watermark — not the newest window, not a history page. Marking a
   * conversation read is `markChatRead` and nothing else, so a caller that
   * must keep the thread fresh WITHOUT consuming the unread badge (a
   * backgrounded window) just calls this. The `peekChat` twin that used to
   * carry that case was merged into this method in T-48. */
  listChat(
    withId: string,
    limit?: number,
    before?: ChatCursor,
  ): Promise<ChatMessage[]>;
  /** One ANCHOR WINDOW of the conversation (`?start_id=` / `?end_id=`,
   * T-48 ③), oldest→newest, READ-ONLY like every other read door here.
   *
   * 🔴 WHY THIS EXISTS AND `listChat` COULD NOT DO IT. "跳到原訊息" is handed a
   * message id and nothing else. The only cursor this API used to have walks
   * BACKWARDS from a (ts, id) the caller must already hold, so a target older
   * than the loaded window was unreachable: the cockpit looked for the row in
   * the DOM, did not find it, and scrolled to the bottom — which is exactly
   * what a successful jump to a recent message looks like. The two ends here
   * are the two halves of that jump: `endId` fetches the context ABOVE the
   * target, `startId` the context BELOW it, and neither pulls the whole
   * history to get there.
   *
   * REJECTS on an id no message carries (404 — deliberately NOT an empty page,
   * because an empty page is what a real window at the end of the stream
   * returns and the two must stay distinguishable). See {@link ChatAnchor}. */
  listChatWindow(
    withId: string,
    anchor: ChatAnchor,
    limit: number,
  ): Promise<ChatMessage[]>;
  /** Read back ONE named message in full (`GET /api/chat?ids=<id>`), with NO
   * read-watermark side effect. Rejects when the id names nothing (the server
   * refuses the whole call) and when the read fails.
   *
   * 🔴 THIS IS NOT THE MACHINE THAT WAS DELETED, AND THE DIFFERENCE IS THE WHOLE
   * POINT. Until 2026-08-21 the thread carried a background REFETCHER for quoted
   * messages: it ran on its own, decided for itself which ids were still owed,
   * kept that debt across renders and peers, retried, and repaired an earlier
   * wrong answer when a later event arrived. That shape is gone and must not
   * come back — three of its states ("fetched", "missing", "not asked yet") drew
   * the same pixels, so a wrong answer looked exactly like a right one.
   *
   * What this is instead:
   *   • it happens ONLY because a person clicked something;
   *   • it asks for ONE message, once, and the answer is used immediately;
   *   • a failure is said out loud where the click happened and then forgotten
   *     — no retry, no queue, no state that outlives the click.
   * There is deliberately no batching, no cache and no id set. If you find
   * yourself adding one, you are rebuilding the deleted machine.
   *
   * "One click, one call" is pinned by `ChatArea.quote-no-fetch.test.tsx`'s
   * "a click on the quote costs exactly one request, and repainting costs none";
   * the failure half — said once, never retried — is
   * `ChatArea.reply-to.test.tsx`'s "says so, in place and once, when that one
   * read fails". (`quote-no-fetch`'s api proxy deliberately registers no failure
   * state, which is why the two halves live apart.) Together they are what stands
   * between this and the thing it replaced. */
  getChatMessage(id: string): Promise<ChatMessage>;
  /** The OLDEST message `withId` sent the owner that is still above the owner's
   * read watermark for that conversation (`GET /api/chat?unread=true&with=<id>
   * &limit=1`), or `null` when nothing is unread. Read-only like every other
   * read door here. Messages between `withId` and other members never count,
   * so this is the answer a loaded page cannot give once they fill it. */
  getFirstUnreadChat(withId: string): Promise<ChatMessage | null>;
  /** One page of the messages in the conversation with `withId` whose body —
   * or, for a reply-card message, the card's question body or free-text
   * answer — contains `q` (`GET /api/chat?with=&q=`; ASCII letters match
   * regardless of case), among the messages the owner sent or received — member-to-member
   * messages are not searched. The first page is the newest matches; pass the
   * page's `nextCursor` back to get the next OLDER page. Each page is oldest→newest. Deleted
   * messages are not searched. Read-only. */
  searchChat(withId: string, q: string, cursor?: string): Promise<ChatSearchPage>;
  /** The M2 gallery query (`GET /api/chat/attachments?with=<memberId>`): every
   * attachment of the member's conversations, flattened newest→oldest —
   * owner↔member BOTH directions AND the member's inter-agent threads — each
   * row carrying the sender id + server-resolved display name + send time.
   * READ-ONLY, like every read door on this API since T-48 — the only thing
   * that advances a read watermark is `markChatRead`. */
  listChatAttachments(withId: string): Promise<GalleryAttachment[]>;
  /** Mint the share link for one attachment
   * (`GET /api/chat/attachments/{id}/share-link`): resolves to the blob's
   * server-relative serve path carrying its `?sig=` file-level HMAC credential
   * — anyone holding the URL may read exactly this one blob, nothing else, no
   * expiry. It is NOT permanent: the sig is derived from the key that signs at
   * mint time, so removing that key from the signing-key ring voids it, along
   * with every other link that key signed (T-62). Callers prefix the page
   * origin to form the absolute, sendable URL. Unknown id → 404 (throws). */
  getChatAttachmentShareLink(attachmentId: string): Promise<string>;
  /** Post a chat message; answers the new message's id. May carry text and/or
   * MULTIPLE `attachments` (pasted images AND/OR files, mixed, each uploaded
   * first) — all riding the SAME message. Empty (no body AND no attachments)
   * is rejected by the server (400); over the server's count cap (10) is a 400
   * too. */
  postChat(msg: {
    to: string;
    body: string;
    attachments?: ChatAttachmentInput[];
    /** The id of the message this post REPLIES TO, when it is a reply. The
     * server checks it EXISTS — and nothing else: a reply may quote a message
     * out of another conversation (owner ruling, 2026-08-21). The server is the
     * only writer of the stored link; a forged `meta.reply_to` is dropped.
     * Omitted on an ordinary post. */
    replyTo?: string;
    /** The selected piece of the `replyTo` message this reply quotes. Requires
     * `replyTo`; trimmed; over 1000 characters is a 400 (never truncated). Not
     * checked against the quoted text. Omitted on a whole-message reply. */
    replyExcerpt?: string;
    /** Machine-readable keys stored ON the message, for a reader that must not
     * have to parse the visible body.
     *
     * 🔴 THREE KEYS ARE NOT YOURS TO SET. The server DELETES `reply_to` and
     * `reply_excerpt` (use the `replyTo` / `replyExcerpt` params — the server
     * is the only writer of both) and
     * OVERWRITES `attachments` when the post carries any. Every other key is
     * stored verbatim. Omitted ⇒ no keys of its own. */
    meta?: Record<string, unknown>;
  }): Promise<string>;
  /** Mark a conversation (with `peer`) read up to `lastReadTs` — the caller's own
   * read watermark (reader = the verified JWT sub server-side; anti-spoof). The
   * watermark is monotonic; a stale ts is a no-op. Answers a bounded receipt —
   * the effective watermark plus whether THIS call advanced it — never the read
   * surface (T-133). */
  markChatRead(mark: {
    peer: string;
    lastReadTs: number;
  }): Promise<ChatMarkReadReceipt>;
  /** Delete one of the owner's own ordinary messages sent less than 24 hours
   * ago (`DELETE /api/chat/{id}`, owner only, no undo). Answers the
   * message with `deletedTs` set; deleting an already deleted message
   * answers it unchanged. Someone else's message, a task message, a reply-card
   * message or one older than 24 hours → 409; unknown id → 404. */
  deleteChatMessage(id: string): Promise<ChatMessage>;
  /** List read receipts for a `peer` conversation (`GET /api/chat/reads?with=`).
   * The UI reads the PEER's receipt to know how far the peer has read the owner's
   * messages (drives the per-message "read ✓" badge). */
  listChatReads(peer: string): Promise<ChatReadReceipt[]>;
  /** The owner's chat-list groups, staff groups first, each tab in display order. */
  getChatGroups(): Promise<ChatGroupView[]>;
  /** Replace both tabs' groups (`PUT /api/chat/groups`) and answer the stored
   * state, with server ids for the new groups. 422 on a bad name, a repeated
   * or wrong-tab member, a staff group with task types, an unknown group or
   * task type; nothing is written then. */
  putChatGroups(groups: ChatGroupWrite[]): Promise<ChatGroupView[]>;
  /** The owner's chat 建議回覆: member id → sentences in display order. A member
   * with none, or who left the roster, is absent. */
  getChatSuggestedReplies(): Promise<Record<string, string[]>>;
  /** Replace one member's sentences and answer what was stored (trimmed). `[]`
   * removes them. 422 on a blank or over-long entry, too many entries, or a
   * member who is not on the roster; nothing is written then. */
  putChatSuggestedReplies(memberId: string, replies: string[]): Promise<string[]>;
  /** Every pending reminder of every member and task, soonest first. */
  listReminders(filter: ReminderFilter): Promise<ReminderView[]>;
  /** 422 on a blank body or a time that is not in the future, 409 on a closed task. */
  createReminder(reminder: ReminderCreate): Promise<ReminderView>;
  /** 404 once it was sent or cancelled. */
  updateReminder(id: string, change: ReminderUpdate): Promise<ReminderView>;
  deleteReminder(id: string): Promise<void>;
  /** The owner's 建議回覆 per task type: type key → sentences in display order.
   * A type with none is absent. */
  getTaskManualSuggestedReplies(): Promise<Record<string, string[]>>;
  /** Replace one task type's sentences and answer what was stored (trimmed).
   * `[]` removes them. 422 on a blank or over-long entry or too many entries,
   * 404 when no manual has the key; nothing is written then. */
  putTaskManualSuggestedReplies(typeKey: string, replies: string[]): Promise<string[]>;
  /**
   * List reply cards (`GET /api/reply-cards?status=`). `waiting` returns every
   * card still waiting for the owner, LONGEST-WAITING FIRST (created_ts
   * ascending); `answered` returns cards answered
   * within the last 24 hours, newest answer first; `expired` returns cards that
   * were marked expired within the last 24 hours, newest first (older
   * answered/expired cards drop off these lists but live forever in chat
   * history).
   *
   * LIGHT ROWS, ALWAYS — `ReplyCardRow`, never `ReplyCard` (the `?view=full`
   * projection is gone, owner 2026-09-07). A caller that needs a card's
   * interior reads that ONE card with `getReplyCard`, which is what the panes
   * do when the owner opens a row.
   */
  listReplyCards(
    status: "waiting" | "answered" | "expired",
  ): Promise<ReplyCardRow[]>;
  /**
   * One page of the external cards that were answered by the external person or
   * expired (`GET /api/reply-cards?external=true`), newest first, of all time.
   * `beforeId` is the last row held; the page starts after it (404 when that
   * row is not in the list any more). Fewer rows than `limit` is the last page.
   */
  listExternalReplyCards(
    status: "answered" | "expired",
    page: { limit: number; beforeId?: string },
  ): Promise<ReplyCardRow[]>;
  /**
   * Read ONE reply card in full (`GET /api/reply-cards/{card_id}`). B3's
   * inline chat card fetches the card this way — a chat message only carries
   * `replyCardId`, so the thread refetches the single card for the options /
   * status / answer, and again on every `reply_card` SSE delta (the
   * chat↔replies two-way sync). Unknown id → 404 (throws ApiError).
   */
  getReplyCard(id: string): Promise<ReplyCard>;
  /** Reply-card counts behind `GET /api/reply-cards/count`. `waiting` is the nav
   * badge (answered cards never count it). `answered` is the recently-answered
   * (24h) count the 請示 page uses to render its collapsed 「已回覆」
   * header (and hide the pane at zero) WITHOUT fetching the answered list. Kept
   * as its own cheap endpoint so both refetch on every `reply_card` SSE delta
   * without pulling the lists. */
  getReplyCardCount(): Promise<ReplyCardCounts>;
  /** The owner's TOTAL chat unread count behind the 辦公室 nav red dot
   * (`GET /api/chat/unread-count`). A dot shows when > 0 (the nav renders a
   * plain red dot, not the number). Kept as its own cheap endpoint so the dot
   * can refetch on every `chat` / `chat_read` SSE delta without pulling the
   * roster. */
  getChatUnreadCount(): Promise<number>;
  /**
   * Answer a WAITING card (`POST /api/reply-cards/{id}/answer`) — the ONLY way
   * a card ever closes (no close/skip verb exists). The answer is an option
   * LIST and/or free text (+ attachments); empty → 400 (and `optionIdxs: []`
   * IS empty), an out-of-range index → 400, more than one index on a `single`
   * card → 400, already answered → 409 (all reject as ApiError). Returns the answered
   * card; the caller refetches lists + count (the SSE delta also fans).
   */
  answerReplyCard(
    id: string,
    answer: ReplyCardAnswerInput,
  ): Promise<ReplyCardWriteReceipt>;
  /**
   * Revise an ANSWERED card's answer (`PUT /api/reply-cards/{id}/answer` —
   * 重新決定, the owner changing their OWN answer). Same body + validation as
   * POST; a waiting card is a 409 (answer it with POST). The answer is replaced
   * wholesale, answeredTs re-stamps, and status STAYS `answered` — a revision
   * never reopens the card or re-counts the badge.
   */
  reanswerReplyCard(
    id: string,
    answer: ReplyCardAnswerInput,
  ): Promise<ReplyCardWriteReceipt>;
  /**
   * Mark a WAITING card expired (`POST /api/reply-cards/{id}/expire` — 作廢,
   * the terminal exit that is NOT an answer; its author, the owner, or an admin
   * agent may press it — T-1b88). No body, no undo, no
   * reopen; answered/expired → 409, unknown id → 404 (thrown as ApiError). The
   * server releases any bound task/step hold exactly like a first answer — an
   * orphaned card on a closed task is still expirable (its only exit). Returns
   * the expired card; the caller refetches lists + count (the SSE delta also
   * fans).
   */
  expireReplyCard(id: string): Promise<ReplyCardWriteReceipt>;
  /**
   * The owner provides a WAITING `secret` card's value
   * (`POST /api/reply-cards/{id}/secret`). The value goes in the request body
   * and nowhere else; the receipt never echoes it. 400 empty/over the limit,
   * 403 not the owner, 404 unknown, 409 not a waiting secret card or its task
   * closed, 503 the vault key is missing.
   */
  provideReplyCardSecret(id: string, value: string): Promise<ReplyCardWriteReceipt>;
  /**
   * The owner's 延後 (`PUT /api/reply-cards/{id}/snooze`): keep a WAITING
   * card out of the badge until `untilTs` (epoch seconds, later than now and at
   * most 90 days ahead), or bring it back now with `null`. The card stays
   * waiting and can still be answered or expired. 422 past/too far, 409 the
   * card is answered or expired, 404 unknown.
   */
  snoozeReplyCard(
    id: string,
    untilTs: number | null,
  ): Promise<ReplyCardSnoozeReceipt>;
  /**
   * Hand a waiting card to someone outside (`POST /api/reply-cards/{id}/external`,
   * owner only). 400 a note over its limit, 409 an already external card, one no
   * longer waiting, or a station that has no public https address yet
   * (`putExternalBaseUrl`).
   */
  makeReplyCardExternal(id: string, write: ReplyCardExternalWrite): Promise<ReplyCardExternalReceipt>;
  /** Change the settings of an external card (`PATCH /api/reply-cards/{id}/external`).
   * The link keeps working. 409 not external, or `allowAttachments` once the person
   * asked has answered or the card is settled. */
  updateReplyCardExternal(id: string, change: ReplyCardExternalPatch): Promise<ReplyCardExternalReceipt>;
  /** Turn a waiting external card back into an ordinary one
   * (`DELETE /api/reply-cards/{id}/external`, owner only); its link stops working.
   * 409 not external, already answered outside, or no longer waiting. */
  turnBackExternalReplyCard(id: string): Promise<ReplyCardWriteReceipt>;
  /** Stop the link of an external card that has been answered, settled or not
   * (`DELETE /api/reply-cards/{id}/external-link`, owner only); the answer stays.
   * 409 not answered yet, or the link is already gone. */
  revokeExternalLink(id: string): Promise<ReplyCardWriteReceipt>;
  /** Confirm the external person's answer, which hands it to the member
   * (`POST /api/reply-cards/{id}/external-answer/confirm`). `answeredTs` is
   * `external.answeredTs` of the card on the owner's screen: 409 when that person
   * changed the answer since, has not answered yet, or the card no longer waits.
   * With `addition` the member reads both, and the owner's words win where the two
   * differ; the person outside never learns of it. */
  confirmExternalAnswer(
    id: string,
    answeredTs: number,
    addition?: ReplyCardAdditionInput,
  ): Promise<ReplyCardWriteReceipt>;
  /** The `secret` value that person provided, for the owner to look at before
   * confirming it (`POST /api/reply-cards/{id}/external-answer/secret/reveal`);
   * looking changes nothing. 🔴 Untrusted, and a secret: keep it in the state of
   * the component that shows it and nowhere else. 409 once the card is no longer
   * under review, or that person provided no value. */
  revealExternalSecret(id: string): Promise<string>;
  /** Tell the station which public https address the owner opened it on
   * (`PUT /api/external-base-url`); external links are built from the last one. */
  putExternalBaseUrl(baseUrl: string): Promise<void>;
  /**
   * The external answer page's read (`GET /api/external-cards/{token}`). Sent
   * without any sign-in this browser holds. 404 unknown link, 429 read too often.
   */
  getExternalCard(token: string): Promise<ExternalCardView>;
  /** Answer it (`POST /api/external-cards/{token}/answer`), or change the answer
   * while the owner has not settled it; resolves to the answer as stored. 400 empty
   * or too long, 409 settled, or `replaces` is not the answer the card has. */
  answerExternalCard(token: string, answer: ExternalCardAnswerInput): Promise<ExternalCardAnswerView>;
  /** The same with the value of a `secret` card
   * (`POST /api/external-cards/{token}/secret`), which replaces a message too. */
  provideExternalCardSecret(token: string, value: string, replaces?: number): Promise<ExternalCardAnswerView>;
  /** The background image of `look.customThemes[index]`
   * (`GET /api/external-cards/{token}/backgrounds/{index}`). */
  getExternalCardBackground(token: string, index: number): Promise<Blob>;
  // ── Tasks (M3 任務頁 + 任務卡) ──────────────────────────────────────────────
  /**
   * List tasks as LIGHT list items (the collapsed card's fields +
   * server-computed progress + deps, WITHOUT the heavy steps/description/inputs
   * — those hydrate on expand via getTask; the returned TaskView carries
   * `steps: []` and `description: ""` until then). Priority ordering AND the
   * page's 篩選列 are applied by the SERVER through {@link TaskPageQuery}.
   *
   * `opts.open` (T-2b9d) sends `GET /api/tasks?open=true` — the server drops
   * the terminal (done/terminated/duplicated) rows so the DEFAULT 任務頁 view,
   * which only shows the 未結案 partition, pulls a handful of rows instead of
   * the whole history. Omit it (the default) for the full population — the
   * 清除篩選 全部 view needs every task, and that call is byte-for-byte the
   * unfiltered list as before.
   *
   * `opts.statuses` (T-a3e4) sends one repeated `?statuses=` per state — ASK
   * FOR WHAT IS TICKED. `open=true` only removes the archive; the page was
   * still downloading every live task and then hiding most of them in the
   * browser. Pass the 狀態 dropdown's set verbatim, `reassigning` included (the
   * server matches that one against the handover lock, the same rule the
   * client-side predicate uses). An empty/omitted set means no constraint.
   *
   * `opts.ids` sends one repeated `?ids=` per task id, ANDed with the other
   * filters: a named task that no longer matches them (or no longer exists) is
   * simply absent. At most 200 per call — the server answers 400 above that.
   *
   * `limit` (1–200) / `offset` page the answer; with either, or with a
   * `groupBy`, the rows come in the page's order (open tasks by priority then
   * newest created, then closed tasks newest closed first). Fewer rows than
   * `limit` means the end. `q` matches the id or title, case-insensitively.
   */
  listTasks(
    opts?: TaskPageQuery & { open?: boolean; limit?: number; offset?: number }
  ): Promise<TaskView[]>;
  /**
   * Fetch ONE task's FULL detail (`GET /api/tasks/{id}`): steps, description
   * and the rest of the heavy payload the light list omits. The 任務卡 calls
   * this the first time a card is expanded (and re-calls it when the task's
   * updatedTs moves while expanded) to hydrate the workflow timeline.
   */
  getTask(id: string): Promise<TaskView>;
  /**
   * Fetch ONE step in full (`GET /api/tasks/{task_id}/steps/{step_id}`, T-66) —
   * the only read that carries a step's working-note TEXT.
   *
   * 🔴 It exists because `getTask` stopped carrying it. The task read reports
   * each step's `noteSizeChars` and nothing else, so the 任務卡 draws the 備註
   * entry from that number and calls this ONLY when the reader opens one —
   * owner rc-4c8065fb30a5:「座艙改成點開才抓」. Do not call it per step while
   * rendering a timeline; that is the cost the split removed.
   *
   * A step id that belongs to a different task is a 404 (ApiError), not another
   * task's step.
   */
  getTaskStep(taskId: string, stepId: string): Promise<TaskStepDetailView>;
  /**
   * Fetch ONE task's pinned deliverables in full
   * (`GET /api/tasks/{task_id}/artifacts`, T-66) — the only read that carries
   * an artifact ROW at all: kind / url / name / description / mime /
   * createdTs / createdBy / versionCount.
   *
   * 🔴 It exists because `getTask` stopped carrying them, and T-92 finished the
   * job: a task response has no `artifacts` field of any kind now, only
   * `artifactCount` (owner c-cd063427fb2f started this as an id+label index;
   * T-92 removed even the index). So anything that DRAWS an artifact — or that
   * needs one artifact's id — calls this. ONE call answers the WHOLE ticket — there is
   * deliberately no per-artifact read (owner c-f2d0fecb1168:「應該是指名任務？」),
   * because the cockpit's deliverables panel opens onto the entire set and a
   * per-artifact door would cost one call per row.
   *
   * An unknown task id is a 404 (ApiError); a task with nothing pinned is [].
   */
  listTaskArtifacts(taskId: string): Promise<TaskArtifactView[]>;
  /** The task counts behind the nav badge (`GET /api/tasks/count`) — a cheap
   * dedicated endpoint so the badge can refetch on every "task" SSE delta
   * without pulling the list. `open` = non-terminal (the badge). `total` = every
   * task, terminal included (T-a3e4): since the list fetch now asks for a STATUS
   * SET, an empty list cannot by itself justify 目前沒有任務, and this is the
   * cheap way to know — never a widened list fetch. */
  getTaskCount(): Promise<TaskCountView>;
  /** The same count route asked with the 任務 page's filter: the 負責人
   * option counts, the lanes and their counts, and when the list next changes
   * on its own. */
  getTaskPageCount(query: TaskPageQuery): Promise<TaskPageCountView>;
  /**
   * Terminate a task (`POST /api/tasks/{id}/terminate`) — the ONLY owner-side
   * status change (spec §3.7). Non-terminal only (done/terminated → 409,
   * thrown as ApiError). The double-confirm lives in the UI; the server
   * releases any bound outsource worker. Returns the terminated task; the
   * caller refetches (the SSE delta also fans).
   */
  terminateTask(id: string): Promise<void>;
  /**
   * Close a task as done (`POST /api/tasks/{id}/mark-done` / MCP
   * `mark_task_done`) — the action `ready_for_done` waits for. NO BODY.
   *
   * PRECONDITION: the task must be in `ready_for_done`; anything else is a 409
   * that NAMES the status the task is actually in (ApiError, thrown). The
   * cockpit only offers the button from that status, so the 409 is the race
   * (an SSE delta moved the task under the open menu), not the normal path —
   * and the card surfaces the named status rather than a bare "failed".
   *
   * 🔴 AUTHZ IS THE EXECUTOR'S, NOT THE OWNER'S. The server admits the task's
   * OWN executor here and 403s everyone else, the owner included. This method
   * exists on the cockpit's port anyway because the port is the wire's shape,
   * not the caller's permissions — see `forceTaskDone` for the owner's door.
   */
  markTaskDone(id: string): Promise<void>;
  /**
   * Force a task closed (`POST /api/tasks/{id}/force-done` / MCP
   * `force_task_done`) — the exit for a task nobody is going to close: an
   * executor that is gone, or a plan whose remaining steps will never be
   * reported.
   *
   * WHO: the owner and the admin assistant only; every other principal is a
   * 403, the task's own executor included (an executor that could force its own
   * task would simply have `markTaskDone` with no precondition).
   *
   * `reason` is OPTIONAL (owner ruling rc-a92a6252c3bd): pass "" and the task
   * still closes, with `forcedDoneReason` reading back "". Whatever IS passed
   * is trimmed and stored, and `forcedDoneBy` is stamped either way. Any
   * non-terminal status is accepted; an already-terminal task is a 409 (throws).
   */
  forceTaskDone(id: string, reason: string): Promise<void>;
  /**
   * Mark a task duplicated (`POST /api/tasks/{id}/duplicate`), pointing at the
   * ORIGINAL it duplicates — so whoever spots the duplicate closes it instead of
   * the owner terminating each shell by hand (T-02c9). `duplicated` is a third
   * terminal status. `duplicateOf` must name an existing task that is not this
   * one, is not itself duplicated, and is not already an original of another
   * duplicate (all 409, thrown as ApiError); an already-closed task is a 409.
   * Returns the duplicated task; the SSE delta also fans.
   */
  markTaskDuplicate(id: string, duplicateOf: string): Promise<void>;
  /**
   * Owner priority change (`POST /api/tasks/{id}/priority`): `high` | `mid` |
   * `low` | `frozen` — freeze/unfreeze ride the same knob (spec §3.3). Closed
   * tasks are a 409 (throws). The write answers with a bounded receipt
   * (T-a98d), so nothing is returned here — refetch, or take the SSE delta.
   */
  setTaskPriority(id: string, priority: string): Promise<void>;
  /** Set, change or clear (`null`) a task's due date (`POST
   * /api/tasks/{id}/due`). `leadMinutes` omitted keeps the task's lead, `null`
   * returns it to the workspace setting; clearing the date clears the lead.
   * Closed tasks are a 409 (throws). */
  setTaskDue(id: string, dueTs: number | null, leadMinutes?: number | null): Promise<void>;
  /**
   * Correct one task's description (`POST /api/tasks/{id}/description`, T-e271)
   * — the ticket's own text: what the task IS (scope, origin, acceptance), as
   * opposed to a step note's "where this step is right now".
   *
   * 🔴 A CLOSED task is NOT a 409 here, unlike every other task write on this
   * interface (priority, artifacts, reassign, steps all refuse a terminal
   * task). That is the server's deliberate asymmetry, not an oversight on this
   * seam: a ticket worded wrongly is usually found to be wrong AFTER it closed,
   * and freezing the text would keep a known falsehood in the permanent record,
   * while the artifact set stays frozen because it records what the task
   * PRODUCED. Do not "align" this by refusing terminal tasks in the UI — the
   * server accepts them and the cockpit would be lying about what it can do.
   *
   * The write is wholesale within that one field: `description` replaces
   * whatever was there and `""` clears it. The stored value is TRIMMED of
   * surrounding whitespace, and the server compares AFTER trimming, so
   * re-sending a description with a stray trailing space is correctly seen as
   * no change. 🔴 That trim arrived in T-646a (owner card rc-0fb94a25a8a8,
   * option ①) — before it this field was stored raw while its title twin
   * trimmed, and closing that gap is what the ticket was for. Its CONSEQUENCE:
   * a description of only whitespace trims to `""` and therefore CLEARS.
   *
   * 🔴 The agent-facing MCP tool for this is no longer `update_task_description`
   * — since T-646a it is `update_task`, which writes title and description
   * together through one seam. This ROUTE is unchanged and stays here for the
   * cockpit; only the tool surface moved.
   *
   * Every change that actually alters the text retains the previous one as a
   * `task_description` revision keyed on the task id, readable through
   * listDocumentHistory. Returns the task after the change; the SSE `task`
   * delta also fans.
   */
  updateTaskDescription(id: string, description: string): Promise<void>;
  /**
   * Correct one task's title (`POST /api/tasks/{id}/title`, T-2ebe) — the ONLY
   * cell of a task the task list renders, and so the half of a card most likely
   * to be read alone. Before this route existed a card whose scope was later
   * narrowed kept advertising its first wording forever while the description
   * corrected itself, and the two ended up contradicting each other.
   *
   * The description twin's exact shape — same executor-or-admin gate (403
   * otherwise; the creator gets no standing), same 404 on an unknown task, and
   * the same deliberate acceptance of a CLOSED task (see that method's note at
   * length; do not "align" it by refusing terminal tasks in the UI).
   *
   * 🔴 ONE DIFFERENCE, and it is a difference in kind rather than an oversight:
   * an explicit BLANK title (empty or whitespace-only) is a 400 `title must not
   * be blank`, NOT a clear. `create_task` refuses a blank title on the same
   * terms, and an edit door looser than the create door would let a caller
   * reach a task-list row with nothing in it. (Trimming used to be a second
   * difference; since T-646a both fields are trimmed, so the blank rule is the
   * only one left.)
   *
   * 🔴 The agent-facing MCP tool for this is no longer `update_task_title` —
   * since T-646a it is `update_task`. This ROUTE is unchanged and stays here for
   * the cockpit; only the tool surface moved.
   *
   * There is NO length cap, on this door or on create. Every change that
   * actually alters the text retains the previous one as a `task_title`
   * revision keyed on the task id — a series separate from `task_description`
   * over that same key. Returns the task after the change; the SSE `task` delta
   * also fans.
   */
  updateTaskTitle(id: string, title: string): Promise<void>;
  /**
   * Reassign a task (`POST /api/tasks/{id}/reassign`) — owner + 特助 only
   * (the server gates it; a member/worker caller is a 403). The server expires
   * the task's waiting cards, rewinds non-terminal steps to pending, puts the
   * task under the `reassigning` lock (an outsource target is minted later by
   * the scheduler) and notifies both sides. The predecessor keeps its write
   * rights until the successor calls claim_task. A closed task is a 409, and an
   * inactive/warden/already-executor member target a 400/409 (all throw
   * ApiError). The caller refetches (the SSE delta also fans).
   */
  reassignTask(id: string, input: TaskReassignInput): Promise<void>;
  /**
   * Un-pin one artifact from a task's set (`DELETE /api/tasks/{id}/artifact/
   * {artifactId}`) — the owner/admin cockpit action (T-3dc5; the executing
   * agent PINS via MCP but does not remove). The write answers with a bounded
   * receipt (T-a98d), so nothing is returned here — refetch, or take the SSE
   * delta. Unknown task/artifact → 404, wrong-task → 400 (both throw
   * ApiError). The live blob is left intact, but every retained version of the
   * artifact is deleted with it, along with the blobs only those versions used.
   */
  removeTaskArtifact(taskId: string, artifactId: string): Promise<void>;

  /**
   * List the retained PREVIOUS versions of one pinned deliverable, newest
   * first (`GET /api/tasks/{taskId}/artifact/{artifactId}/history`, T-60) —
   * cockpit-only, and deliberately not an MCP tool.
   *
   * READ-ONLY BY DESIGN: there is no restore face anywhere on this seam. An
   * older version comes back by replacing FORWARD with it, which is the
   * executing agent's write, not the cockpit's.
   *
   * An artifact that has never been replaced answers with an empty list — the
   * honest "nothing has been replaced here". Unknown task/artifact → 404,
   * wrong-task → 400 (both throw through the shared envelope).
   */
  listTaskArtifactVersions(
    taskId: string,
    artifactId: string,
  ): Promise<TaskArtifactVersionView[]>;
  /**
   * The task-card message box (`POST /api/tasks/{id}/message`): the server
   * posts ONE ordinary chat message owner → the task's executor with the task
   * context auto-attached in meta. An unassigned executor is a 409 (the UI
   * disables the box); an empty message is a 400. Both throw ApiError.
   */
  postTaskMessage(id: string, msg: TaskMessageInput): Promise<void>;
  /** Read ONE member that is off the roster (`GET /api/members/{member_id}`) —
   * the SAME projection `Member.outsource` carries. The route reads any member id: released workers and dismissed staff remain
   * readable for durable identity attribution; an unknown id or a removed warden
   * → 404 (throws ApiError). (T-f190) */
  getOutsourceWorker(id: string): Promise<OutsourceWorkerView>;
  /** Read a worker's boot-context PREVIEW (`GET
   * /api/outsource-workers/{id}/boot-context`, owner/admin-agent) — the worker twin
   * of getMemberBootContext: the server re-assembles the boot text
   * (shared seeds + this worker's 傳承 + its runtime's boot sequence; no
   * identity, task or manual) from the CURRENT rows, no token. HONEST: today's re-assembly, not a verbatim spawn-time record.
   * Unknown worker / gone task → 404 (throws ApiError). (T-ba6b) */
  getWorkerBootContext(id: string): Promise<string>;
  /** List task types (`GET /api/task-manuals`) in the light {typeKey, purpose}
   * shape — the tasks page's type-filter options (各手冊類型). Read-only here;
   * the manual editor reads the FULL manuals below. */
  listTaskTypes(): Promise<TaskTypeView[]>;
  // ── Task manuals (設定 › 任務手冊, SPEC §5) ────────────────────────────────
  /** List the manuals as a DIRECTORY (`GET /api/task-manuals`) — the 任務手冊
   * list page (type cards: 類型名 + 用途摘要). Built-in manuals are always
   * listed. T-1170: `sop_md` is NOT in this answer, only its size; the body
   * comes from `getTaskManual`. */
  listTaskManuals(): Promise<TaskManualSummaryView[]>;
  /** Read ONE manual in full (`GET /api/task-manuals/{type_key}`) — the detail
   * page's 任務定義 tab + 負責成員 card. Unknown → 404 (throws). */
  getTaskManual(typeKey: string): Promise<TaskManualView>;
  /** Create one task type as a BLANK manual (`POST /api/task-manuals`
   * {type_key}). Duplicate type_key → 409, blank → 422 (both throw ApiError).
   * Returns the created (empty) manual; the caller refetches the list (the
   * task_manual SSE delta also fans). */
  /** Create a task type from its DISPLAY NAME (T-fa76): the server mints the
   * `tm-` type_key (returned on the view) — the id is the system's, the text
   * is the human's. Blank name → 400/422 (throws ApiError). */
  createTaskManual(displayName: string): Promise<{ typeKey: string }>;
  /** Partial manual edit (`POST /api/task-manuals/{type_key}`) — only supplied
   * fields change; `assignee: null` unsets (wire `{}`). Returns the manual
   * after the edit. Unknown → 404 (throws). */
  updateTaskManual(
    typeKey: string,
    patch: TaskManualPatch,
  ): Promise<void>;
  /** Delete a task type (`DELETE /api/task-manuals/{type_key}`). OPEN
   * (non-terminal) tasks of the type → 409 (throws — the UI surfaces the
   * human-readable 先讓任務結束 message); unknown → 404. */
  deleteTaskManual(typeKey: string): Promise<void>;
  /** Put a built-in manual back to its shipped version — content AND
   * assignee (`POST /api/task-manuals/{type_key}/reset`). A custom manual →
   * 409 (nothing to go back to); unknown → 404. */
  resetTaskManual(typeKey: string): Promise<void>;
  // ── 傳承 (the 傳承 nav tab, T-33) ─────────────────────────────────────────
  /** One page of 傳承 entries (`GET /api/lore`).
   *
   * 🔴 THE FILTER TRAVELS WITH THE PAGE. Every narrowing the page offers is a
   * query parameter, never a client-side `.filter()` on a downloaded list: a
   * page that filters after paging cannot tell 「這一頁剛好沒有」 from
   * 「根本沒有」.
   *
   * The order is FIXED (置頂 → 生效中 → 已失效, newest effective first inside
   * each group) and is not a parameter. */
  listLoreEntries(opts?: LoreListOptions): Promise<LoreEntryPageView>;
  /** Write ONE 傳承 entry (`POST /api/lore`). Writing is an AGENT act — this
   * exists on the seam for completeness and for tests, not because the cockpit
   * offers a compose form (spec §5: 寫入只走 MCP).
   *
   * 🔴 RESOLVES TO NOTHING, like `postChat`. The route answers a bounded
   * receipt (`LoreEntryWriteReceiptDTO`, T-33) rather than the entry, and the
   * cockpit reconciles by REFETCHING the list — so surfacing the receipt here
   * would publish a half-entry that looks like a `LoreEntryView` and is not
   * one. Read the entry back with `listLoreEntries`. */
  writeLoreEntry(entry: LoreEntryWrite): Promise<void>;
  /** Move one entry to active / pinned / retired
   * (`POST /api/lore/{entry_id}/state`). `retireReason` is stored only with
   * `retired` and is CLEARED by the other two — a live entry must not keep
   * showing the explanation for a retirement that was undone.
   *
   * Resolves to nothing, for the reason above: the route answers
   * `LoreEntryStateReceiptDTO` and `LorePage` re-reads the changed row by id. */
  setLoreEntryState(
    entryId: string,
    state: LoreEntryState,
    retireReason?: string,
  ): Promise<void>;
  /** 提到最新 (`POST /api/lore/{entry_id}/bump`): set `effectiveTs` to now so the
   * entry sorts to the front of its group. `createdTs` is NOT touched, which is
   * what makes this reversible. Resolves to nothing, for the same reason. */
  bumpLoreEntry(entryId: string): Promise<void>;
  /** Move one entry to another scope (`POST /api/lore/{entry_id}/scope`,
   * admin only). The server derives the scope key. Resolves to nothing —
   * `LorePage` re-reads the changed row by id. */
  setLoreEntryScope(entryId: string, scopeKind: LoreScopeKind): Promise<void>;
  /** Change an entry's title, body or type in place (`PATCH /api/lore/{entry_id}`).
   * Resolves to nothing; the page re-reads the row. */
  editLoreEntry(entryId: string, patch: LoreEntryEdit): Promise<void>;
  /** Every boot-document target's budget in one read (`GET /api/lore/budgets`). */
  listLoreBudgets(): Promise<LoreBudgetTargetView[]>;
  /** POST /api/lore/cleanup/ask-assistant — have the system ask the assistant
   * to tidy up the lore (owner only). Rejects with the 409 ApiError when there
   * is no pinned or active entry, or the roster has no assistant. */
  askLoreCleanupAssistant(): Promise<LoreCleanupAskOutcome>;
  // ── Product guide (設定 › 使用說明) ──────────────────────────────────
  /** List the product-guide docs (`GET /api/docs`) — the 使用說明 landing
   * (slug + title cards). The same embed Mira reads via get_doc. */
  listDocs(): Promise<DocSummaryView[]>;
  /** Read ONE product-guide doc in full (`GET /api/docs/{slug}`) — the markdown
   * the 使用說明 doc page renders. Unknown slug → 404 (throws). */
  getDoc(slug: string): Promise<DocView>;

  /** Monitoring telemetry (three sections). Honest null/empty where no source. */
  getMonitoring(): Promise<MonitoringView>;
  /** Rename an account's display label. Blank/whitespace → server 422 (throws).
   * Returns void — the caller refetches monitoring for the new label. */
  patchAccount(id: string, patch: AliasPatch): Promise<void>;
  /** Rename a machine's display label. Blank/whitespace → server 422 (throws).
   * Returns void — the caller refetches monitoring for the new label. */
  patchMachine(id: string, patch: AliasPatch): Promise<void>;

  /**
   * Onboard a machine (`POST /api/machines`) → mint a warden member + a boot
   * command. The machine is created by `displayName` ONLY (there is no `host`
   * anymore — the server owns the opaque machine id); `opts` carries the optional
   * token TTL. Returns the view result whose `machineId` is the new stable id and
   * whose `bootCommand` (embedding a short-lived, single-use claim code — never
   * the token itself) the owner copies to the machine to bring the warden online. Owner/mira governance token required (401
   * if missing). SECURITY: the caller renders `bootCommand` into a copy control
   * ONLY and never logs it. After onboarding, refetch machines — the machine
   * surfaces (online) once its warden reports in.
   */
  onboardMachine(
    displayName: string,
    opts?: OnboardOptions,
  ): Promise<OnboardResultView>;
  /**
   * DELETE a machine (`DELETE /api/machines/{member_id}`, T-IUD) — the PURE
   * roster soft-delete verb (delete ≠ uninstall ≠ stop). `memberId` is the
   * warden member id (the machineId). It flips the record to status="removed" and
   * dispatches NO warden command — it removes the machine from the roster, it does
   * NOT tear the warden off the box (that is `uninstallMachine`). Returns
   * `{memberId, host, removed}` (no command string). The caller refetches
   * afterwards (the row drops).
   */
  deleteMachine(memberId: string): Promise<DeleteResultView>;

  /**
   * UNINSTALL a machine (`POST /api/machines/{member_id}/uninstall`, T-IUD) — the
   * MACHINE-lifecycle verb: write the owner intent desired_state="uninstall" so the
   * server reconcile arm drives the single `uninstall` RPC to the warden (which
   * runs `ocwarden uninstall` on its box). The record is KEPT (re-installable) —
   * the row does NOT drop (contrast deleteMachine). Returns `{memberId, host,
   * dispatched}`: `dispatched` is TRUE when the warden was online (the RPC will be
   * driven → the machine goes offline once it reports the receipt), FALSE when it
   * was already offline (treated as already uninstalled — nothing commanded).
   * ONLINE-ONLY semantics live in the UI (an offline machine has nothing to
   * uninstall). The caller refetches afterwards to pick up the new online state.
   */
  uninstallMachine(memberId: string): Promise<UninstallResultView>;

  /**
   * Runtime login on a machine (`POST /api/machines/{machine_id}/runtime-login`
   * and its `/{login_id}`, `/code`, `/cancel`). The server holds the login in
   * memory only and signals every change on SSE topic `runtime_login`; the
   * caller refetches with `getRuntimeLogin`. Start answers the login already in
   * flight for that machine and runtime instead of a new one; an offline warden
   * is a 409. The code is a credential: never log it.
   */
  startRuntimeLogin(machineId: string, runtime: RuntimeLoginRuntime): Promise<RuntimeLoginView>;
  getRuntimeLogin(machineId: string, loginId: string): Promise<RuntimeLoginView>;
  submitRuntimeLoginCode(
    machineId: string,
    loginId: string,
    code: string,
  ): Promise<RuntimeLoginView>;
  cancelRuntimeLogin(machineId: string, loginId: string): Promise<RuntimeLoginView>;

  /**
   * Claude Code or Codex upgrade on a machine (`POST /api/machines/{machine_id}/runtime-upgrade`
   * and its `/{upgrade_id}`). Memory-only on the server, signalled on SSE topic
   * `runtime_upgrade`; the caller refetches with `getRuntimeUpgrade`. Start
   * answers the upgrade already in flight for that machine and runtime instead of a new one;
   * an offline warden is a 409. There is no cancel.
   */
  startRuntimeUpgrade(machineId: string, runtime: RuntimeUpgradeRuntime): Promise<RuntimeUpgradeView>;
  getRuntimeUpgrade(machineId: string, upgradeId: string): Promise<RuntimeUpgradeView>;

  /**
   * Re-fetch a machine's copy-paste install command anytime (`GET
   * /api/machines/{machineId}/boot-command`) → re-mints a fresh governance token
   * + a one-time claim code and returns the ready-to-run `boot_command` string
   * (the same operator string onboard produced, embedding the short-lived CODE —
   * never the token). Owner-gated (401 if missing).
   * SECURITY: the returned string is a secret — the caller renders it into a copy
   * control ONLY and never logs it. Unlike onboard, this creates no machine — it
   * just re-issues the command for an EXISTING machine the owner already has.
   */
  getMachineBootCommand(machineId: string): Promise<BootCommandView>;
  /**
   * The encrypted-channel install command for an existing machine (`POST
   * /api/machines/install-command` with `machine_id`): pins this station's key
   * and carries a single-use join code. Owner only; the only install command
   * offered while enforce mode is on. Same SECURITY rule as above: render into a
   * copy control only.
   */
  getMachineInstallCommand(machineId: string): Promise<BootCommandView>;
  /**
   * Install THIS machine's warden on the SERVER host in one click (`POST
   * /api/machines/{machineId}/bootstrap-here`, owner/admin-agent). A HOST-mutating action
   * — the caller CONFIRMS first (like teardown). Returns the view result:
   * `ok` + `exitCode` + `log`. On `ok === false` the `log` carries the reason
   * (e.g. the one-warden guard message); the caller MUST surface it (never
   * swallow). The promise resolves for both ok/!ok (a failed install is a real
   * result, not a thrown error) — only a transport/gate failure rejects.
   */
  bootstrapOnServer(machineId: string): Promise<BootstrapResultView>;
  /**
   * Tear THIS machine's warden down on the SERVER host in one click (`POST
   * /api/machines/{machineId}/teardown-here`, owner/admin-agent). The symmetric inverse of
   * `bootstrapOnServer`. A HOST-mutating action — the caller CONFIRMS first. Returns
   * the view result: `ok` + `exitCode` + `log` + `removed`. CONFIRM-THEN-REMOVE: the
   * warden member is soft-deleted server-side ONLY when the daemon is confirmed torn
   * down (`removed === ok`); on `ok === false` the `log` carries the reason and the
   * machine row STAYS (the caller must NOT drop the row unless `removed === true`).
   * The promise resolves for both ok/!ok (a failed teardown is a real result, not a
   * thrown error) — only a transport/gate failure rejects.
   */
  teardownOnServer(machineId: string): Promise<TeardownHereResultView>;

  // ── Settings: build identity + role journal (§3.9 / §3.4 #20–25) ──────────
  /** Build identity for the software-update card. Honest: a self-build's
   * version stays "0.0.0"; update_available mirrors the server's cached
   * GitHub Releases check — no phantom newer version. */
  getVersion(): Promise<VersionView>;
  /**
   * Explicit 檢查更新 (`GET /api/release/check`): the server asks GitHub
   * Releases synchronously and answers the fresh verdict — up_to_date /
   * update_available (with the tag + release link) / unknown (GitHub
   * unreachable — graceful degradation, never a thrown transport error from
   * the server side).
   */
  checkRelease(): Promise<ReleaseCheckView>;
  /**
   * Backup health (`GET /api/backup-health`, T-da06): is the SCHEDULED database
   * backup still producing retreat points? Its own small endpoint on purpose —
   * the topbar indicator is mounted app-wide, so hanging it on the large
   * monitoring fold would move a big payload for a three-value answer. Honest by
   * construction: a watchdog that has not evaluated yet answers `unknown`, never
   * `healthy`.
   */
  getBackupHealth(): Promise<BackupHealthView>;
  /** GET /api/channel/status — encrypted channel state for 頭像選單 › 通道加密. */
  getChannelStatus(): Promise<ChannelStatusView>;
  /** POST /api/channel/enforce — turn enforce mode ON (owner only; must come
   * through the channel). A wrong password rejects with 401. Every older
   * credential dies, this session's too: the implementation stores the fresh
   * owner token it answers. There is no off. */
  enableChannelEnforce(currentPassword: string): Promise<void>;
  /** POST /api/channel/migration/ask-assistant — ask the assistant to help
   * move what is left onto the channel (owner only). Rejects with the 409
   * ApiError when the roster has no assistant. */
  askChannelMigrationAssistant(): Promise<ChannelMigrationAskOutcome>;
  /** POST /api/machines/{id}/disk-cleanup/ask-assistant — have the system ask
   * the assistant to clean this machine up (owner only). Rejects with the 409
   * ApiError when the machine is offline, its usage is not measured, or the
   * roster has no assistant. */
  askDiskCleanupAssistant(machineId: string): Promise<DiskCleanupAskOutcome>;
  /** POST /api/channel/browser-key — register this browser's channel key
   * (owner login) and learn the server identity key to pin. */
  registerBrowserChannelKey(publicKey: string, label: string): Promise<BrowserChannelKeyView>;
  /** GET /api/auth/signing-keys — the ring, oldest first (T-62, owner-gated). */
  getSigningKeys(): Promise<SigningKeyView[]>;
  /** POST /api/auth/signing-keys/rotate — add a key and hand signing to it.
   * Nothing is revoked; every existing key keeps verifying. Answers the ring
   * AFTER the rotation, so no caller re-fetches to learn where it stands. */
  rotateSigningKey(): Promise<SigningKeyView[]>;
  /** POST /api/auth/signing-keys/{keyId}/remove — REVOKE everything that key
   * signed. No undo, no grace period. Answers the ring after the removal. */
  removeSigningKey(keyId: string): Promise<SigningKeyView[]>;
  /** GET /api/secrets — every secret, oldest first, never a value. */
  listSecrets(): Promise<SecretView[]>;
  /** POST /api/secrets — the value is write-only and never comes back. */
  createSecret(input: SecretCreateInput): Promise<SecretView>;
  /** PATCH /api/secrets/{id} — only the supplied fields change. */
  updateSecret(id: string, patch: SecretUpdateInput): Promise<SecretView>;
  /** DELETE /api/secrets/{id} — permanent. */
  deleteSecret(id: string): Promise<SecretView>;
  /** POST /api/chat/attachments — store one file's raw bytes; answers the
   * new attachment id. The filename's extension decides the stored type.
   * `onProgress` hears the bytes sent so far. */
  uploadAttachment(
    file: Blob,
    filename: string,
    onProgress?: (sentBytes: number) => void,
  ): Promise<string>;
  /** GET /api/shared-docs — sorted by name. */
  listSharedDocs(): Promise<SharedDocView[]>;
  /** GET /api/shared-docs/{id} — with the content inline when it is text. */
  getSharedDoc(id: string): Promise<SharedDocDetailView>;
  /** POST /api/shared-docs — answers the new `sd-` id. */
  createSharedDoc(input: SharedDocCreateInput): Promise<string>;
  /** POST /api/shared-docs/{id}/replace — a new current version, same id.
   * Neither attachmentId nor url keeps the content and changes only the
   * name / description given. */
  replaceSharedDoc(id: string, input: SharedDocReplaceInput): Promise<void>;
  /** GET /api/shared-docs/{id}/versions — retained previous versions, newest first. */
  listSharedDocVersions(id: string): Promise<SharedDocVersionView[]>;
  /** POST /api/shared-docs/{id}/versions/{versionId}/restore — the current
   * version takes the restored one's place in the list. */
  restoreSharedDocVersion(id: string, versionId: number): Promise<void>;
  /** DELETE /api/shared-docs/{id} — owner only, irreversible. */
  deleteSharedDoc(id: string): Promise<void>;
  /** GET /api/auth/passkeys — the owner's passkeys, no key material. */
  listPasskeys(): Promise<PasskeyView[]>;
  /** POST /api/auth/passkeys/register/begin. Re-checks the current password:
   * 401 on a wrong one stays an inline error, never a logout. 400 on an IP
   * host, 409 at the passkey limit. */
  beginPasskeyRegistration(currentPassword: string): Promise<PasskeyCeremonyView>;
  /** POST /api/auth/passkeys/register/finish with the browser's credential JSON. */
  finishPasskeyRegistration(
    ceremonyId: string,
    credential: Record<string, unknown>,
    name: string,
  ): Promise<PasskeyView>;
  /** DELETE /api/auth/passkeys/{id} — the next sign-in with it fails. */
  deletePasskey(id: string): Promise<PasskeyView>;
  /** The folded global-context doc (owner overlay ⊕ file seed). */
  getGlobalContext(): Promise<GlobalContextView>;
  /** Whole-doc replace of the global context. The write answers with a
   * bounded receipt (T-91), not the folded doc; read it back with
   * `getGlobalContext` (`isDefault` flips false there). */
  saveGlobalContext(text: string): Promise<void>;
  /** Reset the global context to seed (idempotent tombstone → `isDefault` true). */
  resetGlobalContext(): Promise<void>;
  /**
   * The folded boot-context / lifecycle document (T-791e, widened by T-3201),
   * addressed by (kind, key). Every kind serves exactly one key, "global",
   * except `boot_sequence`, which serves "claude" and "codex".
   *
   * 🔴 The two boot_sequence keys are DIFFERENT DOCUMENTS: only the codex one
   * hands control back to the sidecar, so their steps are numbered one apart
   * all the way down. `key` is required rather than defaulted for exactly
   * that reason: there is no "the boot sequence", so there is nothing sensible
   * for a default to pick, and an omitted key would silently address one
   * runtime while the caller meant the other.
   *
   * `readOnly` on the answer says the server SHOWS this document but refuses
   * every write to it (405). It is a property of the document, read here — the
   * cockpit keeps no list of which ones those are.
   */
  getBootDoc(kind: BootDocKind, key: string): Promise<BootDocView>;
  /** Replace the EDITABLE HALF of ONE boot-context block. The write answers
   * with a bounded receipt (T-91), not the folded doc; read it back with
   * `getBootDoc` (`isDefault` flips false there).
   *
   * 🔴 IT TAKES `body`, NOT THE DOCUMENT (T-3201). The read-only head is not
   * something this call can get wrong — there is no field for it, and the
   * server joins the shipped one back on. Send back the `body` the read gave
   * you, changed; never `text`.
   *
   * Rejects with a 400 ApiError when the STORED result is over that kind's
   * `cap_chars` and not getting shorter — the cockpit blocks first, this is the
   * server's own floor — and with a 405 for a read-only document. Requires
   * admin or above. */
  saveBootDoc(
    kind: BootDocKind,
    key: string,
    body: string
  ): Promise<void>;
  /**
   * Restore ONE boot-context block to its FACTORY version. The write answers
   * with a bounded receipt (T-91), not the folded doc; read it back with
   * `getBootDoc` (`isDefault` true there).
   *
   * 🔴 This is the recovery path for the failure this whole surface risks: a
   * broken boot sequence means agents never attach to SSE, so they never come
   * online, so there is nobody online to fix it from. It must stay reachable
   * from the cockpit without a successful read and without any agent being up.
   */
  resetBootDoc(kind: BootDocKind, key: string): Promise<void>;
  /** List the role roster as a DIRECTORY (seed defaults + owner edits).
   * T-1170: `definition_md` is NOT in this answer, only its size and the cap;
   * the persona body comes from `getRole`. */
  listRoles(): Promise<RoleSummaryView[]>;
  /** The folded role definition for `key`. */
  getRole(key: string): Promise<RoleDefView>;
  /** Partial edit of a role definition. The write answers with a bounded
   * receipt (T-91), not the folded doc; read it back with `getRole`. */
  saveRole(key: string, patch: RolePatch): Promise<void>;
  /** Reset a role definition to seed (idempotent tombstone → `isDefault` true).
   * A custom role → 409 (not applicable); unknown → 404. */
  resetRole(key: string): Promise<void>;
  /**
   * Create ONE custom role + its ONE founding member (`POST /api/roles`, M2-2).
   * The server mints both ids; the role doc starts from the 「你是誰 / 你做什麼」
   * fill-me template; the member starts OFFLINE (never spawns) with the given
   * model/effort launch knobs. 422 (throws) on a blank name/memberName or an
   * effort outside low/medium/high/xhigh/max.
   */
  createRole(input: RoleCreateInput): Promise<RoleCreateResult>;
  /**
   * Delete a CUSTOM role (`DELETE /api/roles/{key}`). Its definition and Insight
   * are gone for good; each of its members is dismissed exactly as
   * `dismissMember` does, so their conversations stay readable as history.
   * Server-side 防線 (not UI-only): a seed role → 403; ANY member of the role
   * online → 409 (the caller surfaces 「有成員在線上，無法刪除」); unknown → 404.
   * All three reject (throw). The caller refetches roles + members.
   */
  deleteRole(key: string): Promise<void>;

  /**
   * A staff member's boot-context PREVIEW (`GET
   * /api/members/{member_id}/boot-context`, owner/admin-agent): the text the
   * start path would hand that member right now — its own 傳承 and the boot
   * steps for its own runtime — with no token. Today's assembly, not a record
   * of what it actually booted with. Unknown, removed, outsource or machine id,
   * or a role whose definition is gone → 404 (throws ApiError).
   */
  getMemberBootContext(memberId: string): Promise<string>;
  /**
   * The folded PER-ROLE insight doc for a `roleKey` (T-3809) — the role
   * journal's second block, beside Duty. No file seed, so an untouched doc
   * reads as genuinely empty.
   *
   * READ IS UNRESTRICTED and that is deliberate: any authenticated identity may
   * read ANY role's insight. Insight is SEPARATE, not private — this release
   * narrowed WRITE only. Do not build a surface that implies otherwise.
   */
  getInsight(roleKey: string): Promise<InsightView>;
  /**
   * Whole-doc replace of the PER-ROLE insight doc. The write answers with a
   * bounded receipt (T-91), not the folded doc; read it back with `getInsight`
   * (`isDefault` flips false there). WRITE authz is per-role and keyed on the
   * PRINCIPAL CLASS: a caller at or above admin_agent — the owner (this UI's
   * scope) and the admin agent — may write ANY role; every other agent may
   * write only its own role, and the 403 names `insight`.
   */
  saveInsight(roleKey: string, text: string): Promise<void>;
  /**
   * Reset the PER-ROLE insight doc back to its factory seed (T-6501) —
   * idempotent tombstone → the folded read is `seeds/insight_<role_key>.md`
   * again and `isDefault` flips true. The counterpart of `resetRole` on Duty.
   *
   * A role with NO seed file is refused as not applicable (409, throws), and
   * a role that does not exist 404s: there must be a factory version to
   * reset TO. The cockpit only offers this where a seed exists, so the guard is
   * about keeping every implementation of this port honest, not about a path
   * the UI walks.
   */
  resetInsight(roleKey: string): Promise<void>;
  /**
   * The retained revisions of ONE editable long-form document as a DIRECTORY,
   * newest first (`GET /api/document-history/{kind}/{key}`). At most 3 are
   * kept — the server prunes, the cockpit never has to.
   *
   * 🔴 T-1170: no `content`. Identity, actor, timestamp, the tombstone flag,
   * and each field's size — enough to draw the picker and to mark a revision
   * the server would refuse, and nothing more. Reading a revision means naming
   * it: `getDocumentRevision`.
   */
  listDocumentHistory(
    kind: DocumentKind,
    key: string,
  ): Promise<DocumentHistoryEntryView[]>;
  /**
   * The BODY of ONE named retained revision (T-1170). This is the only read
   * that carries a revision's text, and it is deliberately per-revision: the
   * reader opens exactly one at a time, so downloading three documents to show
   * one was paying for two nobody asked for.
   *
   * It answers `content` and nothing else about the revision — actor, time,
   * tombstone flag and sizes come from the directory row the reader opened.
   *
   * A pruned / unknown id rejects (404) — the caller says so rather than
   * rendering the revision as empty, which is a different and false claim.
   */
  getDocumentRevision(
    kind: DocumentKind,
    key: string,
    id: number,
  ): Promise<DocumentRevisionView>;
  /**
   * The document's SHIPPED DEFAULT — the version list's 預設內容 row
   * (`GET /api/document-history/{kind}/{key}/seed`, T-40f0).
   *
   * READ-ONLY: this is what makes 預設內容 comparable BEFORE its restore, which
   * is the one restore in the list that throws away everything the owner ever
   * wrote. Rejects with a 404 `ApiError` for a document that has no default
   * (a custom role, a custom task manual) — the same documents whose reset
   * the server refuses as not applicable, and whose 預設內容 row is not drawn.
   */
  getDocumentSeed(kind: DocumentKind, key: string): Promise<DocumentSeedView>;
  /**
   * BOTH SIDES of one comparison, in ONE answer (`GET /api/diff`, T-59).
   *
   * The compare screen is addressed by a URL now, not by an attachment, and
   * this is the read behind it: hand it the two addresses the URL spelled and
   * it answers each side's text, the heading for its column, and whether the
   * address resolved to nothing at all.
   *
   * ONE call, not two, and no per-side resolution on this side of the wire:
   * a reader that resolved "current" itself would be a second authority on
   * what a side IS, and the two would drift.
   *
   * `params.sig` is the server-minted signature the EXTERNAL flavour of the URL
   * carries; with it the call is answered with no session at all, which is why
   * its 401 must not be read as an expired login (see api/diff.ts).
   */
  getDiff(params: DiffParams): Promise<DiffPairView>;
  /**
   * Mint the EXTERNAL link to one comparison (`GET /api/diff/share-link`,
   * T-59) — the same `/diff` page url plus the server's `?sig=`, which opens it
   * for a reader who has no account at all.
   *
   * Server-RELATIVE, exactly like `getChatAttachmentShareLink`: only the
   * browser knows the public origin, so the caller absolutizes
   * (`lib/shareLink.ts`).
   *
   * `params.sig` is IGNORED — a signature is what this call produces, never an
   * input to it. Requires a session: it is gated like every other route here,
   * which is why the control that calls it is only ever drawn where one is
   * certain (see components/ShareLinkButton.tsx).
   */
  getDiffShareLink(params: DiffParams): Promise<string>;
  /**
   * Restore ONE retained revision over the LIVE document (destructive — the
   * current text becomes just another retained revision). Returns the restored
   * revision DTO; the caller re-reads the document itself, which is the only
   * honest source for what is now on screen.
   */
  restoreDocumentHistory(
    kind: DocumentKind,
    key: string,
    id: number,
  ): Promise<DocumentHistoryView>;
  /**
   * PUBLIC pre-auth probe (`GET /api/auth/status`). `passwordSet` branches
   * first-run setup vs login; `mfaRequired` tells the login wall whether to
   * collect a TOTP code.
   *
   * It returns BOTH bits rather than just the first because the wall has to
   * render the right fields before anyone holds a token. The alternative — a
   * distinguishable "password ok, code missing" refusal from /api/login —
   * would leak strictly more (it confirms a correct password).
   */
  getAuthStatus(): Promise<AuthStatusView>;
  /**
   * Read the owner's second-factor state (`GET /api/auth/mfa`, owner-gated):
   * whether this server OFFERS the factor, and whether one is armed.
   *
   * Deliberately NOT a field on `getSettings`: that route's floor is
   * admin_agent and its GET is an MCP tool, so the owner's credential posture
   * would be readable by every agent in the office.
   */
  getMfaState(): Promise<MfaStateView>;
  /**
   * Turn the second-factor FEATURE on or off (`POST /api/auth/mfa/offer`,
   * owner-gated). A rollout switch only: turning it off hides the set-up path
   * but never disarms an armed factor, never stops login demanding a code, and
   * never blocks `disableMfa`.
   */
  setMfaOffered(offered: boolean): Promise<MfaStateView>;
  /**
   * Begin TOTP enrolment (`POST /api/auth/mfa/enroll`, owner-gated). Returns
   * the PENDING secret + otpauth URI once; nothing is armed until
   * `activateMfa` proves a code from it. Rejects 409 if a factor is already
   * active (rotation must disable first).
   */
  enrollMfa(): Promise<MfaEnrollView>;
  /**
   * Arm the second factor (`POST /api/auth/mfa/activate`, owner-gated) by
   * proving BOTH the current password and a code from the pending secret.
   *
   * The password is required because ARMING is as destructive as removing: a
   * stolen owner token alone could otherwise enrol a secret the attacker
   * controls and activate it, locking the real owner out until someone runs
   * `ocserverd mfa-disable` on the host. Rejects 401 on a wrong password OR
   * code — indistinguishably, so callers must name both — and 409 when a factor
   * is already active or nothing is pending.
   */
  activateMfa(password: string, code: string): Promise<void>;
  /**
   * Disarm the second factor (`POST /api/auth/mfa/disable`, owner-gated).
   * Requires BOTH the current password and a live code — an owner-gated
   * session alone must not be able to strip the factor. Rejects 401 on either,
   * 409 when nothing is armed.
   */
  disableMfa(password: string, code: string): Promise<void>;
  /**
   * First-time station activation (`POST /api/auth/activate`): claims the
   * station, sets the owner password and the display language. The claim
   * token comes from the server's local serve log / installer banner. On
   * success the minted owner token is persisted (the caller is logged in).
   * Rejects: 401 wrong claim token, 409 already set, 422 short password.
   */
  activate(claimToken: string, password: string, displayLanguage: "zh" | "en"): Promise<void>;
  /**
   * Change the owner password (`POST /api/auth/change-password`). Verifies
   * the current password (401 on a mismatch — surfaced inline, NEVER via the
   * auth-expired bounce) and persists the fresh owner token the server mints
   * (every pre-change owner session is revoked server-side).
   */
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  /** Read the owner-adjustable server settings (`GET /api/settings`). */
  getServerSettings(): Promise<ServerSettingsView>;
  /**
   * Partial settings edit (`PATCH /api/settings`) — durable and live
   * immediately (owner_token_ttl from the next login, agent_token_ttl from the
   * next agent or worker mint, handover_pct from the next
   * context report). Returns the settings after the change.
   */
  patchServerSettings(patch: ServerSettingsPatch): Promise<ServerSettingsView>;
  /**
   * Fetch a theme bundle from a LINK (`POST /api/theme/fetch`) — T-29c7.
   * Returns the RAW bundle text, which the caller feeds to
   * `parseImportedBundle`, the same validator a pasted or file-picked bundle
   * goes through. Doing the parse here would create a second import path that
   * could accept different things from the paste box.
   *
   * The server checks the ADDRESS for format only (absolute http/https) and
   * checks the ANSWER properly (JSON + the shared theme-bundle validator).
   * 🔴 It deliberately does NOT constrain where the link points — no host
   * allowlist, no private-address refusal — per an explicit owner ruling
   * (2026-08-03) made after the risk was spelled out. Do not "align" this by
   * adding a client-side origin check: the cockpit would refuse links the
   * server accepts, and the owner would meet a rule nobody decided.
   *
   * Rejects (all throw ApiError, message surfaced inline): 422 for a malformed
   * url, an over-size body, or content that is not a valid theme; 502 when the
   * link itself cannot be reached or answers non-200.
   */
  fetchThemeFromLink(url: string): Promise<string>;
  /**
   * List the owner's saved custom themes (`GET /api/themes`) — T-83ef.
   *
   * 🔴 id + name ONLY, never the bundles. A theme embeds its images, so the
   * whole set is hundreds of KB to MB; serving that from a second door would
   * reproduce the very problem this resource was split out to fix. Anything
   * about ONE theme — applying it, editing it, exporting it — goes through
   * {@link getTheme}.
   */
  listThemes(): Promise<ThemeListItem[]>;
  /** Every theme set (`GET /api/theme-sets`): the built-in ones whose themes
   * all exist, then the custom ones in first-saved order. */
  listThemeSets(): Promise<ThemeSetItem[]>;
  /** Create or replace one custom set (`PUT /api/theme-sets/{id}`); 422 throws. */
  putThemeSet(set: ThemeSet): Promise<ThemeSetWriteReceipt>;
  /** Delete one custom set (`DELETE /api/theme-sets/{id}`); built-in 422, unknown 404. */
  deleteThemeSet(id: string): Promise<ThemeSetDeleteResult>;
  /**
   * Read ONE saved custom theme IN FULL (`GET /api/themes/{theme_id}`) — the
   * per-item read that makes "edit one theme" possible without pulling every
   * bundle and every embedded image with it.
   *
   * Unknown id → 404, thrown as an `ApiError` (the same convention every other
   * per-id read on this seam follows — e.g. getTaskManual / getTask). It never
   * answers null: "no such theme" is a rejection, not an empty value.
   */
  getTheme(id: string): Promise<ThemeBundle>;
  /**
   * Create or replace ONE custom theme (`PUT /api/themes/{theme_id}`) — the
   * write this split exists to make expressible: before it, changing a single
   * colour meant re-sending EVERY theme with EVERY embedded image.
   *
   * The bundle is filed under its OWN `id`, which is what this method puts in
   * the path — so the server's "path id must equal the bundle's id" rule
   * (422 otherwise) cannot be violated from here by construction. A replace
   * KEEPS the theme's position in the owner's list.
   *
   * Answers the small {@link ThemeWriteReceipt}, NOT the bundle echoed back.
   * Rejects (throw `ApiError`, nothing written): 422 when the bundle fails the
   * shared validator (shape / theme.css token whitelist / concrete-colour
   * grammar / image gates), or when CREATING while the saved set is already at
   * its cap (a replace is not capped). The ONE thing that is not a 422 is an
   * unrecognised `wording` code — the server DROPS it and the write succeeds.
   */
  putTheme(bundle: ThemeBundle): Promise<ThemeWriteReceipt>;
  /**
   * Delete ONE custom theme (`DELETE /api/themes/{theme_id}`).
   *
   * Unknown id → 404, thrown as an `ApiError` — same convention as
   * {@link getTheme}. Deleting the ACTIVE theme resets `display_theme` to `""`
   * in the SAME request; the receipt's `displayThemeReset` reports that, so the
   * caller learns its theme changed without re-reading settings.
   */
  deleteTheme(id: string): Promise<ThemeDeleteResult>;
  /** Read the VAPID public key used by PushManager.subscribe. */
  getPushPublicKey(): Promise<string>;
  /** Save or refresh this browser's Web Push subscription. */
  savePushSubscription(subscription: PushSubscriptionInput): Promise<void>;
  /** Remove a browser endpoint after it has been disabled locally. */
  removePushSubscription(endpoint: string): Promise<void>;
  /**
   * Owner's EXPLICIT upgrade trigger (`POST /api/update/upgrade`) — the
   * software-update card's button (the auto-update setting runs the
   * same verified body unattended). A resolved call means the verified
   * binary swap already LANDED and the server is restarting into the new
   * build (watch /api/version for the new git_sha). Rejects honestly: 409
   * no newer release known; 502 download-verify-swap failures (the old
   * build keeps serving) — the caller surfaces the server message.
   */
  triggerUpgrade(): Promise<void>;
  /**
   * Subscribe to the SSE topic stream. `onTopic` fires with a topic name
   * (e.g. "members" / "presence"); the caller reconciles BY REFETCH (never by
   * merging an event payload). Returns an unsubscribe function.
   *
   * The second argument names WHICH item the delta touched (see `SseDelta`) so
   * a subscriber can refetch that one item instead of its whole list. It is
   * OPTIONAL on purpose: a resync fans deltas that name nothing, and a
   * transport (the mock, an older producer) may not supply it at all — an
   * absent delta MUST be read as "something in this topic changed, refetch the
   * lot", never as "nothing changed".
   */
  subscribeEvents(
    onTopic: (topic: string, delta?: SseDelta) => void
  ): () => void;
  /**
   * Watch the health of the delta downlink (see `SseConnectionState`). Fires
   * IMMEDIATELY with the current state, then on every change. Returns an
   * unsubscribe function.
   *
   * The UI's contract with this is the point of the whole method: when the
   * downlink is not live, SAY SO. A transport that cannot go down (the mock)
   * reports "live" once and never calls back — a subscriber must therefore work
   * from a single synchronous call and never wait for a second one.
   */
  subscribeConnection(
    onState: (state: SseConnectionState) => void
  ): () => void;
}

// ── 傳承 (T-33) ────────────────────────────────────────────────────────────

/** The three mutually exclusive states one entry can be in. */
export type LoreEntryState = "active" | "pinned" | "retired";

/** The scopes the server has (`everyone` since T-236). */
export type LoreScopeKind = "agent" | "manual" | "everyone";

/** An entry's type tag. Every entry carries exactly one; one written without
 * a type is `other` (owner rc-8ff3a3d41a26). */
export type LoreType =
  | "instruction_conflict"
  | "instruction_supplement"
  | "owner_decision"
  | "owner_preference"
  | "other";

/** ONE 傳承 entry.
 *
 * `title`, `body` and `loreType` change only through `editLoreEntry`; the id,
 * scope, state and `effectiveTs` stay put on an edit, so the entry keeps its
 * place in the order.
 *
 * `effectiveTs` vs `createdTs`: `createdTs` is when it was written and never
 * moves; `effectiveTs` starts equal to it and is what 提到最新 sets to now. The
 * fold reads `effectiveTs`; `createdTs` surviving is what makes a bump
 * reversible and explicable afterwards.
 *
 * `authorId` is the writer's member id AS IT WAS at the moment of the write,
 * pinned. It is not re-resolved against the roster: a writer who has since left
 * still wrote this. A client that cannot find the id on the live roster drops
 * the writer's live affordances (the 傳訊息 icon), NEVER the entry. */
export interface LoreEntryView {
  id: string;
  seq: number;
  /** 🔴 "unknown" IS NOT A SCOPE. "agent" | "manual" | "everyone" are the
   * scopes the server has; "unknown" is what this cockpit calls a scope it
   * cannot name. It exists so that an unrecognised kind can be carried WITHOUT
   * being renamed into one of the real ones — see `toLoreEntry`. Nothing may be
   * requested as "unknown" (`LoreListOptions.scopeKind` deliberately omits it),
   * so it only ever arrives, never departs.
   *
   * 🔴 "unknown" IS NOW A LIVE ARM, NOT JUST A FORWARD-COMPATIBILITY HATCH. It
   * used to mean only "a cockpit older than the server". Since the scopes
   * collapsed from three to two (owner 2026-09-07, card rc-a43100fd0486 [0]) it
   * ALSO catches the retired `role` value, which the server's migration
   * deliberately left on any entry whose owning member could not be determined.
   * Those rows are real, current, and reachable on the unfiltered page — so this
   * arm has to RENDER, not merely not-crash. Do not "clean it up" by mapping
   * `role` onto `agent`: that would file an entry whose owner was explicitly
   * undetermined under a specific member, which is the exact guess the migration
   * refused to make. */
  scopeKind: LoreScopeKind | "unknown";
  scopeKey: string;
  /** The type_key a `manual` scope for this entry would key to, or "". */
  taskTypeKey: string;
  /** The scope kinds this entry may be switched to, in display order. */
  scopeOptions: LoreScopeKind[];
  title: string;
  body: string;
  authorId: string;
  sourceTaskId: string;
  state: LoreEntryState;
  retireReason: string;
  /** When the entry became retired; absent while it is not retired and on
   * entries retired before the server recorded it. */
  retiredTs?: number;
  effectiveTs: number;
  createdTs: number;
  updatedTs: number;
  loreType: LoreType;
  /** Whether this entry is left out of the one boot document the request
   * converged on, as the server's selection decided it. Absent on a retired
   * entry and on a request that did not converge on one target. */
  dropped?: boolean;
}

/** The server-side narrowing one list request may carry. Every field is a query
 * parameter — see `Api.listLoreEntries` for why none of them may become a
 * client-side filter. */
export interface LoreListOptions {
  /** The scopes that can be ASKED for. "unknown" is absent on purpose: it
   * is a reading of an answer, not a question anyone can pose. `role` is absent
   * because the server now REFUSES it with a 400 — sending it would turn a page
   * into an error rather than narrowing it. */
  scopeKind?: LoreScopeKind;
  scopeKey?: string;
  state?: LoreEntryState;
  authorId?: string;
  /** 🔴 THE PLURAL HALF, AND IT WINS. The 清單頁's 範圍 / 狀態 / 作者 filters are
   * multi-select (owner rc-0376bf875757 [1]), so each axis has a SET spelling
   * beside its scalar one; both are sent as the repeatable query parameter the
   * spec declares, never as a client-side filter.
   *
   * When a set and its scalar twin are both given, the SET is the filter and
   * the scalar is ignored — the server does not AND them, does not union them,
   * and neither does anything here. The scalars are kept only so callers written
   * before the ruling keep working unchanged; a caller that has moved to the
   * sets should stop sending them rather than sending both.
   *
   * An EMPTY array is not a filter that matches nothing — it is 「no constraint
   * on this axis」, the same as omitting the field, and `listLoreEntries` leaves
   * it out of the query entirely so the server never has to decide what an empty
   * set means.
   *
   * 🔴 `scopeKinds` / `scopeKeys` ALSO DECIDE WHETHER THERE ARE BUDGET NUMBERS.
   * `capChars`/`firstDroppedId` and each entry's `dropped` come back only when the effective
   * scope_kind set holds EXACTLY ONE value and the effective scope_key set holds
   * exactly one (or the kind is `everyone` alone with no key, since its key is
   * "") — a budget belongs to a scope, and two scopes have two different
   * budgets. Tick two 範圍 and the page gets
   * 0 / "", which is the same honest answer an unfiltered page gets. */
  scopeKinds?: LoreScopeKind[];
  scopeKeys?: string[];
  states?: LoreEntryState[];
  authorIds?: string[];
  /** Sent as `lore_types`. */
  loreTypes?: LoreType[];
  /** Sent as `entry_ids`; the server matches whole ids exactly. */
  entryIds?: string[];
  /** Sent as `q`: a substring of the title; the body is not searched. */
  q?: string;
  limit?: number;
  offset?: number;
}

/** One page, plus the budget numbers of the target it converged on.
 *
 * 🔴 `firstDroppedId` IS NOT DERIVABLE HERE AND MUST NOT BE RECOMPUTED. The
 * server answers it from the same selection the folds run, over the WHOLE
 * scope (for a member that includes the `everyone` entries merged with its own); this page is cut by `limit`/`offset` long before the budget is spent,
 * so adding up the visible rows would be wrong on every page but the first.
 *
 * Both are the empty answer (0 and "") when the request did not converge on ONE
 * scope (or on one member's whole list, `everyone` + `agent` with its key), because a budget belongs to a scope and a page spanning several has no
 * single one to report. `firstDroppedId` is also "" when the whole scope fits. */
export interface LoreEntryPageView {
  entries: LoreEntryView[];
  limit: number;
  offset: number;
  /** Entries matching the filter across every page; absent from servers that predate it. */
  total?: number;
  capChars: number;
  firstDroppedId: string;
  /** What the selection behind `firstDroppedId` spends; 0 with no single scope. */
  usedChars: number;
  /** The size of the entry `firstDroppedId` names; 0 when nothing is dropped. */
  firstDroppedChars: number;
  /** The same selection per scope (`everyone` then `agent` for a member). */
  budgetSegments: LoreBudgetSegmentView[];
}

export interface LoreBudgetSegmentView {
  scopeKind: LoreScopeKind | "unknown";
  /** Live (pinned + active) entries of this scope. */
  entryCount: number;
  chars: number;
  fittedCount: number;
  fittedChars: number;
}

/** One boot-document target's budget (`GET /api/lore/budgets`). */
export interface LoreBudgetTargetView {
  scopeKind: LoreScopeKind | "unknown";
  /** Member id, manual type_key, or "" for `everyone`. */
  scopeKey: string;
  capChars: number;
  usedChars: number;
  /** Live entries the target's boot document walks (a member's: its own plus
   * the `everyone` ones). */
  entryCount: number;
  /** Live entries the selection walks that do not fit. */
  droppedCount: number;
}

/** `PATCH /api/lore/{entry_id}`: an omitted field is left as it is. */
export interface LoreEntryEdit {
  title?: string;
  body?: string;
  loreType?: LoreType;
}

/** What a write carries. `taskId` decides the scope and decides it alone:
 * omitted ⇒ a ROLE entry under the caller's own role; present ⇒ a MANUAL entry
 * under that task's type. Neither arm falls through to the other. */
export interface LoreEntryWrite {
  title: string;
  body: string;
  taskId?: string;
  loreType: LoreType;
}

/** A machine's boot command and how long its one-time claim code stays valid. */
export interface BootCommandView {
  command: string;
  expiresInSecs: number;
}
