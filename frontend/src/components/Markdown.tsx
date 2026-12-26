// components/Markdown.tsx — a minimal, XSS-safe markdown renderer.
//
// Deliberately NOT a full markdown engine and NOT an npm dependency: it renders
// only the subset the role-def / global-context seeds, owner-authored task
// manuals, and (T-13af) task cards' description/step-DoD/reply-card body
// actually use, and it builds React ELEMENTS exclusively — it NEVER uses
// dangerouslySetInnerHTML, so no seed text, owner edit, or agent-authored task
// text can inject markup. Any syntax it does not understand falls through as
// plain text (safe by construction).
//
// Block-level:  # through ###### headings (all six levels, T-2bb4 — a
//               seventh "#" is not a heading and falls through as text),
//               "- " / "* " unordered lists,
//               "1. " ordered lists (source numbering preserved), "> "
//               blockquotes, ``` fenced code blocks, GFM tables (T-bc3e:
//               header row + |---| delimiter row + data rows; :--- / :---: /
//               ---: alignment; leading/trailing pipes optional; a header row
//               whose column count does not match the delimiter row is NOT a
//               table and falls through as text), "---" thematic breaks (a
//               line of 3+ "-"/"*"/"_" alone where a block starts), and
//               paragraphs. List items
//               absorb their indented continuation (sub-lists, code, prose) and
//               render it nested — so a numbered step with indented sub-bullets
//               stays ONE list with continuous numbering instead of collapsing
//               into many single-item lists each restarting at 1.
// Inline:       a backslash before ASCII punctuation makes that character
//               literal (CommonMark), e.g. "\>" or "1\." at a line start,
//               "\]" inside link text; not inside code or a bare URL. **bold**, `code`, and [text](url)
//               links — the destination may
//               also be written CommonMark's angle-bracketed way,
//               [text](<url>), which means the same thing (http/https/mailto
//               only — any other scheme, e.g. "javascript:", falls through as
//               literal text instead of becoming an <a>; real links carry
//               target="_blank" rel="noopener noreferrer"). A SECOND class,
//               always on, is a SAME-ORIGIN ABSOLUTE PATH — `/#tasks/T-1`,
//               written with exactly one leading slash, which resolves against
//               whatever address the reader opened the studio on instead of a
//               host the writer had to know; see SAFE_PATH_RE. A THIRD,
//               opt-in class exists for the 使用說明 doc page only: repo-relative
//               `*.md` targets resolved through `resolveDocLink` into IN-APP
//               navigation (T-68f1) — see the prop's doc comment. Bare
//               http/https URLs — and bare host-less compare paths
//               (`/diff?…`, no other path) — are ALSO autolinked, everywhere, with no flag
//               and no per-surface opt-in (T-59) — the rule runs after the
//               tokenizer, so it only ever sees leftover plain text; see the
//               block comment above `renderInline`. A FOURTH class is our own
//               compare url (`/diff?before=…&after=…`, T-59): still an
//               ordinary <a> that passed the allowlist above, but a plain left
//               click on it opens the comparison in place instead of
//               navigating — see `ExternalOrDiffLink` below. Both the written
//               [text](url) form and the autolinked bare form go through it.
//               A FIFTH is a link to one stored chat blob
//               (`/api/chat/attachment/att-…`): any click on it previews the
//               blob in place, since a new tab has no token to fetch it with.

import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { DIFF_PATH, diffParamsFromHref } from "../lib/diffLink";
import { isLoopbackHost } from "../lib/httpsRedirect";
import { useDiffOpener } from "../hooks/useDiffOpener";
import { attachmentLinkFromHref } from "../lib/attachmentLink";
import { useAttachmentLinkComments, useAttachmentOpener } from "../hooks/useAttachmentOpener";
import type { DocCommentTarget } from "../lib/docComments";
import { mentionTargetFromHref, type MentionTarget } from "../lib/mentionLinks";
import { useMentionOpener } from "../hooks/useMentionOpener";
import { MentionButton } from "./MentionText";

