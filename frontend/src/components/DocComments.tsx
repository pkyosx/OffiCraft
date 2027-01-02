// components/DocComments.tsx — comment mode of the document preview: select
// text (or tap an image) in the rendered document, or select text or pick a
// place an HTML page marked, attach a comment to it, and send every comment to
// the AI as one chat message.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import { useI18n } from "../i18n";
import { api } from "../api";
import { useIsMobile } from "../hooks/useIsMobile";
import { enterShouldSend } from "../lib/composerKeys";
import {
  contextEnds,
  formatDocCommentMessage,
  htmlSourceLines,
  imageCommentSrc,
  imageShortName,
  loadDocCommentDraft,
  locateExcerpt,
  locateImage,
  placeSelection,
  saveDocCommentDraft,
} from "../lib/docComments";
import { postToFrame, useFrameMessages } from "../lib/docCommentFrame";
import type { FrameRect } from "../lib/docCommentFrame";
import { placeUnderSelection, rangeInside } from "../lib/selectionFloat";
import type { DocComment, DocCommentAnchor, DocCommentTarget, SourceLines } from "../lib/docComments";
import "./doc-comments.css";
import { ChatBubbleIcon, ChevronRightIcon, PencilIcon, SendIcon, TrashIcon } from "./icons";

const HIGHLIGHT_NAME = "oc-doc-comment";
const FOCUS_HIGHLIGHT_NAME = "oc-doc-comment-focus";
const IMAGE_MARK = "data-doc-comment";
const IMAGE_FOCUS_MARK = "data-doc-comment-focus";
const FLASH_MS = 1500;
/** Matches `.doc-comments__bubble`'s size in doc-comments.css. */
const BUBBLE_SIZE = 22;
const BUBBLE_NAME_CHARS = 20;

type HighlightRegistry = { set(name: string, h: unknown): void; delete(name: string): void };
type HighlightCtor = new (...ranges: Range[]) => { priority?: number };

function highlightApi(): { registry: HighlightRegistry; Highlight: HighlightCtor } | null {
  const registry = (globalThis.CSS as { highlights?: HighlightRegistry } | undefined)?.highlights;
  const Highlight = (globalThis as { Highlight?: HighlightCtor }).Highlight;
  return registry && Highlight ? { registry, Highlight } : null;
}

