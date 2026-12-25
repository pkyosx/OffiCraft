// lib/docComments.ts — the owner's comments on a delivered document: the
// draft kept per attachment in browser storage, the chat message they are sent
// as, and the lookups that find what a comment is on in the rendered document
// again.

import { OWNER_ID } from "./ownerUnread";
import { isSyntheticSender } from "./syntheticSender";
import { WORKER_AUTH_PARAM } from "../channel/channelCredential";

/** Where a selected passage is. All optional: drafts stored before these
 * existed, and passages that could not be placed, carry none.
 * `occurrence`: which match of the excerpt (whitespace ignored, as
 * `locateExcerpt` scans) was selected, 0-based. `line`/`lineEnd`: 1-based raw
 * source lines. `before`/`after`: the rendered text around the passage,
 * whitespace collapsed, at most `CONTEXT_CHARS + 1` characters — a longer side
 * was cut. */
export type PassagePlace = {
  occurrence?: number;
  line?: number;
  lineEnd?: number;
  before?: string;
  after?: string;
};

/** A comment on a passage (`excerpt`; `page` when an HTML page reported it),
 * an image, a place an HTML page marked (`anchorId`/`label`, named by the page)
 * or the whole document. Text comments carry no `kind`, which is also the shape
 * drafts were stored in before images could be commented on. `line`: the 1-based
 * raw source line of an image (kept in the draft; drafts from before it have
 * none) or of a marked place (found when the comments are sent, never kept). */
export type DocComment =
  | ({ id: string; comment: string; kind?: undefined; excerpt: string; page?: true } & PassagePlace)
  | { id: string; comment: string; kind: "image"; alt: string; src: string; line?: number }
  | { id: string; comment: string; kind: "anchor"; anchorId: string; label: string; line?: number }
  | { id: string; comment: string; kind: "document" };

/** What a new comment is about, before it has a comment. */
export type DocCommentAnchor =
  | ({ kind: "text"; excerpt: string; page?: true } & PassagePlace)
  | { kind: "image"; alt: string; src: string; line?: number }
  | { kind: "anchor"; id: string; label: string }
  | { kind: "document" };

/** Who the comments go to, resolved by the surface that opened the document. */
export interface DocCommentRecipient {
  id: string;
  name: string;
  /** Against the live roster (members or live outsource workers); "pending"
   * until that roster has loaded, so nobody is called departed by a miss.
   * "not-member" is a server-stamped sender (system, webhook, schedule). */
  roster: "active" | "left" | "pending" | "not-member";
}

export interface DocCommentTarget {
  /** null ⇒ nobody to send to (e.g. an unassigned task). */
  recipient: DocCommentRecipient | null;
  /** Present when the document is a task artifact. */
  task?: { id: string; taskNo: string; artifactName: string };
  /** The chat message that delivered the document; the comments quote-reply it. */
  replyTo?: string;
}

/** `id` placed on the live roster; null for the owner, who is never sent comments. */
export function docCommentRecipient(
  id: string,
  name: string,
  listed: boolean,
  rosterSettled: boolean,
): DocCommentRecipient | null {
  if (id === "" || id === OWNER_ID) return null;
  const roster = isSyntheticSender(id)
    ? "not-member"
    : listed
      ? "active"
      : rosterSettled
        ? "left"
        : "pending";
  return { id, name, roster };
}

export const DOC_COMMENT_DRAFT_PREFIX = "oc_doc_comments:";

// Private mode and blocked site data make storage throw; a draft that cannot be
// kept still works for as long as the overlay stays open.
export function loadDocCommentDraft(attachmentId: string): DocComment[] {
  try {
    const raw = window.localStorage.getItem(DOC_COMMENT_DRAFT_PREFIX + attachmentId);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isDocComment);
  } catch {
    return [];
  }
}