interface MarkdownProps {
  source: string;
  className?: string;
  testId?: string;
  /** Give task-card GFM tables a readable mobile posture without imposing one
   * width on every column. The renderer measures each column's intrinsic
   * unwrapped width; the task-card stylesheet applies the resulting floor only
   * at the phone breakpoint. Other Markdown hosts keep their existing table
   * behaviour unless they opt in. */
  tableSizing?: "content-aware";
  /** Treat a single newline inside a paragraph as a HARD line break (<br>)
   * instead of markdown's default "soft wrap" (join with a space).
   *
   * Off by default, so every pre-existing call site (task description, step
   * DoD, reply-card body, manuals, seeds) keeps standard markdown semantics.
   *
   * Chat (T-84c8) turns it ON: a chat bubble is a LINE/Slack-style surface
   * where Enter means "new line", and the bubble already preserved newlines
   * via `white-space: pre-wrap` BEFORE it rendered markdown. Without this,
   * routing chat through the renderer would silently collapse every
   * multi-line plain message into one run-on line — a regression on the most
   * common message shape, not an improvement. Same reason GitHub/Slack render
   * markdown with hard breaks in comment/message fields. */
  breaks?: boolean;
  /** Resolve a block-level image reference (`![alt](src)` on its own line) into
   * a real <img> src. OFF by default — without it, every existing call site
   * (chat / manuals / seeds / task text) keeps rendering `![…](…)` as literal
   * text (no image loads, no regression). The 使用說明 doc page turns it ON,
   * passing a resolver that same-origin `/api/docs/assets/…` paths ride the
   * gated URL auth on (authedAttachmentUrl) — a bare <img> cannot send an
   * Authorization header. Unsafe/foreign schemes fall through as literal text. */
  resolveImageSrc?: (src: string) => string;
  /** Resolve a REPO-RELATIVE markdown reference (`[看這個](docs/guide/why.md)`,
   * `[env](../dev/agent-env.md)`) into an in-app navigation action, or null to
   * keep the current literal-text fallback. OFF by default — exactly like
   * `resolveImageSrc`, so every existing call site (chat / manuals / seeds /
   * task text, all of which carry AGENT-authored, untrusted text) keeps
   * rendering such a reference as literal text. The 使用說明 doc page turns it
   * ON, because it is the only surface whose source is the build-time doc
   * embed AND the only surface with somewhere to navigate to.
   *
   * SECURITY: this is a link class of its own, NOT a loosening of SAFE_URL_RE.
   * The external-scheme allowlist is evaluated FIRST and unchanged; only targets
   * matching DOC_REL_PATH_RE (a positive allowlist that cannot contain ":" and
   * cannot start with "/") are ever handed to the resolver, so `javascript:`,
   * `data:` and protocol-relative `//evil.com` never reach it and stay literal
   * text. The result is a <button>, not an <a href>, so there is no URL for an
   * open redirect to target.
   *
   * INPUT CONTRACT — what the allowlist does NOT promise. DOC_REL_PATH_RE is a
   * SHAPE filter, not a sanitiser: `..`, `.` and `/` are all inside its
   * character class, so a target handed to this resolver may legitimately look
   * like a traversal (`../../../etc/passwd.md`) or like a bare host
   * (`evil.com/x.md`) — both MATCH and both DO reach the resolver
   * (reviewer-measured, review3 §1.2). What keeps that harmless today is the
   * resolver, not the regex: the one call site (UserGuideDoc) reduces the
   * target to its BASENAME and then requires that slug to be in the list the
   * server actually served, so the worst case is "navigate to a doc that
   * already exists".
   * Therefore any resolver — this one or a future one — MUST NOT use the
   * target as a path: no `fetch('/api/docs/' + target)`, no path.join, no
   * filesystem or URL construction from it. Treat it as an opaque token to be
   * matched against a known-good list. */
  resolveDocLink?: (target: string) => (() => void) | null;
  /** Render every link to this station itself as its text. For a page read by
   * someone with no account here: such a link would only open the sign-in wall. */
  stationLinksAsText?: boolean;
  /** Mark each rendered block with the 1-based source lines it came from
   * (`data-src-line="12"` or `"12-14"`; table rows one line each). Off by
   * default: only the document reader asks, to say where a comment is. */
  markSourceLines?: boolean;
}

const ESCAPABLE = "[!-/:-@[-`{-~]";
const UNESCAPE_RE = new RegExp(`\\\\(${ESCAPABLE})`, "g");
const LINK_LABEL = `(?:\\\\${ESCAPABLE}|\\\\(?!${ESCAPABLE})|[^\\]\\\\])+`;
const LINK_RE = new RegExp(`^\\[(${LINK_LABEL})\\]\\(([^)]+)\\)$`);
// A backtick escaped by an odd run of backslashes cannot open a code span
// (CommonMark); after an even run the backslashes escape each other.
const INLINE_TOKEN_RE = new RegExp(
  `((?<!(?:^|[^\\\\])(?:\\\\\\\\)*\\\\)\`[^\`]+\`|\\*\\*[^*]+\\*\\*|\\[${LINK_LABEL}\\]\\([^)]+\\))`,
  "g",
);
// CommonMark lets a link destination be WRAPPED IN ANGLE BRACKETS:
// `[text](<https://x>)` is the same link as `[text](https://x)`, and the
// wrapper is the standard way to write a destination that carries spaces.
// The brackets were being read as part of the URL, so SAFE_URL_RE saw "<http…"
// and the whole link fell through to literal text — silently, which is how a
// pasted-in legal link looked broken with nothing to read (owner report
// 2026-09-05). Unwrapping happens BEFORE every allowlist, so what the brackets
// hold is judged exactly as if they had not been written; a destination that
// itself contains "<" or ">" does not match and is left alone.
const ANGLE_DEST_RE = /^<([^<>]*)>$/;
const IMG_BLOCK_RE = /^!\[([^\]]*)\]\(([^)]+)\)$/;
const SAFE_URL_RE = /^(https?:|mailto:)/i;
// A SAME-ORIGIN absolute path, the second link class: it carries no host, so it
// resolves against whatever address the reader opened the studio on. That is
// the point — an agent running on the station's own machine only knows the
// loopback address it calls the API with, and a link built from it opened
// nowhere else (owner report 2026-09-22, three cards in a row).
//
// SECURITY: EXACTLY ONE leading slash. The judgement is made on a copy with
// the characters a browser drops before parsing removed — rendering that same
// copy keeps the two in step but is not itself a defence, since the strip set
// IS the browser's. Three shapes reach a browser as a different HOST and all
// three are excluded here:
//   • "//evil.com/x"  — protocol-relative, the hole the image rule still has;
//   • "/\evil.com/x"  — the URL parser reads a backslash as a slash;
//   • "/<TAB>/evil.com" — TAB, LF and CR are stripped BEFORE parsing, so what
//     the browser sees is "//evil.com".
// Anything that is not an http/https/mailto url and not one of these paths
// keeps the literal-text fallback, exactly as before.
const URL_STRIPPED_CHARS_RE = /[\t\n\r]/g;
const SAFE_PATH_RE = /^\/(?![/\\])/;
// An image src is safe to load when it is http/https OR a same-origin absolute
// API path (the server rewrites doc-relative `assets/…` refs to `/api/docs/
// assets/…`). data:/javascript:/relative fall through as literal text.
const SAFE_IMG_SRC_RE = /^(https?:\/\/|\/)/i;
// A repo-relative markdown path — the ONLY link shape ever handed to
// `resolveDocLink`. A POSITIVE allowlist, deliberately built so the dangerous
// shapes cannot spell themselves with it:
//   • the character class has no ":" → no scheme at all (javascript:, data:,
//     vbscript:, http:) can match, so a scheme can never reach the resolver;
//   • the first segment cannot start with "/" → "/abs/x.md" and the
//     protocol-relative "//evil.com/x.md" are both excluded;
//   • it must END in ".md" → "#anchor", "?q=…", a bare "evil.com" (no .md
//     tail) are excluded.
// What it does NOT exclude, and was once documented as if it did: "..", "."
// and "/" are all inside the class, so "../../../etc/passwd.md" and
// "evil.com/x.md" both MATCH and are both handed to the resolver. Containing
// them is the RESOLVER's job — see the resolveDocLink prop's INPUT CONTRACT.
// Matching here only makes a target ELIGIBLE; the resolver still has to
// recognise it (the doc page checks it against the docs actually embedded), and
// a null answer keeps the literal-text fallback.
const DOC_REL_PATH_RE = /^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*\.md$/;

