// ComposerAttachmentPreview — the staged-attachment preview strip of a
// composer (thumbnails + filename chips, each with a × remove control, plus
// the shared error line), extracted from the three copy-pastes in ChatArea /
// ReplyComposer / TaskCard (T-5e8a — one visual language for "composing a
// message", one markup to maintain). Same `chat__composer-preview` /
// `chat__preview-*` classes — the chat composer's clickable thumbnail rides the
// optional `onOpenImage`, which hands the WHOLE staged attachment back (T-f014:
// the shared overlay titles itself with the filename, so a bare data: URI is
// no longer enough).
//
// The caller keeps the `(pendingAttachments.length > 0 || attachError)`
// mount guard — this component always renders its strip.

import { useI18n } from "../i18n";
import type { PendingAttachment } from "../hooks/useAttachmentStaging";
import { formatAttachmentSize } from "../hooks/useAttachmentStaging";
import { PaperclipIcon } from "./icons";

/** What of a file its preview draws. */
export type PreviewedAttachment = Pick<
  PendingAttachment,
  "key" | "previewUri" | "filename" | "size" | "isImage"
>;

export function ComposerAttachmentPreview<A extends PreviewedAttachment>({
  pendingAttachments,
  attachError,
  onRemove,
  onOpenImage,
}: {
  pendingAttachments: A[];
  attachError: string | null;
  onRemove: (key: string) => void;
  /** When set, image thumbnails are clickable (role=button + keyboard) and
   * hand the staged attachment to the caller's full-view overlay — the chat
   * composer's behaviour. Absent ⇒ static thumbnails (ReplyComposer /
   * TaskCard). */
  onOpenImage?: (att: A) => void;
}) {
  const { t } = useI18n();
  return (
    <div className="chat__composer-preview">
      {pendingAttachments.map((att) =>
        att.isImage ? (
          // Image → thumbnail with a per-item × remove control.
          <div key={att.key} className="chat__preview-thumb">
            <img
              className={
                "chat__preview-image" +
                (onOpenImage ? " chat__msg-image--clickable" : "")
              }
              src={att.previewUri || undefined}
              alt={t.chat.pastedImageAlt}
              {...(onOpenImage
                ? {
                    role: "button",
                    tabIndex: 0,
                    "aria-label": t.chat.viewImageLabel,
                    onClick: () => onOpenImage(att),
                    onKeyDown: (e: React.KeyboardEvent) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        onOpenImage(att);
                      }
                    },
                  }
                : {})}
            />
            <button
              type="button"
              className="chat__preview-remove"
              aria-label={t.chat.removeAttachmentLabel}
              onClick={() => onRemove(att.key)}
            >
              ×
            </button>
          </div>
        ) : (
          // Non-image → a filename chip (name + size) with the same ×.
          <div key={att.key} className="chat__preview-file">
            <PaperclipIcon size={15} />
            <span className="chat__preview-file-name">
              {att.filename || t.chat.downloadAttachment}
            </span>
            <span className="chat__preview-file-size">
              {formatAttachmentSize(att.size)}
            </span>
            <button
              type="button"
              className="chat__preview-remove chat__preview-remove--inline"
              aria-label={t.chat.removeAttachmentLabel}
              onClick={() => onRemove(att.key)}
            >
              ×
            </button>
          </div>
        )
      )}
      {attachError && (
        <span className="chat__preview-error">{attachError}</span>
      )}
    </div>
  );
}