function isDocComment(value: unknown): value is DocComment {
  if (typeof value !== "object" || value === null) return false;
  const c = value as Record<string, unknown>;
  if (typeof c.id !== "string" || typeof c.comment !== "string") return false;
  const count = (v: unknown, min: number) => v === undefined || (Number.isInteger(v) && (v as number) >= min);
  if (c.kind === "image") return typeof c.alt === "string" && typeof c.src === "string" && count(c.line, 1);
  if (c.kind === "anchor") return typeof c.anchorId === "string" && typeof c.label === "string";
  if (c.kind === "document") return true;
  const text = (v: unknown) => v === undefined || typeof v === "string";
  return (
    c.kind === undefined &&
    typeof c.excerpt === "string" &&
    (c.page === undefined || c.page === true) &&
    count(c.occurrence, 0) &&
    count(c.line, 1) &&
    count(c.lineEnd, 1) &&
    text(c.before) &&
    text(c.after)
  );
}

export function saveDocCommentDraft(attachmentId: string, comments: DocComment[]): void {
  try {
    if (comments.length === 0) {
      window.localStorage.removeItem(DOC_COMMENT_DRAFT_PREFIX + attachmentId);
    } else {
      window.localStorage.setItem(DOC_COMMENT_DRAFT_PREFIX + attachmentId, JSON.stringify(comments));
    }
  } catch {
    /* storage unavailable */
  }
}