/** Inline-render options threaded from <Markdown> down every block path. */
interface InlineOpts {
  resolveDocLink?: (target: string) => (() => void) | null;
  tableSizing?: "content-aware";
  stationLinksAsText?: boolean;
  /** Nothing in the text is markup, not even a backslash. */
  plainText?: boolean;
}

function isStationUrl(href: string): boolean {
  try {
    const url = new URL(href, window.location.origin);
    // Members reach the station on its loopback address and may write that one.
    return url.origin === window.location.origin || isLoopbackHost(url.host);
  } catch {
    return false;
  }
}

/** An http/https/mailto url or a same-origin absolute path — and, when it happens to be one of OUR OWN
 * compare urls and the studio is around to host it, an in-app navigation.
 *
 * SECURITY: this is NOT a loosening of anything. One of the two target
 * allowlists — the external scheme one (`SAFE_URL_RE`) or the same-origin path
 * one (`SAFE_PATH_RE`) — has already said yes before this component is
 * reached; every link it renders is a link the renderer was going to render
 * anyway. What is
 * added is a CLICK HANDLER on this station's `/diff?…` links, and three things
 * have to be true for it to fire — this station, exactly the /diff path, and
 * params that parse as two addresses (lib/diffLink.ts). Anything else keeps the
 * ordinary anchor, which is also what happens outside the studio, where
 * `useDiffOpener()` answers null.
 *
 * IT STAYS A REAL ANCHOR. `href` and `target` are unchanged, so copy-link,
 * middle-click, ⌘/ctrl-click and 「open in new tab」 all still do exactly what
 * the reader expects — the handler only swallows the PLAIN left click, which is
 * the one that would otherwise throw away the page they are reading. A
 * <button> here (the doc-link class's shape) would take all four of those away,
 * and this link is one people are meant to be able to copy and paste onward.
 *
 * A link to one stored blob of this station (lib/attachmentLink.ts) is the
 * exception to that last paragraph: every click on it — modified and middle
 * clicks too — opens the in-app preview, because the tab any of them would
 * open answers 401 (the serve route wants the token this page holds, which no
 * address may carry). Only the context menu's 「open in new tab」 still escapes.
 */
function ExternalOrDiffLink({ href, label }: { href: string; label: string }) {
  const openDiff = useDiffOpener();
  const openAttachment = useAttachmentOpener();
  const docComments = useAttachmentLinkComments() ?? undefined;
  const refreshComments = useRef<((target: DocCommentTarget | undefined) => void) | null>(null);
  useEffect(() => {
    refreshComments.current?.(docComments);
  }, [docComments]);
  const params = useMemo(() => diffParamsFromHref(href), [href]);
  const attachment = useMemo(() => attachmentLinkFromHref(href), [href]);
  if (openAttachment !== null && attachment !== null) {
    const open = (e: ReactMouseEvent<HTMLAnchorElement>) => {
      e.preventDefault();
      refreshComments.current = openAttachment({ ...attachment, name: label, docComments });
    };
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        onClick={open}
        onAuxClick={(e) => {
          if (e.button === 1) open(e);
        }}
        data-attachment-link=""
      >
        {label}
      </a>
    );
  }
  const intercept =
    openDiff !== null && params !== null
      ? (e: ReactMouseEvent<HTMLAnchorElement>) => {
          // Every modified click is a deliberate "open this somewhere else" and
          // must be left alone. React only fires onClick for the primary
          // button, but the check is written out rather than assumed.
          if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
            return;
          }
          e.preventDefault();
          openDiff(params);
        }
      : undefined;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      onClick={intercept}
      data-diff-link={intercept ? "" : undefined}
    >
      {label}
    </a>
  );
}

/** A `/#office/member|worker/<id>` link. Inside a chat room it becomes the
 * in-app mention under the roster's name (or the written label as bare text
 * when the room no longer knows the id); anywhere else it is the same anchor
 * any other same-origin path gets. */
function MentionOrLink({
  href,
  label,
  target,
}: {
  href: string;
  label: string;
  target: MentionTarget;
}) {
  const openMention = useMentionOpener();
  if (openMention === null) return <ExternalOrDiffLink href={href} label={label} />;
  const known = openMention(target);
  if (known === null) return <>{label}</>;
  return <MentionButton target={target} known={known} />;
}