function newCommentId(): string {
  return `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

/** `bounds`: the box the 加註解 float must stay inside. `range`: the selected
 * passage in the document, for placing it once it is commented on. */
type Pick = { anchor: DocCommentAnchor; rect: DOMRect; bounds?: DOMRect; range?: Range };

type Located = Range | HTMLImageElement;

/** One bubble: the comments on one passage or one image, in list order. */
type Bubble = { ids: string[]; at: Located };

type Spot = { top: number; left?: number };

function sameRange(a: Range, b: Range): boolean {
  return (
    a.compareBoundaryPoints(Range.START_TO_START, b) === 0 &&
    a.compareBoundaryPoints(Range.END_TO_END, b) === 0
  );
}

function groupBubbles(comments: DocComment[], located: Map<string, Located>): Bubble[] {
  const bubbles: Bubble[] = [];
  for (const c of comments) {
    const at = located.get(c.id);
    if (!at) continue;
    const same = bubbles.find((b) =>
      at instanceof Range ? b.at instanceof Range && sameRange(b.at, at) : b.at === at,
    );
    if (same) same.ids.push(c.id);
    else bubbles.push({ ids: [c.id], at });
  }
  return bubbles;
}

/** The last line box of a passage: a selection's range can end on an empty box
 * at the start of the next block. Null where the engine has no range geometry. */
function lastLineRect(range: Range): DOMRect | null {
  if (typeof range.getClientRects !== "function") return null;
  return [...range.getClientRects()].reverse().find((r) => r.width > 0) ?? range.getBoundingClientRect();
}

/** Bubble positions inside `root`, the scroll container that holds them. Text
 * bubbles sit in the right gutter on the passage's last line, nudged down
 * where two would overlap; image bubbles sit on the image's top-right corner. */
function measureSpots(root: HTMLElement, bubbles: Bubble[]): (Spot | null)[] {
  const box = root.getBoundingClientRect();
  const toTop = (y: number) => y - box.top + root.scrollTop;
  const spots: (Spot | null)[] = bubbles.map(({ at }) => {
    if (at instanceof Range) {
      const line = lastLineRect(at);
      return line ? { top: toTop(line.top + (line.height - BUBBLE_SIZE) / 2) } : null;
    }
    const img = at.getBoundingClientRect();
    const right = img.right - box.left + root.scrollLeft;
    return {
      top: toTop(img.top) + 4,
      left: Math.max(0, Math.min(right - BUBBLE_SIZE - 4, root.clientWidth - BUBBLE_SIZE - 4)),
    };
  });
  // Bubbles come in list order, which is the order comments were added; the
  // nudge has to walk them top to bottom.
  const textSpots = bubbles
    .map((b, i) => (b.at instanceof Range ? spots[i] : null))
    .filter((spot): spot is Spot => spot !== null)
    .sort((a, b) => a.top - b.top);
  let lastTextBottom = -Infinity;
  for (const spot of textSpots) {
    spot.top = Math.max(spot.top, lastTextBottom + 2);
    lastTextBottom = spot.top + BUBBLE_SIZE;
  }
  return spots;
}

/** Re-measures bubble positions on window resize and whenever the document's
 * box or its content reflows. */
function useBubbleSpots(root: HTMLElement | null, bubbles: Bubble[]): (Spot | null)[] {
  const [spots, setSpots] = useState<(Spot | null)[]>([]);
  useLayoutEffect(() => {
    if (!root || bubbles.length === 0) {
      setSpots([]);
      return;
    }
    const measure = () => setSpots(measureSpots(root, bubbles));
    measure();
    window.addEventListener("resize", measure);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    if (observer) {
      observer.observe(root);
      for (const child of root.children) {
        if (!child.classList.contains("doc-comments__bubbles")) observer.observe(child);
      }
    }
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [root, bubbles]);
  return spots;
}

/** Reads the selection inside `docRef` and offers 加註解 next to it. */
function useDocSelection(docRef: RefObject<HTMLElement | null>, active: boolean) {
  const [selection, setSelection] = useState<Pick | null>(null);
  useEffect(() => {
    if (!active) {
      setSelection(null);
      return;
    }
    const read = () => {
      const sel = document.getSelection();
      const root = docRef.current;
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !root) {
        setSelection(null);
        return;
      }
      const inside = rangeInside(sel.getRangeAt(0), root);
      const excerpt = sel.toString().trim();
      if (excerpt === "" || !inside) {
        setSelection(null);
        return;
      }
      setSelection({ anchor: { kind: "text", excerpt }, rect: inside.getBoundingClientRect(), range: inside });
    };
    document.addEventListener("selectionchange", read);
    document.addEventListener("mouseup", read);
    document.addEventListener("keyup", read);
    return () => {
      document.removeEventListener("selectionchange", read);
      document.removeEventListener("mouseup", read);
      document.removeEventListener("keyup", read);
    };
  }, [docRef, active]);
  return [selection, () => setSelection(null)] as const;
}

/** The image last clicked (tapped) inside `docRef`. The listener sits on the
 * document root rather than `document`: iOS does not deliver a tap on a plain
 * image to a listener on `document`. */
function useDocImagePick(docRef: RefObject<HTMLElement | null>, active: boolean) {
  const [pick, setPick] = useState<Pick | null>(null);
  useEffect(() => {
    const root = docRef.current;
    if (!active || !root) {
      setPick(null);
      return;
    }
    const onClick = (e: MouseEvent) => {
      const img = e.target instanceof Element ? e.target.closest("img") : null;
      const src = img?.getAttribute("src");
      if (!img || !src) {
        setPick(null);
        return;
      }
      // A Markdown image is a block of its own, one source line, which the
      // renderer marks when the document's lines are marked.
      const line = /^\d+$/.test(img.dataset.srcLine ?? "") ? Number(img.dataset.srcLine) : undefined;
      const anchor: DocCommentAnchor = { kind: "image", alt: img.getAttribute("alt") ?? "", src: imageCommentSrc(src) };
      setPick({ anchor: line === undefined ? anchor : { ...anchor, line }, rect: img.getBoundingClientRect() });
    };
    root.addEventListener("click", onClick);
    return () => root.removeEventListener("click", onClick);
  }, [docRef, active]);
  return [pick, () => setPick(null)] as const;
}

function frameRectOnScreen(frame: DOMRect, rect: FrameRect): DOMRect {
  return new DOMRect(frame.left + rect.left, frame.top + rect.top, rect.width, rect.height);
}

function clampInto(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, max));
}

type Composing = { id: string; anchor: DocCommentAnchor; text: string };
type Editing = { id: string; text: string };

/** `comments` with whatever is still in the open boxes saved into it. An empty
 * box changes nothing. */
function withOpenBoxes(
  comments: DocComment[],
  composing: Composing | null,
  editing: Editing | null,
): DocComment[] {
  const edited = editing?.text.trim();
  const list = edited
    ? comments.map((c) => (c.id === editing?.id ? { ...c, comment: edited } : c))
    : comments;
  const composed = composing?.text.trim();
  return composing && composed ? [...list, newComment(composing.id, composing.anchor, composed)] : list;
}

function newComment(id: string, anchor: DocCommentAnchor, comment: string): DocComment {
  switch (anchor.kind) {
    case "image":
      return anchor.line === undefined
        ? { id, kind: "image", alt: anchor.alt, src: anchor.src, comment }
        : { id, kind: "image", alt: anchor.alt, src: anchor.src, line: anchor.line, comment };
    case "anchor":
      return { id, kind: "anchor", anchorId: anchor.id, label: anchor.label, comment };
    case "document":
      return { id, kind: "document", comment };
    case "text":
      return { ...anchor, kind: undefined, id, comment };
  }
}

/** A bubble's name has to tell its passage apart from the other bubbles'. */
function bubbleExcerpt(c: DocComment, imageExcerpt: (name: string) => string): string {
  const text =
    c.kind === "image"
      ? imageExcerpt(c.alt.trim() || imageShortName(c.src))
      : c.kind === undefined
        ? c.excerpt.replace(/\s+/g, " ").trim()
        : "";
  return text.length > BUBBLE_NAME_CHARS ? `${text.slice(0, BUBBLE_NAME_CHARS)}…` : text;
}

function anchorOf(c: DocComment): DocCommentAnchor {
  switch (c.kind) {
    case "image":
      return { kind: "image", alt: c.alt, src: c.src };
    case "anchor":
      return { kind: "anchor", id: c.anchorId, label: c.label };
    case "document":
      return { kind: "document" };
    case undefined:
      return c.page ? { kind: "text", excerpt: c.excerpt, page: true } : { kind: "text", excerpt: c.excerpt };
  }
}

export function DocCommentPanel({
  attachmentId,
  filename,
  target,
  docRef,
  docReady,
  imagePickable,
  frameRef,
  frameReady = 0,
  sourceLines,
  loadSource,
  onSent,
}: {
  attachmentId: string;
  filename: string;
  target: DocCommentTarget;
  /** The rendered document the excerpts are selected from and highlighted in. */
  docRef: RefObject<HTMLElement | null>;
  docReady: boolean;
  /** Whether the body can show images, i.e. whether a click on one is a pick. */
  imagePickable: boolean;
  /** The iframe an HTML document is shown in. Its page is another origin, so
   * nothing here can select, locate or mark inside it: comments come from the
   * selections and places the page itself reports. */
  frameRef?: RefObject<HTMLIFrameElement | null>;
  /** Counts the page's `ready` messages; 0 ⇒ the page never said it takes picks. */
  frameReady?: number;
  /** How a selected passage's raw source lines are found; absent ⇒ they are not. */
  sourceLines?: SourceLines;
  /** Reads the HTML page's raw source, to find the lines a page selection is on. */
  loadSource?: () => Promise<string>;
  onSent: () => void;
}) {
  const { t } = useI18n();
  const tc = t.chat.mdPreview.comments;
  const [comments, setComments] = useState<DocComment[]>(() => loadDocCommentDraft(attachmentId));
  const [composing, setComposing] = useState<Composing | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [unlocated, setUnlocated] = useState<Set<string>>(new Set());
  const framed = frameRef !== undefined;
  const [selection, clearSelection] = useDocSelection(docRef, docReady && !framed);
  const [imagePick, clearImagePick] = useDocImagePick(docRef, docReady && imagePickable && !framed);
  const [frameSelection, setFrameSelection] = useState<Pick | null>(null);
  const pick = selection ?? imagePick ?? frameSelection;
  const floatRef = useRef<HTMLButtonElement>(null);
  const composeRef = useRef<HTMLTextAreaElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [located, setLocated] = useState<Map<string, Located>>(new Map());
  const [bubbleHost, setBubbleHost] = useState<HTMLElement | null>(null);
  const spots = useBubbleSpots(bubbleHost, bubbles);
  const [flashId, setFlashId] = useState<{ id: string } | null>(null);
  const [focused, setFocused] = useState<{ at: Located } | null>(null);
  const listId = useId();

  function commit(next: DocComment[]) {
    setComments(next);
    saveDocCommentDraft(attachmentId, next);
  }

  function saveOpenBoxes(): DocComment[] {
    const next = withOpenBoxes(comments, composing, editing);
    if (next !== comments) commit(next);
    setComposing(null);
    setEditing(null);
    return next;
  }

  const openBoxes = useRef({ composing, editing });
  useEffect(() => {
    openBoxes.current = { composing, editing };
  });
  useEffect(
    () => () => {
      const { composing, editing } = openBoxes.current;
      if (!composing && !editing) return;
      // Read back from the store: a send that just finished took its comments out of it.
      saveDocCommentDraft(
        attachmentId,
        withOpenBoxes(loadDocCommentDraft(attachmentId), composing, editing),
      );
    },
    [attachmentId],
  );

  const halfWritten =
    (composing !== null && composing.text.trim() !== "") ||
    (editing !== null && editing.text !== comments.find((c) => c.id === editing.id)?.comment);

  const noFrame = useRef<HTMLIFrameElement | null>(null);
  const frame = frameRef ?? noFrame;
  useFrameMessages(frame, framed, (message) => {
    if (message.type === "select") {
      const box = frame.current?.getBoundingClientRect();
      setFrameSelection(
        message.selection && box && frameReady > 0
          ? {
              anchor: {
                kind: "text",
                excerpt: message.selection.text,
                page: true,
                ...(message.selection.around &&
                  contextEnds(message.selection.around.before, message.selection.around.after)),
              },
              rect: frameRectOnScreen(box, message.selection.rect),
              bounds: box,
            }
          : null,
      );
      return;
    }
    // The page can send picks on its own; one must not take the box the owner is
    // typing or dictating into.
    if (message.type !== "pick" || halfWritten) return;
    openComposeBox({ kind: "anchor", ...message.anchor });
  });

  useEffect(() => setFrameSelection(null), [frameReady]);

  useEffect(() => {
    if (frameReady === 0) return;
    const el = frame.current;
    postToFrame(el, { type: "mode", on: true });
    return () => postToFrame(el, { type: "mode", on: false });
  }, [frame, frameReady]);

  useEffect(() => {
    if (frameReady === 0) return;
    const ids = [...new Set(comments.flatMap((c) => (c.kind === "anchor" ? [c.anchorId] : [])))];
    postToFrame(frame.current, { type: "commented", ids });
  }, [frame, frameReady, comments]);

  useEffect(() => {
    const root = docRef.current;
    if (!docReady || !root || framed) return;
    const ranges: Range[] = [];
    const images: HTMLImageElement[] = [];
    const missing = new Set<string>();
    const at = new Map<string, Located>();
    for (const c of comments) {
      if (c.kind === "anchor" || c.kind === "document") continue;
      if (c.kind === "image") {
        const found = locateImage(root, c.src);
        if (found.length > 0) {
          images.push(...found);
          at.set(c.id, found[0]);
        } else missing.add(c.id);
        continue;
      }
      const range = locateExcerpt(root, c.excerpt, c.occurrence);
      if (range) {
        ranges.push(range);
        at.set(c.id, range);
      } else missing.add(c.id);
    }
    setUnlocated(missing);
    setLocated(at);
    setBubbles(groupBubbles(comments, at));
    setBubbleHost(root);
    // An attribute React does not render, so reconciling the <img> leaves it be.
    for (const img of images) img.setAttribute(IMAGE_MARK, "");
    const hl = highlightApi();
    if (hl) hl.registry.set(HIGHLIGHT_NAME, new hl.Highlight(...ranges));
    return () => {
      for (const img of images) img.removeAttribute(IMAGE_MARK);
      hl?.registry.delete(HIGHLIGHT_NAME);
    };
  }, [comments, docReady, docRef, framed]);

  useEffect(() => {
    if (!flashId) return;
    const items = listRef.current?.querySelectorAll<HTMLElement>("[data-comment-id]") ?? [];
    const item = [...items].find((el) => el.dataset.commentId === flashId.id);
    item?.querySelector<HTMLElement>(".doc-comments__goto")?.focus({ preventScroll: true });
    item?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    const timer = window.setTimeout(() => setFlashId(null), FLASH_MS);
    return () => window.clearTimeout(timer);
  }, [flashId]);

  useEffect(() => {
    if (!focused) return;
    const { at } = focused;
    const hl = highlightApi();
    if (at instanceof Range) {
      at.startContainer.parentElement?.scrollIntoView?.({ block: "center", behavior: "smooth" });
      if (hl) {
        const h = new hl.Highlight(at);
        h.priority = 1;
        hl.registry.set(FOCUS_HIGHLIGHT_NAME, h);
      }
    } else {
      at.scrollIntoView?.({ block: "center", behavior: "smooth" });
      at.setAttribute(IMAGE_FOCUS_MARK, "");
    }
    const timer = window.setTimeout(() => setFocused(null), FLASH_MS);
    return () => {
      window.clearTimeout(timer);
      if (at instanceof Range) hl?.registry.delete(FOCUS_HIGHLIGHT_NAME);
      else at.removeAttribute(IMAGE_FOCUS_MARK);
    };
  }, [focused]);

  const showComment = useCallback((id: string) => {
    setCollapsed(false);
    setFlashId({ id });
  }, []);

  function showInDocument(c: DocComment) {
    if (c.kind === "anchor") {
      postToFrame(frame.current, { type: "focus", id: c.anchorId });
      return;
    }
    const at = located.get(c.id);
    if (at) setFocused({ at });
  }

  const showable = (c: DocComment) =>
    c.kind === "anchor" ? framed && frameReady > 0 : located.has(c.id);

  useLayoutEffect(() => {
    const el = floatRef.current;
    if (!el || !pick) return;
    const size = { width: el.offsetWidth, height: el.offsetHeight };
    let { left, top } = placeUnderSelection(pick.rect, size);
    if (pick.bounds) {
      // offsetWidth/Height round the box; whole-pixel positions against its real
      // size keep a fractional edge from poking past the frame.
      const real = el.getBoundingClientRect();
      const { left: minX, top: minY, right, bottom } = pick.bounds;
      left = clampInto(left, Math.ceil(minX), Math.floor(right - real.width));
      top = clampInto(top, Math.ceil(minY), Math.floor(bottom - real.height));
    }
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  }, [pick]);

  function placed(p: Pick | null): DocCommentAnchor | undefined {
    const root = docRef.current;
    if (!p || p.anchor.kind !== "text" || p.anchor.page || !p.range || !root) return p?.anchor;
    const content = root.querySelector(".md-preview__md, pre.md-preview__text") ?? root;
    return { ...p.anchor, ...placeSelection(root, content, p.range, p.anchor.excerpt, sourceLines) };
  }

  function startComposing(anchor: DocCommentAnchor | undefined = placed(pick)) {
    if (!anchor) return;
    document.getSelection()?.removeAllRanges();
    clearSelection();
    clearImagePick();
    setFrameSelection(null);
    openComposeBox(anchor);
  }

  function openComposeBox(anchor: DocCommentAnchor) {
    // Committed before the focus, and still inside the tap, so iOS raises the keyboard.
    flushSync(() => {
      saveOpenBoxes();
      setCollapsed(false);
      setComposing({ id: newCommentId(), anchor, text: "" });
    });
    composeRef.current?.focus();
  }

  function startEditing(c: DocComment) {
    saveOpenBoxes();
    setEditing({ id: c.id, text: c.comment });
  }

  function saveComposing() {
    if (!composing || composing.text.trim() === "") return;
    commit(withOpenBoxes(comments, composing, null));
    setComposing(null);
  }

  function saveEditing() {
    if (!editing || editing.text.trim() === "") return;
    commit(withOpenBoxes(comments, null, editing));
    setEditing(null);
  }

  const recipient = target.recipient;
  const blockedReason =
    recipient === null
      ? tc.recipientUnknown
      : recipient.roster === "left"
        ? tc.recipientGone
        : recipient.roster === "not-member"
          ? tc.recipientNotMember
          : null;
  const canSend =
    blockedReason === null &&
    recipient?.roster === "active" &&
    (comments.length > 0 || (composing !== null && composing.text.trim() !== "")) &&
    !sending;

  async function withPageLines(list: DocComment[]): Promise<DocComment[]> {
    const placeable = (c: DocComment) =>
      c.kind === "anchor" ||
      (c.kind === undefined && c.page === true && c.before !== undefined && c.after !== undefined);
    if (!loadSource || !list.some(placeable)) return list;
    let raw: string;
    try {
      raw = await loadSource();
    } catch (e) {
      console.warn("DocCommentPanel: page source not read", e);
      return list;
    }
    let locate: ReturnType<typeof htmlSourceLines>;
    try {
      locate = htmlSourceLines(raw);
    } catch (e) {
      console.warn("DocCommentPanel: page source not scanned", e);
      return list;
    }
    return list.map((c) => {
      if (!placeable(c)) return c;
      try {
        if (c.kind === "anchor") {
          const line = locate.anchor(c.anchorId);
          return line === null ? c : { ...c, line };
        }
        if (c.kind !== undefined) return c;
        const at = locate.passage(c.excerpt, { before: c.before!, after: c.after! });
        return at ? { ...c, ...at } : c;
      } catch (e) {
        console.warn("DocCommentPanel: line in page source not found", e);
        return c;
      }
    });
  }

  async function send() {
    if (!canSend || recipient === null) return;
    setSending(true);
    setSendError(null);
    const outgoing = saveOpenBoxes();
    try {
      const body = formatDocCommentMessage({
        filename,
        attachmentId,
        task: target.task,
        comments: await withPageLines(outgoing),
      });
      await api.postChat(
        target.replyTo ? { to: recipient.id, body, replyTo: target.replyTo } : { to: recipient.id, body },
      );
      const sent = new Set(outgoing.map((c) => c.id));
      saveDocCommentDraft(
        attachmentId,
        loadDocCommentDraft(attachmentId).filter((c) => !sent.has(c.id)),
      );
      onSent();
    } catch (e) {
      console.warn("DocCommentPanel: send failed", e);
      setSendError(e instanceof Error && e.message ? `${tc.sendFailed}（${e.message}）` : tc.sendFailed);
      setSending(false);
    }
  }

  return (
    <aside
      className={"doc-comments" + (collapsed ? " doc-comments--collapsed" : "")}
      aria-label={tc.panelTitle}
    >
      <div className="doc-comments__head">
        {tc.panelTitle}
        <button
          type="button"
          className="doc-comments__icon doc-comments__collapse"
          aria-expanded={!collapsed}
          aria-controls={listId}
          aria-label={collapsed ? tc.expandList : tc.collapseList}
          data-hint={collapsed ? tc.expandList : tc.collapseList}
          onClick={() => setCollapsed((v) => !v)}
        >
          <ChevronRightIcon size={13} />
        </button>
      </div>
      <div className="doc-comments__list" id={listId} ref={listRef}>
        <button
          type="button"
          className="doc-comments__btn doc-comments__whole"
          onClick={() => startComposing({ kind: "document" })}
        >
          {tc.addWholeDocument}
        </button>
        {composing && (
          <div className="doc-comments__item doc-comments__item--compose">
            <Excerpt anchor={composing.anchor} />
            {/* Keyed: a phrase dictation finishes late must not land in the next comment's box. */}
            <CommentInput
              key={composing.id}
              inputRef={composeRef}
              placeholder={tc.inputPlaceholder}
              value={composing.text}
              onChange={(text) => setComposing({ ...composing, text })}
              onSave={saveComposing}
              onCancel={() => setComposing(null)}
            />
            <div className="doc-comments__row">
              <button type="button" className="doc-comments__btn" onClick={() => setComposing(null)}>
                {tc.cancel}
              </button>
              <button
                type="button"
                className="doc-comments__btn doc-comments__btn--primary"
                disabled={composing.text.trim() === ""}
                onClick={saveComposing}
              >
                {tc.save}
              </button>
            </div>
          </div>
        )}
        {comments.length === 0 && !composing && (
          <p className="doc-comments__empty">
            {framed
              ? frameReady > 0
                ? tc.emptyFrame
                : tc.emptyFrameWholeOnly
              : imagePickable
                ? tc.empty
                : tc.emptyTextOnly}
          </p>
        )}
        {comments.map((c, i) => (
          <div
            key={c.id}
            className={"doc-comments__item" + (flashId?.id === c.id ? " doc-comments__item--flash" : "")}
            data-testid="doc-comment"
            data-comment-id={c.id}
          >
            {showable(c) ? (
              <button
                type="button"
                className="doc-comments__goto"
                data-hint={tc.showInDocument}
                aria-description={tc.showInDocument}
                onClick={() => showInDocument(c)}
              >
                <Excerpt anchor={anchorOf(c)} />
              </button>
            ) : (
              <Excerpt anchor={anchorOf(c)} />
            )}
            {unlocated.has(c.id) && (
              <p className="doc-comments__note">
                {c.kind === "image" ? tc.imageNotFound : tc.excerptNotFound}
              </p>
            )}
            {editing?.id === c.id ? (
              <>
                <CommentInput
                  value={editing.text}
                  autoFocus
                  onChange={(text) => setEditing({ id: c.id, text })}
                  onSave={saveEditing}
                  onCancel={() => setEditing(null)}
                />
                <div className="doc-comments__row">
                  <button type="button" className="doc-comments__btn" onClick={() => setEditing(null)}>
                    {tc.cancel}
                  </button>
                  <button
                    type="button"
                    className="doc-comments__btn doc-comments__btn--primary"
                    disabled={editing.text.trim() === ""}
                    onClick={saveEditing}
                  >
                    {tc.save}
                  </button>
                </div>
              </>
            ) : (
              <div className="doc-comments__row doc-comments__row--item">
                <p className="doc-comments__text">
                  <span className="doc-comments__index">{i + 1}.</span> {c.comment}
                </p>
                <button
                  type="button"
                  className="doc-comments__icon"
                  aria-label={tc.edit}
                  data-hint={tc.edit}
                  onClick={() => startEditing(c)}
                >
                  <PencilIcon size={13} />
                </button>
                <button
                  type="button"
                  className="doc-comments__icon"
                  aria-label={tc.remove}
                  data-hint={tc.remove}
                  onClick={() => commit(comments.filter((x) => x.id !== c.id))}
                >
                  <TrashIcon size={13} />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>
      <div className="doc-comments__foot">
        <div className="doc-comments__recipient">
          {tc.recipientLabel}
          <strong>{recipient?.name || "—"}</strong>
        </div>
        {blockedReason && <p className="doc-comments__blocked">{blockedReason}</p>}
        {sendError && (
          <p className="doc-comments__error" role="alert">
            {sendError}
          </p>
        )}
        <button
          type="button"
          className="doc-comments__btn doc-comments__btn--primary doc-comments__send"
          disabled={!canSend}
          onClick={() => void send()}
        >
          <SendIcon size={13} />
          {tc.send}
        </button>
      </div>
      {bubbleHost &&
        createPortal(
          <div className="doc-comments__bubbles">
            {bubbles.map((b, i) => {
              const first = comments.find((c) => c.id === b.ids[0]);
              const name =
                b.ids.length > 1 || !first
                  ? tc.bubbleCount(b.ids.length)
                  : tc.bubble(bubbleExcerpt(first, tc.imageExcerpt));
              return (
                <button
                  key={b.ids[0]}
                  type="button"
                  className={
                    "doc-comments__bubble" + (b.at instanceof Range ? "" : " doc-comments__bubble--image")
                  }
                  style={spots[i] ? { top: spots[i].top, left: spots[i].left } : { visibility: "hidden" }}
                  data-count={b.ids.length > 1 ? b.ids.length : undefined}
                  aria-label={name}
                  data-hint={name}
                  onClick={() => showComment(b.ids[0])}
                >
                  <ChatBubbleIcon size={13} />
                </button>
              );
            })}
          </div>,
          bubbleHost,
        )}
      {/* Must stay after all panel text: a triple-click range can end at the panel's first text node. */}
      {pick && (
        <button
          ref={floatRef}
          type="button"
          className="doc-comments__float"
          onPointerDown={(e) => e.preventDefault()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => startComposing()}
        >
          <PencilIcon size={13} />
          {tc.add}
        </button>
      )}
    </aside>
  );
}

function CommentInput({
  inputRef,
  value,
  placeholder,
  autoFocus,
  onChange,
  onSave,
  onCancel,
}: {
  inputRef?: RefObject<HTMLTextAreaElement>;
  value: string;
  placeholder?: string;
  autoFocus?: boolean;
  onChange: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  const isMobile = useIsMobile();
  const isComposingRef = useRef(false);
  return (
    <textarea
      ref={inputRef}
      className="doc-comments__input"
      aria-label={t.chat.mdPreview.comments.inputLabel}
      placeholder={placeholder}
      value={value}
      autoFocus={autoFocus}
      onChange={(e) => onChange(e.target.value)}
      onCompositionStart={() => {
        isComposingRef.current = true;
      }}
      onCompositionEnd={(e) => {
        isComposingRef.current = false;
        onChange(e.currentTarget.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          onCancel();
        } else if (enterShouldSend(e, { isMobile, composing: isComposingRef.current })) {
          e.preventDefault();
          onSave();
        }
      }}
    />
  );
}

function Excerpt({ anchor }: { anchor: DocCommentAnchor }) {
  const { t } = useI18n();
  const tc = t.chat.mdPreview.comments;
  return (
    <span className="doc-comments__excerpt">
      {anchor.kind === "image"
        ? tc.imageExcerpt(anchor.alt.trim() || imageShortName(anchor.src))
        : anchor.kind === "anchor"
          ? tc.anchorExcerpt(anchor.label, anchor.id)
          : anchor.kind === "document"
            ? tc.wholeDocument
            : anchor.excerpt}
    </span>
  );
}