function excerptLines(excerpt: string): string[] {
  const lines = excerpt.split(/\r?\n/).map((l) => l.trim());
  const out: string[] = [];
  for (const line of lines) {
    if (line === "" && (out.length === 0 || out[out.length - 1] === "")) continue;
    out.push(line);
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out;
}

function escapeLinkText(text: string): string {
  return text.replace(/[\\[\]`]/g, "\\$&");
}

function escapePageChars(text: string): string {
  return text.replace(/[\\[\]`*_<>]/g, "\\$&").replace(/(https?|mailto):/gi, "$1\\:");
}

// A name an HTML page supplied, shown as written: on one line, and with no
// emphasis, code, link, tag or autolinked URL made out of it.
function escapePageText(text: string): string {
  return escapePageChars(text.replace(/\s+/g, " ").trim());
}

// So a comment line reads as the comment's own text, never as a quoted excerpt
// or another numbered item.
function escapeBlockMarker(line: string): string {
  return line.replace(
    /^(\s*)(#|>|[-*+](?=\s|$)|\d+(?=[.)](?:\s|$))|([-*_=])\3{2}|```|~~~)/,
    (m, indent: string, marker: string) => (/^\d/.test(marker) ? `${m}\\` : `${indent}\\${marker}`),
  );
}

/** The image's file name, short enough for a list row or a link text. */
export function imageShortName(src: string): string {
  const path = src.split(/[?#]/)[0];
  let name = path.slice(path.lastIndexOf("/") + 1);
  try {
    name = decodeURIComponent(name);
  } catch {
    /* keep it encoded */
  }
  if (name === "") name = src;
  return name.length > 32 ? `${name.slice(0, 31)}…` : name;
}

// The renderer ends a link target at a space or a paren.
function linkTarget(src: string): string {
  return src.replace(/[\s()<>]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
}

/** A rendered image's address as the document wrote it: host-less when it is
 * same-origin, and without the `?token=` (or the channel worker's credential
 * marker) the page added to load it — the address goes into a chat message,
 * the owner's credential must not. */
export function imageCommentSrc(rendered: string): string {
  let u: URL;
  try {
    u = new URL(rendered, window.location.origin);
  } catch {
    return rendered;
  }
  if (u.origin !== window.location.origin) return rendered;
  u.searchParams.delete("token");
  u.searchParams.delete(WORKER_AUTH_PARAM);
  return `${u.pathname}${u.search}${u.hash}`;
}

/** The images in `root` an image comment is on. */
export function locateImage(root: ParentNode, src: string): HTMLImageElement[] {
  return [...root.querySelectorAll("img")].filter(
    (img) => imageCommentSrc(img.getAttribute("src") ?? "") === src,
  );
}

function quoteLines(c: DocComment & { kind?: undefined }): string[] {
  // The page's script, not the owner's selection, decides what that text is.
  const line = c.page ? (l: string) => escapeBlockMarker(escapePageText(l)) : (l: string) => l;
  return excerptLines(c.excerpt).map((l) => (l === "" ? "   >" : `   > ${line(l)}`));
}

/** How much text either side of a passage its `Context:` line shows. */
export const CONTEXT_CHARS = 40;

const collapse = (text: string) => text.replace(/\s+/g, " ");

/** `before`/`after` as a draft keeps them; see `PassagePlace`. */
export function contextEnds(before: string, after: string): { before: string; after: string } {
  return {
    before: collapse(before).trimStart().slice(-(CONTEXT_CHARS + 1)),
    after: collapse(after).trimEnd().slice(0, CONTEXT_CHARS + 1),
  };
}

function whereLine(c: DocComment): string | null {
  if (c.kind === "document") return "Where: whole document";
  if (c.kind === "image") {
    const label = c.alt.trim() || imageShortName(c.src);
    const image = `image [${escapeLinkText(label)}](${linkTarget(c.src)})`;
    return `Where: ${c.line === undefined ? "" : `line ${c.line}, `}${image}`;
  }
  if (c.kind === "anchor") {
    // The label is the page's text inside quotes; an unescaped `"` in it would
    // end the quote early and make the rest read as something else.
    const label = escapePageText(c.label).replace(/"/g, '\\"');
    const block = `block "${label}" (#${escapePageText(c.anchorId)})`;
    return `Where: ${c.line === undefined ? "" : `line ${c.line} of the HTML source, `}${block}`;
  }
  if (c.line === undefined) return null;
  const end = c.lineEnd ?? c.line;
  const lines = end > c.line ? `lines ${c.line}–${end}` : `line ${c.line}`;
  return `Where: ${lines}${c.page ? " of the HTML source" : ""}`;
}

function contextLine(c: DocComment): string | null {
  if (c.kind !== undefined || c.before === undefined || c.after === undefined) return null;
  const plain = c.page ? escapePageChars : (t: string) => t;
  const before =
    c.before.length > CONTEXT_CHARS ? `…${c.before.slice(-CONTEXT_CHARS).trimStart()}` : c.before.trimStart();
  const after =
    c.after.length > CONTEXT_CHARS ? `${c.after.slice(0, CONTEXT_CHARS).trimEnd()}…` : c.after.trimEnd();
  return `   Context: ${plain(before)}【${plain(collapse(c.excerpt).trim())}】${plain(after)}`;
}

/** The chat message body. It is read by an AI through get_chat, so its labels
 * are a fixed format rather than UI wording a theme may override. Links are
 * host-less paths so they open on whatever address the reader uses. */
export function formatDocCommentMessage(input: {
  filename: string;
  attachmentId: string;
  task?: DocCommentTarget["task"];
  comments: DocComment[];
}): string {
  const head = [
    `**Document comment**: [${escapeLinkText(input.filename)}](/api/chat/attachment/${input.attachmentId})`,
  ];
  if (input.task) {
    head.push(
      `Task [${input.task.taskNo}](/#tasks/${input.task.id}) artifact "${input.task.artifactName}"`,
    );
  }
  // Each item's body is indented under its marker: the renderer reads a list
  // item's first line inline, so the blockquote has to start on a continuation
  // line to stay a blockquote.
  const items = input.comments.map((c, i) => {
    const where = whereLine(c);
    const context = contextLine(c);
    const commentLines = c.comment.trim().split(/\r?\n/);
    const comment = commentLines.map((l, j) =>
      j === 0 ? `   Comment: ${l}` : l === "" ? "" : `   ${escapeBlockMarker(l)}`,
    );
    if (c.kind !== undefined) return [`${i + 1}. ${where}`, "", ...comment].join("\n");
    const opening = where ? [`${i + 1}. ${where}`, "   Original:"] : [`${i + 1}. Original:`];
    return [...opening, ...quoteLines(c), ...(context ? [context] : []), "", ...comment].join("\n");
  });
  return [head.join("\n"), ...items].join("\n\n");
}

const stripSpace = (text: string) => text.replace(/\s+/g, "");

/** Start indexes of every match of `needle` in `hay`, overlapping ones too. */
function matchStarts(hay: string, needle: string): number[] {
  const starts: number[] = [];
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) starts.push(at);
  return starts;
}

function textBetween(container: Node, from: [Node, number] | null, to: [Node, number] | null): string {
  const doc = container.ownerDocument ?? (container as Document);
  const range = doc.createRange();
  range.selectNodeContents(container);
  if (from) range.setStart(...from);
  if (to) range.setEnd(...to);
  return range.toString();
}

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

// Editors break a line at a lone CR; the renderer and the count above do not,
// so a file with one gets no line rather than a wrong one.
const LONE_CR = /\r(?!\n)/;

/** How the raw lines of a rendered document can be found: Markdown blocks that
 * carry `data-src-line`, or a `<pre>` holding the raw text unchanged. */
export type SourceLines = { kind: "markdown"; source: string } | { kind: "pre" };

function closestBlock(node: Node, root: Node): HTMLElement | null {
  const el = node instanceof Element ? node : node.parentElement;
  const block = el?.closest<HTMLElement>("[data-src-line]") ?? null;
  return block && root.contains(block) ? block : null;
}

function blockLines(block: HTMLElement): [number, number] | null {
  const m = /^(\d+)(?:-(\d+))?$/.exec(block.dataset.srcLine ?? "");
  return m ? [Number(m[1]), Number(m[2] ?? m[1])] : null;
}

const QUOTE_MARKER = /^\s*>/;
const LIST_MARKER = /^\s*(?:[-*]|\d+\.)/;

/** Lines `from`–`to` of the source without what the renderer took off them as
 * structure: a quote's ">" on every line of a blockquote, and a list marker on
 * the first line of a list item. A marker anywhere else is text on screen. */
function sourceAsShown(root: Node, block: HTMLElement, from: number, to: number, source: string): string[] {
  const lines = source.replace(/\r\n/g, "\n").split("\n").slice(from - 1, to);
  const outer: HTMLElement[] = [];
  for (let el: HTMLElement | null = block; el && el !== root; el = el.parentElement) {
    if (el.matches("li[data-src-line], blockquote[data-src-line]")) outer.unshift(el);
  }
  for (const el of [...outer, ...block.querySelectorAll<HTMLElement>("li[data-src-line], blockquote[data-src-line]")]) {
    const span = blockLines(el);
    if (!span) continue;
    const quote = el.tagName === "BLOCKQUOTE";
    for (let n = Math.max(span[0], from); n <= Math.min(quote ? span[1] : span[0], to); n++) {
      lines[n - from] = lines[n - from].replace(quote ? QUOTE_MARKER : LIST_MARKER, "");
    }
  }
  return lines;
}

// A block's rendered text loses its markup, so a passage is mapped to one of
// the block's raw lines only where those lines, whitespace and the markers the
// renderer took off aside, are character for character what the block shows;
// then the k-th match on screen is the k-th in the raw text. Otherwise (inline
// markup, an escape, a link's address) a match in the raw text may be one the
// reader never saw, so the answer is the whole block.
function markdownLines(root: Node, range: Range, needle: string, source: string): [number, number] | null {
  if (LONE_CR.test(source)) return null;
  const first = closestBlock(range.startContainer, root);
  const last = closestBlock(range.endContainer, root);
  const firstLines = first && blockLines(first);
  const lastLines = last && blockLines(last);
  if (!first || !firstLines || !lastLines) return null;
  if (first !== last) return [firstLines[0], lastLines[1]];
  const shown = stripSpace(first.textContent ?? "");
  const k = matchStarts(shown, needle).indexOf(
    stripSpace(textBetween(first, null, [range.startContainer, range.startOffset])).length,
  );
  if (k < 0) return firstLines;
  let chars = "";
  const lineAt: number[] = [];
  sourceAsShown(root, first, firstLines[0], firstLines[1], source).forEach((line, i) => {
    const kept = stripSpace(line);
    chars += kept;
    for (let j = 0; j < kept.length; j++) lineAt.push(firstLines[0] + i);
  });
  if (chars !== shown) return firstLines;
  const at = matchStarts(chars, needle)[k];
  return [lineAt[at], lineAt[at + needle.length - 1]];
}

function preLines(content: Element, range: Range): [number, number] | null {
  const pre = content.matches("pre") ? content : content.querySelector("pre");
  if (!pre || !pre.contains(range.startContainer) || !pre.contains(range.endContainer)) return null;
  const text = pre.textContent ?? "";
  if (LONE_CR.test(text)) return null;
  const start = textBetween(pre, null, [range.startContainer, range.startOffset]).length;
  const end = textBetween(pre, null, [range.endContainer, range.endOffset]).length;
  return [lineOf(text, start), lineOf(text, Math.max(start, end - 1))];
}

/** Where the passage `selected` (a range inside `root`) is, for a new comment.
 * `content` is the document's own element inside `root`, so the context leaves
 * out anything the reader shows around the document. */
export function placeSelection(
  root: Element,
  content: Element,
  selected: Range,
  excerpt: string,
  lines?: SourceLines,
): PassagePlace {
  const needle = stripSpace(excerpt);
  const before = stripSpace(textBetween(root, null, [selected.startContainer, selected.startOffset])).length;
  const occurrence = matchStarts(stripSpace(textBetween(root, null, null)), needle).indexOf(before);
  if (occurrence < 0) return {};
  const range = locateExcerpt(root, excerpt, occurrence);
  if (!range) return {};
  const around = content.contains(range.startContainer) && content.contains(range.endContainer) ? content : root;
  const place: PassagePlace = {
    occurrence,
    ...contextEnds(
      textBetween(around, null, [range.startContainer, range.startOffset]),
      textBetween(around, [range.endContainer, range.endOffset], null),
    ),
  };
  const found =
    lines?.kind === "markdown"
      ? markdownLines(root, range, needle, lines.source)
      : lines?.kind === "pre"
        ? preLines(content, range)
        : null;
  if (found) {
    place.line = found[0];
    if (found[1] > found[0]) place.lineEnd = found[1];
  }
  return place;
}

// The page script reads the text of <body> and leaves out script, style,
// noscript and template; comments and the head never reach it either.
const PAGE_HIDDEN = new Set(["head", "title", "script", "style", "noscript", "template"]);
const TAG_START = /[A-Za-z/!?]/;

const TAG_SPACE = /[\t\n\f\r ]/;

/** Where the tag starting at `from` ends, past its ">", or -1. A quoted
 * attribute value may hold ">", as an SVG data: URI does. A quote opens a value
 * only right after "=" and optional whitespace, as the browser's tokenizer
 * reads it: the "'" of `title=Don't` or `<p a'b>` does not, and taking it for
 * one would swallow the tags after it and their text. */
function tagEnd(raw: string, from: number): number {
  const open = raw[from + 1];
  if (open === "!" || open === "?" || (open === "/" && !/[A-Za-z]/.test(raw[from + 2] ?? ""))) {
    const gt = raw.indexOf(">", from + 2);
    return gt < 0 ? -1 : gt + 1;
  }
  let state: "tag" | "before" | "name" | "after" | "value" | "quoted" | "unquoted" = "tag";
  let quote = "";
  for (let i = open === "/" ? from + 2 : from + 1; i < raw.length; i++) {
    const c = raw[i];
    if (state === "quoted") {
      if (c === quote) state = "before";
      continue;
    }
    if (c === ">") return i + 1;
    const space = TAG_SPACE.test(c);
    switch (state) {
      case "tag":
        if (space || c === "/") state = "before";
        break;
      case "before":
        if (!space && c !== "/") state = "name";
        break;
      case "name":
        if (space) state = "after";
        else if (c === "/") state = "before";
        else if (c === "=") state = "value";
        break;
      case "after":
        if (c === "/") state = "before";
        else if (c === "=") state = "value";
        else if (!space) state = "name";
        break;
      case "value":
        if (c === '"' || c === "'") {
          quote = c;
          state = "quoted";
        } else if (!space) state = "unquoted";
        break;
      case "unquoted":
        if (space) state = "before";
        break;
    }
  }
  return -1;
}

/** Where `<name …>`, which ends at `from`, ends with its closing tag, or -1. A
 * head may end where the body starts. */
function hiddenEnd(raw: string, name: string, from: number): number {
  const close =
    name === "head"
      ? /<\/head(?=[\s/>])|<body(?=[\s/>])/gi
      : name === "template"
        ? /<(\/?)template(?=[\s/>])/gi
        : new RegExp(`</${name}(?=[\\s/>])`, "gi");
  close.lastIndex = from;
  let depth = 1;
  for (let m = close.exec(raw); m; m = close.exec(raw)) {
    if (m[0].startsWith("<body")) return m.index;
    if (name === "template" && m[1] === "") {
      depth++;
      continue;
    }
    if (--depth > 0) continue;
    const gt = raw.indexOf(">", m.index);
    return gt < 0 ? -1 : gt + 1;
  }
  return -1;
}

const ANCHOR_ATTR = /data-oc-anchor/i;

/** The text the page shows, whitespace left out, and the index in `raw` of
 * each of its characters (a character written as an entity is at its "&"),
 * with the `data-oc-anchor` value of every start tag outside comments and
 * hidden elements and the index of its "<"; null when `raw` holds a comment,
 * tag or hidden element that never closes. One pass over `raw`, no
 * backtracking: a page may carry megabytes of data: URI images, all of it
 * inside tags. */
function pageText(
  raw: string,
): { text: string; at: number[]; anchors: { id: string; at: number }[] } | null {
  const chars: string[] = [];
  const at: number[] = [];
  const anchors: { id: string; at: number }[] = [];
  // The browser's own parser reads the attribute, entities and quoting
  // included, so the id is the one the page's script reads. Template content
  // is inert: nothing in the tag loads or runs.
  const tagParser = document.createElement("template");
  const anchorOf = (tag: string) => {
    tagParser.innerHTML = tag;
    return tagParser.content.firstElementChild?.getAttribute("data-oc-anchor") ?? null;
  };
  const tagName = /[A-Za-z][A-Za-z0-9-]*/y;
  const charRef = /&(?:#[xX][0-9A-Fa-f]*|#[0-9]*|[A-Za-z0-9]*);?/y;
  const keep = (c: string, i: number) => {
    if (/\s/.test(c)) return;
    chars.push(c);
    at.push(i);
  };
  // The browser's own decoder, so an entity reads as the page shows it, one
  // it does not know included.
  const decoder = document.createElement("textarea");
  const refs = new Map<string, string>();
  const decode = (ref: string) => {
    let shown = refs.get(ref);
    if (shown === undefined) {
      decoder.innerHTML = ref;
      shown = decoder.value;
      refs.set(ref, shown);
    }
    return shown;
  };
  for (let i = 0; i < raw.length; ) {
    if (raw[i] === "&") {
      charRef.lastIndex = i;
      const ref = charRef.exec(raw)![0];
      const shown = ref === "&" ? ref : decode(ref);
      for (let k = 0; k < shown.length; k++) keep(shown[k], i);
      i += ref.length;
    } else if (raw[i] !== "<" || !TAG_START.test(raw[i + 1] ?? "")) {
      keep(raw[i], i);
      i++;
    } else if (raw.startsWith("<!--", i)) {
      const close = raw.indexOf("-->", i + 4);
      if (close < 0) return null;
      i = close + 3;
    } else {
      let end = tagEnd(raw, i);
      if (end < 0) return null;
      tagName.lastIndex = i + 1;
      const name = tagName.exec(raw)?.[0].toLowerCase();
      if (name !== undefined) {
        const tag = raw.slice(i, end);
        const id = ANCHOR_ATTR.test(tag) ? anchorOf(tag) : null;
        if (id !== null) anchors.push({ id, at: i });
      }
      if (name !== undefined && PAGE_HIDDEN.has(name)) {
        end = hiddenEnd(raw, name, end);
        if (end < 0) return null;
      }
      i = end;
    }
  }
  return { text: chars.join(""), at, anchors };
}

type SourceLine = { line: number; lineEnd?: number };

/** Reads an HTML page's raw source once, for every comment of one send.
 *
 * `passage`: for a passage the page reported selected, the lines that hold it,
 * or null unless exactly one place in the text the source shows (see
 * `pageText`) holds it with, about 12 characters deep, the text the page
 * reported on either side; a side the page reported empty must be the start or
 * the end of that text. The selected text may be split by tags or written with
 * entities. Text the page's own script adds, removes or changes is not in the
 * source, so where it removed a copy of the passage with the same text around
 * it, that copy's line may be the one named.
 *
 * `anchor`: the line of the start tag whose `data-oc-anchor` is `id`, or null
 * unless exactly one start tag outside comments and hidden elements carries
 * it, and the browser's own parser, reading the whole source, also finds
 * exactly one such element (noscript content included) — one the page's
 * script added is not in the source, of two the page shows either may be the
 * one clicked, and where the scan and the browser disagree the scan may have
 * picked the wrong one. */
export function htmlSourceLines(raw: string): {
  passage: (excerpt: string, around: { before: string; after: string }) => SourceLine | null;
  anchor: (id: string) => number | null;
} {
  const page = LONE_CR.test(raw) ? null : pageText(raw);
  let parsed: Document | undefined;
  const anchor = (id: string) => {
    const tags = page?.anchors.filter((a) => a.id === id) ?? [];
    if (tags.length !== 1) return null;
    // A DOMParser document runs no script and loads nothing. It parses with
    // scripting off, so noscript content becomes elements the page never has
    // (and may move out of the noscript): a copy there means no line.
    parsed ??= new DOMParser().parseFromString(raw, "text/html");
    const parsedTags = [...parsed.querySelectorAll("[data-oc-anchor]")].filter(
      (el) => el.getAttribute("data-oc-anchor") === id,
    );
    return parsedTags.length === 1 ? lineOf(raw, tags[0].at) : null;
  };
  const passage = (excerpt: string, around: { before: string; after: string }) => {
    const needle = stripSpace(excerpt);
    if (!page || needle === "") return null;
    const tail = stripSpace(around.before).slice(-12);
    const lead = stripSpace(around.after).slice(0, 12);
    const hits = matchStarts(page.text, needle).filter((start) => {
      const end = start + needle.length;
      return (
        (tail === "" ? start === 0 : start >= tail.length && page.text.startsWith(tail, start - tail.length)) &&
        (lead === "" ? end === page.text.length : page.text.startsWith(lead, end))
      );
    });
    if (hits.length !== 1) return null;
    const line = lineOf(raw, page.at[hits[0]]);
    const lineEnd = lineOf(raw, page.at[hits[0] + needle.length - 1]);
    return lineEnd > line ? { line, lineEnd } : { line };
  };
  return { passage, anchor };
}

/** A Range over occurrence `occurrence` of `excerpt` in `root`'s text — the
 * first when that one is no longer there — or null. Whitespace is ignored on
 * both sides: a selection's text carries line breaks between blocks that the
 * DOM's text nodes do not. */
export function locateExcerpt(root: Node, excerpt: string, occurrence = 0): Range | null {
  const needle = excerpt.replace(/\s+/g, "");
  if (needle === "") return null;
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const chars: string[] = [];
  const at: { node: Text; offset: number }[] = [];
  for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
    const text = n as Text;
    const data = text.data;
    for (let i = 0; i < data.length; i++) {
      if (/\s/.test(data[i])) continue;
      chars.push(data[i]);
      at.push({ node: text, offset: i });
    }
  }
  const starts = matchStarts(chars.join(""), needle);
  const index = starts[occurrence] ?? starts[0];
  if (index === undefined) return null;
  const start = at[index];
  const end = at[index + needle.length - 1];
  const range = doc.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(end.node, end.offset + 1);
  return range;
}