// ── Bare-URL autolinking (T-59) ─────────────────────────────────────────────
// A pasted URL is the most common reference in a chat message, and it used to
// render as dead text: only `[text](url)` ever became an <a>. Owner ruling
// 2026-09-03: turn it on everywhere — no flag, no per-surface opt-in.
//
// ORDER IS THE MECHANISM. This runs LAST, on the text left over AFTER
// renderInline has split out `code` spans, **bold** runs and [text](url) links,
// so by construction it can only ever see plain prose. That — not a second
// allowlist — is what keeps a URL inside a code span literal and an
// already-written markdown link untouched. (renderInline recurses INTO a bold
// run, so a bare URL inside **…** IS autolinked. That is intended: 552 of the
// 4,829 URLs on the live system are bold-wrapped, and a bold URL is still a
// URL.)
//
// It is NOT a loosening of SAFE_URL_RE: the pattern only matches http://,
// https:// and the bare compare path (which must also parse as one — see
// diffParamsFromHref), so "javascript:", "data:", "vbscript:", protocol-relative
// "//evil.com" and any other bare "/path" cannot spell themselves with it and
// stay plain text as before.
//
// WHERE THE URL STOPS. Two mechanisms, and the split between them is
// deliberate — measured against 2,552 real bare URLs scanned out of chat
// messages, task descriptions and reply cards on 2026-09-04:
//
//   1. Characters that can never be INSIDE a URL are excluded from the match
//      itself, so the URL simply ends there. That is whitespace, "<" / ">",
//      the double quote (illegal unencoded in a URL, and the thing that closes
//      a pasted JSON string: `{"url":"https://…"}`), the backtick, and
//      FULL-WIDTH punctuation and brackets. The full-width half matters because
//      a Chinese sentence CONTINUES after its punctuation — trimming only the
//      tail of `https://…/1247（已釘到任務卡）。` leaves "（已釘到任務卡" inside
//      the href, which is what a tail-only rule actually produces.
//   2. Characters that ARE legal in a URL but are usually the sentence's, not
//      the URL's, are trimmed from the tail — repeatedly, because real tails
//      are multi-character: `",` (pasted JSON, 197 cases), `"}]}`, `");`,
//      `')`, `...`, `)。`. Trailing ":" is trimmed too (`改成 http://127.0.0.1:`)
//      while a port's ":" is untouched, because a port colon is never last.
//
// The one exception inside (2): a closing bracket the URL ITSELF opened stays
// — the Wikipedia `…/Foo_(bar)` shape. Quotes are NOT balance-checked: a
// wrapping `curl 'https://…'` (719 cases, the single biggest tail group) must
// lose its trailing quote whether or not an opener was captured.

