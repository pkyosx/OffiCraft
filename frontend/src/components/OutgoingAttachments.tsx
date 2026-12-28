import type { ReactNode } from "react";
import { useI18n } from "../i18n";
import { formatAttachmentSize } from "../hooks/useAttachmentStaging";
import type { OutgoingFile, OutgoingMessage } from "../lib/outbox";
import { PaperclipIcon, RotateCcwIcon, TrashIcon } from "./icons";
import "./office.css";

function uploadPercent(file: OutgoingFile): number {
  return file.size > 0 ? Math.floor((Math.min(file.sentBytes, file.size) / file.size) * 100) : 100;
}

function UploadRing({ file, px, label }: { file: OutgoingFile; px: number; label: string }) {
  const pct = uploadPercent(file);
  return (
    <svg
      className="outgoing-ring"
      width={px}
      height={px}
      viewBox="0 0 20 20"
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct}
    >
      <circle className="outgoing-ring__track" cx="10" cy="10" r="8" />
      <circle
        className="outgoing-ring__fill"
        cx="10"
        cy="10"
        r="8"
        pathLength={100}
        strokeDasharray={100}
        strokeDashoffset={100 - pct}
      />
    </svg>
  );
}

function OutgoingFileStatus({ file, failed }: { file: OutgoingFile; failed: boolean }) {
  const { t } = useI18n();
  const size = formatAttachmentSize(file.size);
  return (
    <span className={"outgoing-file__status" + (failed ? " outgoing-file__status--failed" : "")}>
      {failed ? t.chat.outgoingUnsent(size) : size}
    </span>
  );
}

function OutgoingFileChip({
  file,
  failed,
  imageClassName,
}: {
  file: OutgoingFile;
  failed: boolean;
  imageClassName: string;
}) {
  const { t } = useI18n();
  if (file.isImage && file.previewUri) {
    return (
      <span
        className={"outgoing-image" + (failed ? " outgoing-file--failed" : "")}
        data-testid="outgoing-file"
      >
        <span className="outgoing-image__frame">
          <img className={imageClassName} src={file.previewUri} alt={file.filename || t.chat.imageAlt} />
          {!failed && (
            <span className="outgoing-image__ring">
              <UploadRing file={file} px={36} label={file.filename || t.chat.imageAlt} />
            </span>
          )}
        </span>
        {failed && <OutgoingFileStatus file={file} failed />}
      </span>
    );
  }
  const name = file.filename || t.chat.downloadAttachment;
  return (
    <span
      className={"chat__msg-file outgoing-file" + (failed ? " outgoing-file--failed" : "")}
      data-hint={name}
      data-testid="outgoing-file"
    >
      {failed ? <PaperclipIcon size={16} /> : <UploadRing file={file} px={18} label={name} />}
      <span className="outgoing-file__col">
        <span className="chat__msg-file-name">{name}</span>
        <OutgoingFileStatus file={file} failed={failed} />
      </span>
    </span>
  );
}

export function OutgoingFileChips({
  message,
  className,
  imageClassName = "chat__msg-image",
}: {
  message: OutgoingMessage;
  className: string;
  imageClassName?: string;
}) {
  if (message.files.length === 0) return null;
  return (
    <div className={className}>
      {message.files.map((f) => (
        <OutgoingFileChip
          key={f.key}
          file={f}
          failed={message.state === "failed"}
          imageClassName={imageClassName}
        />
      ))}
    </div>
  );
}

/** A failed message with no file says 未送出 here; one with files says it on
 * each file. */
export function OutgoingSendState({
  message,
  onResend,
}: {
  message: OutgoingMessage;
  onResend: () => void;
}) {
  const { t } = useI18n();
  if (message.state === "failed") {
    return (
      <>
        {message.files.length === 0 && (
          <span className="outgoing-unsent" data-testid="outgoing-unsent">
            {t.chat.outgoingUnsentNote}
          </span>
        )}
        <button
          type="button"
          className="outgoing-resend"
          aria-label={t.chat.outgoingResend}
          data-hint={t.chat.outgoingResend}
          data-testid="outgoing-resend"
          onClick={(e) => {
            e.stopPropagation();
            onResend();
          }}
        >
          <RotateCcwIcon size={22} />
        </button>
      </>
    );
  }
  return (
    <span className="chat__msg-time" data-testid="outgoing-sending">
      {t.chat.outgoingSending}
    </span>
  );
}

export function OutgoingBubble({
  message,
  body,
  pressed = false,
  onResend,
  onDiscard,
}: {
  message: OutgoingMessage;
  body: ReactNode;
  pressed?: boolean;
  onResend: () => void;
  onDiscard: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      className={"chat__msg chat__msg--me" + (pressed ? " chat__msg--pressed" : "")}
      data-msg-id={message.id}
      data-testid="outgoing-message"
      data-state={message.state}
    >
      <div className="chat__msg-line">
        <div className="chat__msg-sidemeta">
          <OutgoingSendState message={message} onResend={onResend} />
        </div>
        <div className="chat__msg-content">
          <div className="chat__msg-bubble">
            {message.state === "failed" && (
              <div className="chat__msg-actions-slot">
                <div className="chat__msg-toolbar">
                  <div className="chat__msg-actions">
                    <button
                      type="button"
                      className="chat__msg-delete"
                      aria-label={t.chat.deleteAction}
                      data-hint={t.chat.deleteAction}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDiscard();
                      }}
                    >
                      <TrashIcon size={13} />
                    </button>
                  </div>
                </div>
              </div>
            )}
            {message.text && body}
            <OutgoingFileChips message={message} className="chat__msg-attachments" />
          </div>
        </div>
      </div>
    </div>
  );
}
