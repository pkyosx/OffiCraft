// AttachmentStrip — the ONE renderer for STORED attachments (served refs with
// a download url), extracted from ChatArea.renderAttachment /
// ReplyCardBody.ReplyAnswerAttachments (T-5e8a) so the reply card's new
// question-side attachments never become a third copy-paste. Class knobs keep
// each call site's EXISTING markup/classes byte-identical.
//
// EVERY item that is not deleted — image thumbnail and non-image chip alike — opens the SAME
// MarkdownPreviewOverlay. The strip owns that state; callers do not pass an
// image-open callback and cannot route images anywhere else. Before T-f014 the
// image branch nominally deferred to a caller-owned Lightbox via an
// `onOpenImage` prop; the prop had already stopped being read, so five call
// sites were passing a handler into a component that ignored it and mounting a
// second overlay that could never open.

import { Fragment, useState } from "react";
import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import type { ChatAttachmentView } from "../api/adapter";
import type { DocCommentTarget } from "../lib/docComments";
import { authedAttachmentUrl } from "../api/http";
import { DeletedFile } from "./DeletedFile";
import { MarkdownPreviewOverlay } from "./MarkdownPreviewOverlay";
import { PaperclipIcon } from "./icons";

export function AttachmentStrip({
  attachments,
  className,
  itemClassName,
  imageClassName,
  fileChipClassName = "chat__msg-file",
  fileNameClassName = "chat__msg-file-name",
  fileNameColClassName,
  imageChipThumbClassName,
  renderExtra,
  renderMeta,
  docCommentsFor,
}: {
  attachments: ChatAttachmentView[];
  /** The container element's class (e.g. `chat__msg-attachments`,
   * `reply-card__answer-atts`) — call-site markup conservation. */
  className: string;
  /** When set, each item wraps in a div of this class (ChatArea's
   * `chat__msg-attachment` per-item wrapper); absent ⇒ items render bare
   * (the reply-card strips' existing shape). */
  itemClassName?: string;
  /** The `<img>` class for image items (call-site conservation). */
  imageClassName: string;
  /** The non-image download chip's class. Defaults to the chat bubble's
   * `chat__msg-file` so every existing call site stays byte-identical; the
   * artifacts popover (T-90df) overrides it because the chat chip is sized
   * for a bubble (`max-width:300px`, non-flexible) and cannot align inside a
   * 340px panel. */
  fileChipClassName?: string;
  /** The chip's filename `<span>` class — same defaulting contract. */
  fileNameClassName?: string;
  /** Wrapper class stacking the filename above `renderMeta`'s output
   * (T-6338 — the artifacts popover's per-row upload time/ref). Only used
   * (and only rendered at all) when `renderMeta` is supplied — absent ⇒ the
   * filename `<span>` renders bare exactly as before, so every OTHER caller
   * (chat bubble, reply-card strip) stays byte-identical. */
  fileNameColClassName?: string;
  /** When set, an image renders as the SAME chip button as a file (name +
   * `renderMeta`), with its thumbnail as the leading visual inside a span of
   * this class, so the whole row opens the preview — not only the thumbnail.
   * Absent ⇒ the bare clickable `<img>` every other caller has. */
  imageChipThumbClassName?: string;
  /** Per-item extra node rendered after the image/chip (the task artifacts
   * popover's row actions). */
  renderExtra?: (att: ChatAttachmentView) => ReactNode;
  /** Per-item node rendered BELOW the filename, inside the chip (T-6338 —
   * lets a non-image download chip carry a second line without every other
   * call site knowing about it). Undefined ⇒ no second line, no wrapper. */
  renderMeta?: (att: ChatAttachmentView) => ReactNode;
  /** Where comments on a previewed markdown document go. Absent ⇒ the
   * preview offers no comment mode. */
  docCommentsFor?: (att: ChatAttachmentView) => DocCommentTarget;
}) {
  const { t } = useI18n();
  // 🔴 THE OPEN PREVIEW IS AN ITEM OF THE LIST ON SCREEN, NOT A REMEMBERED
  // OBJECT (T-48, R11-1). This used to hold the `ChatAttachmentView` itself, so
  // the overlay outlived the list it was opened from: hand this strip another
  // room's / another task's / another card's attachments and it kept rendering
  // the old file's name and the old file's bytes over the new owner's screen.
  // The tenth review measured exactly that in chat and the fix landed on
  // `ChatArea.mdPreview`, which is a DIFFERENT overlay — the chip has always
  // opened this one.
  //
  // Storing the id and looking it up makes the answer a derivation instead of a
  // remembered fact: the preview exists only while its row is still in
  // `attachments`, on the SAME render, with no effect to fire and no guard for
  // anybody to forget. It also needs no notion of a "visit", which is right —
  // three of this component's four mount points (the two reply-card strips and
  // the task-artifacts popover) do not live in a conversation at all.
  const [previewId, setPreviewId] = useState<string | null>(null);
  // The POSITION comes from the same lookup as the item itself (T-123), so
  // paging inherits the property above: both are derived from the list on
  // screen on the same render, and a strip handed a different list simply
  // stops having an open preview rather than paging through a stale one.
  // A deleted file has nothing to show, so paging passes over it.
  const openable = attachments.filter((a) => !a.deleted);
  const previewIndex = openable.findIndex((a) => a.id === previewId);
  const preview = previewIndex >= 0 ? openable[previewIndex] : null;

  if (attachments.length === 0) return null;

  function renderChip(att: ChatAttachmentView, leading: ReactNode, fullName: string) {
    const meta = renderMeta?.(att);
    return <Fragment key={itemClassName ? undefined : att.id}>
      <button
        type="button"
        key={itemClassName ? undefined : att.id}
        className={fileChipClassName}
        data-hint={fullName}
        onClick={() => setPreviewId(att.id)}
      >
        {leading}
        {meta ? (
          <span className={fileNameColClassName}>
            <span className={fileNameClassName}>{fullName}</span>
            {meta}
          </span>
        ) : (
          <span className={fileNameClassName}>{fullName}</span>
        )}
      </button>
    </Fragment>;
  }

  function renderOne(att: ChatAttachmentView) {
    if (att.deleted) {
      return (
        <div key={itemClassName ? undefined : att.id} className={`${fileChipClassName} deleted-file-box`}>
          <PaperclipIcon size={15} />
          <DeletedFile
            attachmentId={att.backingAttachmentId ?? att.id}
            filename={att.filename || t.tasks.artifacts.versionsUnnamed}
            deletion={att.deleted}
            meta={renderMeta?.(att)}
          />
        </div>
      );
    }
    if (att.isImage && imageChipThumbClassName) {
      return renderChip(
        att,
        <span className={imageChipThumbClassName}>
          <img className={imageClassName} src={authedAttachmentUrl(att.url)} alt="" />
        </span>,
        att.filename || t.chat.imageAlt,
      );
    }
    if (att.isImage) {
      const src = authedAttachmentUrl(att.url);
      const clickable = {
        role: "button",
        tabIndex: 0,
        "aria-label": t.chat.viewImageLabel,
        onClick: () => setPreviewId(att.id),
        onKeyDown: (e: React.KeyboardEvent) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setPreviewId(att.id);
          }
        },
      };
      return <Fragment key={itemClassName ? undefined : att.id}>
        <img
          key={itemClassName ? undefined : att.id}
          className={imageClassName}
          src={src}
          alt={t.chat.imageAlt}
          {...clickable}
        />
      </Fragment>;
    }
    // Non-image → a download chip/link (Content-Disposition: attachment on
    // the serve side downloads it under its stored filename). Same gated
    // blob → same authedAttachmentUrl auth as the image.
    // `data-hint` = the full filename: the chip name truncates with an ellipsis
    // when it outgrows its row, so hovering must still yield the whole name
    // (T-90df). Presentation only — href/download are untouched.
    return renderChip(att, <PaperclipIcon size={15} />, att.filename || t.chat.downloadAttachment);
  }

  return (
    <>
    <div className={className}>
      {attachments.map((att) =>
        itemClassName ? (
          <div key={att.id} className={itemClassName}>
            {renderOne(att)}
            {renderExtra?.(att)}
          </div>
        ) : (
          renderOne(att)
        )
      )}
    </div>
    {/* `title` is what the row is CALLED and `filename` is what its bytes are
      * called — one value for a chat attachment, two for a task artifact pinned
      * under a human name. The overlay's type detection reads the second (and
      * falls back to the first when the caller has only one), so passing
      * `blobFilename` here is what keeps a .md artifact previewable. */}
    {/* T-123 — paging is over every file of this strip that opens, in the order it is drawn,
      * images and download chips alike: the row on screen is the list the reader
      * counts, so `3 / 7` has to mean the same seven they can see, and the same
      * click must not produce arrows for a .png and none for a .md. The overlay
      * already renders a non-image body and already keeps the arrow KEYS for
      * scrolling once the body is text — the chevrons stay live either way.
      *
      * ⚠️ WHICH MAKES THE ARROW KEYS A ONE-WAY DOOR, and mixed strips are where
      * a reader meets it: ArrowRight can carry them from a .png INTO a .md, and
      * from there neither arrow pages any more (T-51 gives that key back to the
      * text — whether it then actually scrolls is that ticket's claim, not one
      * measured here) — the way back is the chevron, with a mouse. That trade is
      * T-51's, not this call site's, and it is the right one for a long text
      * body; it is written down here because pairing images with files in one
      * strip is what turns it from an edge into an ordinary path.
      *
      * ONE attachment ⇒ no `pager` at all, so neither the chevrons, the counter,
      * nor the key listener exist. Passing a 1-of-1 pager would draw two dead
      * controls that can never do anything. */}
    {preview && <MarkdownPreviewOverlay title={preview.filename || t.chat.downloadAttachment} filename={preview.blobFilename} url={preview.url} attachmentId={preview.backingAttachmentId ?? preview.id} mime={preview.mime} canDelete docComments={docCommentsFor?.(preview)} pager={openable.length > 1 ? { index: previewIndex, total: openable.length, onGo: (i) => setPreviewId(openable[i].id) } : undefined} onClose={() => setPreviewId(null)} />}
    </>
  );
}