// Legal-in-a-URL characters that a sentence, a shell paste or a JSON blob puts
// after the link. `"` is also excluded from the match pattern above, which is
// what actually stops it in the JSON shape; it stays listed here so this line
// is the single readable statement of the family.
const URL_TAIL_PUNCT = ")]}.,!?;:'\"";
// The subset of that family a URL may legitimately CONTAIN, and their openers.
// Only stripped when the URL holds no matching opener. Full-width brackets are
// absent on purpose: they never enter a URL at all (mechanism 1).
const URL_TAIL_BRACKETS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const URL_BODY = '[^\\s<>"`（）「」『』【】。，、；：！？…]+';
// The second alternative is the host-less compare path `ocagent diff` prints.
// No lookbehind for its token-start rule (see startsToken): the default Vite
// target includes Safari 14, where a lookbehind is a SyntaxError at module load.
const BARE_URL_RE = new RegExp(`https?:\\/\\/${URL_BODY}|${DIFF_PATH}\\?${URL_BODY}`, "gi");
// A URL still needs a non-empty authority after trimming: "https://." trims
// down to "https://", which is not a link.
const URL_HAS_HOST_RE = /^https?:\/\/[^/?#]/i;

const TOKEN_OPENERS = "\"'`(<>[{";

/** A bare compare path only counts when it begins a token, so the "/diff" in
 * "//evil.com/diff?…" or "a/diff?…" is not a link. A full http(s) url that
 * contains /diff never gets here: the first alternative consumes it whole. */
function startsToken(text: string, index: number): boolean {
  if (index === 0) return true;
  const prev = text[index - 1];
  return /\s/.test(prev) || TOKEN_OPENERS.includes(prev) || prev.charCodeAt(0) >= 0x80;
}

function countChar(s: string, ch: string): number {
  let n = 0;
  for (const c of s) if (c === ch) n++;
  return n;
}

/** Trim the trailing sentence/shell/JSON punctuation a link is followed by,
 * keeping closing brackets the URL itself opened. Loops, because real tails
 * are several characters long. */
function trimUrlTail(url: string): string {
  let end = url.length;
  while (end > 0) {
    const ch = url[end - 1];
    if (!URL_TAIL_PUNCT.includes(ch)) break;
    const opener = URL_TAIL_BRACKETS[ch];
    if (opener !== undefined) {
      const body = url.slice(0, end);
      // Balanced (or opener-heavy) ⇒ this bracket belongs to the URL.
      if (countChar(body, ch) <= countChar(body, opener)) break;
    }
    end--;
  }
  return url.slice(0, end);
}

// Prose only: a bare URL keeps its backslashes, as it did before escapes existed.
function unescapeText(text: string): string {
  return text.replace(UNESCAPE_RE, "$1");
}

/** Turn bare http(s) URLs and bare compare paths inside one run of plain text into anchors. */
function autolinkBareUrls(text: string, opts?: InlineOpts): ReactNode[] {
  BARE_URL_RE.lastIndex = 0;
  const out: ReactNode[] = [];
  let last = 0;
  let m: RegExpExecArray | null;
  let key = 0;
  const prose = opts?.plainText ? (run: string) => run : unescapeText;
  while ((m = BARE_URL_RE.exec(text)) !== null) {
    if (m[0].startsWith("/") && !startsToken(text, m.index)) {
      // lastIndex is already past the whole token; nothing later in it may match.
      continue;
    }
    const url = trimUrlTail(m[0]);
    // Re-scan whatever the tail trim gave back, so nothing is skipped.
    BARE_URL_RE.lastIndex = m.index + url.length;
    const linkable =
      (url.startsWith("/") ? !opts?.plainText && diffParamsFromHref(url) !== null : URL_HAS_HOST_RE.test(url)) &&
      !(opts?.stationLinksAsText && isStationUrl(url));
    if (!linkable) {
      if (BARE_URL_RE.lastIndex <= m.index) BARE_URL_RE.lastIndex = m.index + 1;
      continue;
    }
    if (m.index > last) out.push(prose(text.slice(last, m.index)));
    // A bare compare url is the SHAPE THIS FEATURE IS FOR — pasting one to
    // someone is how a comparison travels — so the autolinked form goes
    // through the same component as the written [text](url) form. It widens
    // nothing: ExternalOrDiffLink only intercepts when all three of its
    // conditions hold (this station, exactly /diff, params that parse as two
    // addresses) and otherwise renders the identical anchor.
    out.push(<ExternalOrDiffLink key={key++} href={url} label={url} />);
    last = BARE_URL_RE.lastIndex;
  }
  if (out.length === 0) return [prose(text)];
  if (last < text.length) out.push(prose(text.slice(last)));
  return out;
}

/** Text shown as it was typed: only its http(s) addresses become links. */
export function TextWithLinks({ text }: { text: string }) {
  return <>{autolinkBareUrls(text, { plainText: true })}</>;
}

// Split one line of text into inline nodes: `code` spans, **bold** runs, and
// [text](url) links, everything else literal. Code takes precedence (its
// content is not re-parsed).
function renderInline(text: string, opts?: InlineOpts): ReactNode[] {
  // Capturing split keeps the delimiters as their own array entries.
  const parts = text
    .split(INLINE_TOKEN_RE)
    .filter((p) => p !== "");
  return parts
    .map((part, i) => {
      if (part.length >= 2 && part.startsWith("`") && part.endsWith("`")) {
        return <code key={i}>{part.slice(1, -1)}</code>;
      }
      if (part.length >= 4 && part.startsWith("**") && part.endsWith("**")) {
        // Re-parse the bold run's INSIDE. Emitting it as a raw string left
        // `code` and [links] unrendered inside bold only — the same page then
        // showed `claude` as a green chip in prose and as bare backticks two
        // lines later inside **…**, which reads as an unfinished renderer.
        // Terminates: the split pattern's bold body is `[^*]+`, so a bold run
        // can never contain another bold run.
        return <strong key={i}>{renderInline(part.slice(2, -2), opts)}</strong>;
      }
      const link = LINK_RE.exec(part);
      if (link) {
        const label = link[1].replace(UNESCAPE_RE, "$1");
        const url = link[2];
        const angled = ANGLE_DEST_RE.exec(url.trim());
        const target = (angled ? angled[1] : url).trim();
        // The external-scheme allowlist runs FIRST and is unchanged.
        if (!SAFE_URL_RE.test(target)) {
          // Second chance, always on: a same-origin absolute path. An
          // `![alt](/x.png)` IMAGE reference is excluded — the capturing split
          // leaves its "!" on the previous run, so the link branch sees a link
          // nobody wrote, and an image whose surface declined a resolver has
          // always stayed literal text here. `parts[i - 1]` only lines up
          // because the empty runs are dropped BEFORE the map, not after.
          const isImageRef = i > 0 && parts[i - 1].endsWith("!");
          const path = target.replace(URL_STRIPPED_CHARS_RE, "");
          if (!isImageRef && SAFE_PATH_RE.test(path)) {
            if (opts?.stationLinksAsText) return <Fragment key={i}>{label}</Fragment>;
            const mention = mentionTargetFromHref(path);
            if (mention) {
              return <MentionOrLink key={i} href={path} label={label} target={mention} />;
            }
            return <ExternalOrDiffLink key={i} href={path} label={label} />;
          }
          // Third chance, opt-in only: a repo-relative *.md reference the host
          // surface knows how to navigate to in-app. Anything the positive
          // path allowlist does not match — and anything the resolver declines
          // — keeps the literal-text fallback.
          if (opts?.resolveDocLink && DOC_REL_PATH_RE.test(target)) {
            const navigate = opts.resolveDocLink(target);
            if (navigate) {
              return (
                <button
                  key={i}
                  type="button"
                  className="md-doclink"
                  data-doc-target={target}
                  onClick={navigate}
                >
                  {label}
                </button>
              );
            }
          }
          return <Fragment key={i}>{part}</Fragment>;
        }
        if (opts?.stationLinksAsText && isStationUrl(target)) {
          return <Fragment key={i}>{label}</Fragment>;
        }
        return <ExternalOrDiffLink key={i} href={target} label={label} />;
      }
      // Nothing structural matched: plain prose. This is the ONLY branch bare
      // URLs are autolinked in — see the block comment above renderInline.
      return <Fragment key={i}>{autolinkBareUrls(part, opts)}</Fragment>;
    });
}

// 🔴 KEEP IN STEP WITH `blockOpeners` in server/ocserverd/
// api_chat_resume_context_test.go. Two of the strings this renderer draws are
// SERVER constants written for both a human and an agent (resumeNote,
// resumeChatCutHint), and that guard asserts neither of them opens a block by
// accident — a line that starts "1. " or "## " renders as markup for the human
// while the agent reads it as prose. It works by mirroring the openers below,
// so an opener added here without one added there is a hole nothing reports.
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const ULIST_RE = /^[-*]\s+(.*)$/;
const OLIST_RE = /^(\d+)\.\s+(.*)$/;
const QUOTE_RE = /^>\s?(.*)$/;
const FENCE_RE = /^```/;
// Thematic break — a line that is nothing but 3+ of the same "-", "*" or "_".
// Deliberately NARROW: it is tested only where a BLOCK starts (i.e. after a
// blank line or another block), NOT as a paragraph terminator. GFM would read
// "---" directly under a prose line as a setext heading, which this renderer
// has never supported; keeping the check out of the paragraph accumulator
// leaves that case exactly as it is today (absorbed as prose) instead of
// silently reinterpreting it. Every "---" in docs/guide/ is blank-line
// separated, which is the shape this covers.
const HR_RE = /^(?:-{3,}|\*{3,}|_{3,})$/;
// GitHub alert marker — the first line of a blockquote, alone: "> [!NOTE]".
const ALERT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i;

// ── GFM tables (T-bc3e) ──────────────────────────────────────────────────────
// A table starts where a line containing "|" is IMMEDIATELY followed by a valid
// delimiter row with the SAME column count (the GFM gate). Anything that fails
// that gate — header only, malformed delimiter, column-count mismatch — is not
// a table and falls through to the paragraph path as plain text.

type CellAlign = "left" | "center" | "right" | null;

// Split one table row into trimmed cell strings, GFM style: one optional
// leading and trailing pipe is decoration, inner pipes separate cells.
function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|")) s = s.slice(0, -1);
  return s.split("|").map((c) => c.trim());
}

// Parse a candidate delimiter row ("| --- | :---: |") into per-column
// alignments, or null if any cell is not `:?-+:?` (then the whole construct is
// not a table).
function parseDelimiterRow(line: string): CellAlign[] | null {
  const t = line.trim();
  // Cheap reject + guarantee there is at least one dash (`|  |` is no delimiter).
  if (!t.includes("-") || !/^[|\s:-]+$/.test(t)) return null;
  const aligns: CellAlign[] = [];
  for (const cell of splitRow(t)) {
    if (!/^:?-+:?$/.test(cell)) return null;
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    aligns.push(left && right ? "center" : right ? "right" : left ? "left" : null);
  }
  return aligns;
}

// True when lines[i] opens a table: it carries a "|", the NEXT line is a valid
// delimiter row, and the column counts agree. Shared by the block dispatcher
// and the paragraph accumulator (so a table right after a paragraph line still
// starts a table instead of being swallowed as prose — matters in `breaks`
// mode, where every chat line is paragraph-shaped).
function isTableStart(lines: string[], i: number): boolean {
  const line = lines[i];
  if (!line.includes("|") || line.trim() === "") return false;
  if (i + 1 >= lines.length) return false;
  const aligns = parseDelimiterRow(lines[i + 1]);
  return aligns !== null && splitRow(line).length === aligns.length;
}

function alignStyle(
  a: CellAlign
): { textAlign: "left" | "center" | "right" } | undefined {
  return a ? { textAlign: a } : undefined;
}

function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

// Strip the common leading indentation off a block of lines (blank lines
// ignored when measuring) so a nested block re-parses at its own base.
function dedent(lines: string[]): string[] {
  const indents = lines
    .filter((l) => l.trim() !== "")
    .map(indentOf);
  const min = indents.length ? Math.min(...indents) : 0;
  return lines.map((l) => l.slice(min));
}

// Render the lines of ONE paragraph. Default markdown folds them into a single
// run (join with a space); `breaks` keeps each source line on its own visual
// line by separating them with <br>.
function renderParagraph(
  lines: string[],
  breaks: boolean,
  opts?: InlineOpts
): ReactNode[] {
  if (!breaks) return renderInline(lines.join(" "), opts);
  return lines.map((line, idx) => (
    <Fragment key={idx}>
      {idx > 0 ? <br /> : null}
      {renderInline(line, opts)}
    </Fragment>
  ));
}

// Hard ceiling on block-level nesting (T-68f1 review3 RC1).
//
// renderBlocks re-enters itself for blockquote content and for nested list
// items. Both of those are driven by the SOURCE TEXT, and 17 of the 18 product
// call sites feed this renderer agent-authored text, i.e. untrusted input. With
// no ceiling, a single message containing `"> ".repeat(2000)` recursed ~2000
// levels deep and the React reconciler threw
// `RangeError: Maximum call stack size exceeded` while walking the resulting
// tree — that is not a degraded render, it is the WHOLE tree failing (blank
// chat view). Reviewer measured the crash at n=2000 and no crash at n=500.
//
// 16 is far above anything real prose does (GitHub's own alert syntax is one
// level; a quote inside a list inside a quote is three) and far below the
// reconciler's limit. Past the ceiling we stop recursing and emit the remaining
// source as LITERAL TEXT — degraded but readable, and provably terminating.
// Never throw: a renderer shared by 18 surfaces must not be able to take the
// page down over its input.
const MAX_BLOCK_DEPTH = 16;

const CONTENT_AWARE_TABLE_FLOOR_PX = 96;

/**
 * A table cell's useful mobile minimum is content-dependent. A short id/name
 * column should stay narrow, while a column whose text would become a stack of
 * single characters needs a readable floor. CSS intrinsic-size functions cannot
 * express that branch reliably on table cells, so the opted-in renderer measures
 * each column once and leaves the final mobile activation to the host stylesheet.
 */
function ContentAwareTable({
  children,
  measurementKey,
  srcLine,
}: {
  children: ReactNode;
  measurementKey: string;
  srcLine: SrcLineAttr;
}) {
  const tableRef = useRef<HTMLTableElement>(null);

  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table || typeof document === "undefined") return;

    const cells = Array.from(table.querySelectorAll("th, td")) as HTMLElement[];
    const columns: HTMLElement[][] = [];
    for (const cell of cells) {
      const row = cell.parentElement;
      if (!row) continue;
      const column = Array.from(row.children).indexOf(cell);
      (columns[column] ??= []).push(cell);
    }

    const intrinsicWidths = columns.map((columnCells) => {
      let max = 0;
      for (const cell of columnCells) {
        // Measure a detached clone so the table's current max-width:100% does
        // not feed back into the intrinsic width we are trying to discover.
        const clone = cell.cloneNode(true) as HTMLElement;
        const computed = getComputedStyle(cell);
        clone.style.position = "absolute";
        clone.style.left = "-100000px";
        clone.style.top = "0";
        clone.style.display = "inline-block";
        clone.style.visibility = "hidden";
        clone.style.pointerEvents = "none";
        clone.style.width = "max-content";
        clone.style.minWidth = "0";
        clone.style.maxWidth = "none";
        clone.style.whiteSpace = "nowrap";
        clone.style.overflowWrap = "normal";
        clone.style.wordBreak = "normal";
        clone.style.boxSizing = computed.boxSizing;
        clone.style.font = computed.font;
        clone.style.lineHeight = computed.lineHeight;
        clone.style.padding = computed.padding;
        clone.style.border = computed.border;
        document.body.appendChild(clone);
        max = Math.max(max, clone.getBoundingClientRect().width);
        clone.remove();
      }
      return max;
    });

    for (const [column, columnCells] of columns.entries()) {
      const intrinsic = intrinsicWidths[column] ?? 0;
      if (intrinsic <= 0) continue;
      const minimum = Math.ceil(Math.min(intrinsic, CONTENT_AWARE_TABLE_FLOOR_PX));
      for (const cell of columnCells) {
        cell.style.setProperty("--md-table-column-min-width", `${minimum}px`);
      }
    }

    return () => {
      for (const cell of cells) {
        cell.style.removeProperty("--md-table-column-min-width");
      }
    };
  }, [measurementKey]);

  return (
    <table ref={tableRef} data-md-table-sizing="content-aware" {...srcLine}>
      {children}
    </table>
  );
}

type SrcLineAttr = { "data-src-line"?: string };

/** Parse the markdown source into an array of block-level React nodes.
 * `srcBase`: the source line number of `source`'s first line, when blocks are
 * to carry their source lines. */
function renderBlocks(
  source: string,
  breaks = false,
  resolveImageSrc?: (src: string) => string,
  opts?: InlineOpts,
  depth = 0,
  srcBase?: number
): ReactNode[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const src = (from: number, to = from): SrcLineAttr =>
    srcBase === undefined
      ? {}
      : {
          "data-src-line":
            to > from ? `${srcBase + from}-${srcBase + to}` : `${srcBase + from}`,
        };
  const inner = (at: number) => (srcBase === undefined ? undefined : srcBase + at);
  if (depth >= MAX_BLOCK_DEPTH) {
    // Bottom of the well: no further recursion, no exception, no markdown
    // interpretation — just the raw remainder as text.
    return [<p key={0} {...src(0, lines.length - 1)}>{source}</p>];
  }
  const blocks: ReactNode[] = [];
  let i = 0;
  let key = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line → block separator.
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Block-level image (`![alt](src)` alone on a line) — only when a resolver
    // is wired AND the src is safe; otherwise it falls through as prose (the
    // literal-text default keeps every non-guide call site unchanged).
    if (resolveImageSrc) {
      const img = IMG_BLOCK_RE.exec(line.trim());
      if (img && SAFE_IMG_SRC_RE.test(img[2].trim())) {
        blocks.push(
          <img
            key={key++}
            src={resolveImageSrc(img[2].trim())}
            alt={img[1]}
            style={{ maxWidth: "100%" }}
            {...src(i)}
          />
        );
        i++;
        continue;
      }
    }

    // Fenced code block — ``` … ``` (language after the fence is ignored).
    if (FENCE_RE.test(line.trimStart())) {
      const body: string[] = [];
      const fence = i;
      i++;
      while (i < lines.length && !FENCE_RE.test(lines[i].trimStart())) {
        body.push(lines[i]);
        i++;
      }
      i++; // consume the closing fence (a missing one just ends at EOF)
      blocks.push(
        <pre key={key++} {...(body.length > 0 ? src(fence + 1, fence + body.length) : src(fence))}>
          <code>{dedent(body).join("\n")}</code>
        </pre>
      );
      continue;
    }

    // Thematic break (`---`). Tested AFTER the fence branch so a "---" inside
    // a code block is still code, and it can never steal a table delimiter row
    // (those carry a "|", which HR_RE does not allow).
    if (HR_RE.test(line.trim())) {
      blocks.push(<hr key={key++} />);
      i++;
      continue;
    }

    // Heading (# through ######).
    const heading = HEADING_RE.exec(line);
    if (heading) {
      const level = heading[1].length;
      const content = renderInline(heading[2], opts);
      // Indexed, NOT an if/else chain ending in `else → h3`. That chain is how
      // this renderer would silently DOWNGRADE a level it does not know: T-2bb4
      // widened the regex from #{1,3}, and had the tail stayed an `else`, every
      // #### would have become an h3 — the same heading as ###, with nothing on
      // screen saying so. A lookup that is wrong is wrong loudly (undefined
      // element), which is the failure direction to prefer here.
      const Tag = (["h1", "h2", "h3", "h4", "h5", "h6"] as const)[level - 1];
      blocks.push(<Tag key={key++} {...src(i)}>{content}</Tag>);
      i++;
      continue;
    }

    // List (ordered or unordered) — the first marker at this level fixes the
    // list type. Each item absorbs its indented continuation (sub-lists, code,
    // prose), rendered nested; blank lines between items stay in the list as
    // long as another same-level marker follows.
    const ordered = OLIST_RE.test(line);
    if (ordered || ULIST_RE.test(line)) {
      const items: ReactNode[] = [];
      const listStart = i;
      let listEnd = i;
      while (i < lines.length) {
        // Skip blank lines; the list continues only if another same-type
        // marker follows at base indent, else it ends here.
        let j = i;
        while (j < lines.length && lines[j].trim() === "") j++;
        if (j >= lines.length) {
          i = j;
          break;
        }
        const cand = lines[j];
        const m =
          indentOf(cand) === 0
            ? ordered
              ? OLIST_RE.exec(cand)
              : ULIST_RE.exec(cand)
            : null;
        if (!m) break;
        i = j + 1;
        const num = ordered ? parseInt(m[1], 10) : 0;
        const head = ordered ? m[2] : m[1];

        // Gather continuation: indented (or blank) lines belonging to this item.
        const cont: string[] = [];
        while (i < lines.length) {
          const c = lines[i];
          if (c.trim() === "") {
            cont.push("");
            i++;
            continue;
          }
          if (indentOf(c) > 0) {
            cont.push(c);
            i++;
            continue;
          }
          break; // back to base indent — next item or list end
        }
        while (cont.length && cont[cont.length - 1] === "") cont.pop();
        const nested =
          cont.length > 0
            ? renderBlocks(
                dedent(cont).join("\n"),
                breaks,
                resolveImageSrc,
                opts,
                depth + 1,
                inner(j + 1)
              )
            : [];
        listEnd = j + cont.length;

        items.push(
          <li key={items.length} value={ordered ? num : undefined} {...src(j, j + cont.length)}>
            {renderInline(head, opts)}
            {nested.length > 0 ? nested : null}
          </li>
        );
      }
      blocks.push(
        ordered ? (
          <ol key={key++} {...src(listStart, listEnd)}>{items}</ol>
        ) : (
          <ul key={key++} {...src(listStart, listEnd)}>{items}</ul>
        )
      );
      continue;
    }

    // GFM table (T-bc3e) — header row + delimiter row + data rows. The rows
    // are consumed as WHOLE lines here (never through renderParagraph), so
    // chat's `breaks` mode cannot inject <br> into a table. Data rows are
    // normalized to the header's column count (extra cells dropped, missing
    // cells empty — GFM behaviour), and cell content goes through renderInline
    // so bold/code/links work inside cells.
    if (isTableStart(lines, i)) {
      const tableStart = i;
      const headerCells = splitRow(line);
      const aligns = parseDelimiterRow(lines[i + 1])!;
      i += 2;
      const rows: string[][] = [];
      while (
        i < lines.length &&
        lines[i].trim() !== "" &&
        lines[i].includes("|")
      ) {
        const cells = splitRow(lines[i]).slice(0, headerCells.length);
        while (cells.length < headerCells.length) cells.push("");
        rows.push(cells);
        i++;
      }
      const tableChildren = (
        <>
          <thead>
            <tr {...src(tableStart)}>
              {headerCells.map((c, ci) => (
                <th key={ci} style={alignStyle(aligns[ci])}>
                  {renderInline(c, opts)}
                </th>
              ))}
            </tr>
          </thead>
          {rows.length > 0 ? (
            <tbody>
              {rows.map((r, ri) => (
                <tr key={ri} {...src(tableStart + 2 + ri)}>
                  {r.map((c, ci) => (
                    <td key={ci} style={alignStyle(aligns[ci])}>
                      {renderInline(c, opts)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          ) : null}
        </>
      );
      const measurementKey = JSON.stringify([headerCells, rows]);
      blocks.push(
        opts?.tableSizing === "content-aware" ? (
          <ContentAwareTable key={key++} measurementKey={measurementKey} srcLine={src(tableStart, i - 1)}>
            {tableChildren}
          </ContentAwareTable>
        ) : (
          <table key={key++} {...src(tableStart, i - 1)}>{tableChildren}</table>
        )
      );
      continue;
    }

    // Blockquote — consume consecutive "> " lines.
    if (QUOTE_RE.test(line)) {
      const quoteStart = i;
      const quoted: string[] = [];
      while (i < lines.length) {
        const m = QUOTE_RE.exec(lines[i]);
        if (!m) break;
        quoted.push(m[1]);
        i++;
      }
      // GitHub alert syntax (`> [!NOTE]` / `> [!WARNING]` …, T-68f1). The
      // marker line is CONSUMED — never shown as literal "[!NOTE]" noise — and
      // its severity survives as a class on the blockquote, so a stylesheet can
      // render a callout WITHOUT this renderer having to own any label text
      // (no i18n strings, no per-type markup). Surfaces that do not style
      // `.md-alert` simply get a clean blockquote.
      const alert = quoted.length > 0 ? ALERT_RE.exec(quoted[0].trim()) : null;
      if (alert) quoted.shift();
      blocks.push(
        <blockquote
          key={key++}
          {...src(quoteStart, i - 1)}
          className={
            alert
              ? `md-alert md-alert--${alert[1].toLowerCase()}`
              : undefined
          }
        >
          {/* BLOCK-level, not renderInline (fixed after the first real-page
              render of docs/guide/install.md). A blockquote's content is
              markdown in its own right — GitHub alerts in particular wrap
              prose AND fenced code AND lists. The previous
              `renderInline(quoted.join(" "))` flattened all of it onto one
              inline run, so a ```bash fence inside a `> [!WARNING]` rendered
              as bare backticks, the language tag became part of the command,
              and the following paragraph was swallowed into the code run.
              Re-entering renderBlocks (joined with "\n", NOT " ") is what
              makes the quote's inner structure survive; plain one-paragraph
              quotes are unaffected because a paragraph joins its lines with a
              space exactly as before. */}
          {renderBlocks(
            quoted.join("\n"),
            breaks,
            resolveImageSrc,
            opts,
            depth + 1,
            // The alert marker line was shifted off above.
            inner(alert ? quoteStart + 1 : quoteStart)
          )}
        </blockquote>
      );
      continue;
    }

    // Paragraph — consume consecutive plain lines until a blank / block start.
    const para: string[] = [];
    const paraStart = i;
    while (i < lines.length) {
      const l = lines[i];
      if (
        l.trim() === "" ||
        FENCE_RE.test(l.trimStart()) ||
        HEADING_RE.test(l) ||
        ULIST_RE.test(l) ||
        OLIST_RE.test(l) ||
        QUOTE_RE.test(l) ||
        isTableStart(lines, i)
      ) {
        break;
      }
      para.push(l);
      i++;
    }
    blocks.push(
      <p key={key++} {...src(paraStart, i - 1)}>
        {renderParagraph(para, breaks, opts)}
      </p>
    );
  }

  return blocks;
}

/** Render a trusted-but-untyped markdown string as safe React elements. */
export function Markdown({
  source,
  className,
  tableSizing,
  breaks = false,
  resolveImageSrc,
  resolveDocLink,
  stationLinksAsText,
  markSourceLines,
  testId,
}: MarkdownProps) {
  return (
    <div className={className} data-testid={testId}>
      {renderBlocks(
        source,
        breaks,
        resolveImageSrc,
        { resolveDocLink, tableSizing, stationLinksAsText },
        0,
        markSourceLines ? 1 : undefined
      )}
    </div>
  );
}
