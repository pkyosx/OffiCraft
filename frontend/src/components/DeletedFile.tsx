import { useState, type ReactNode } from "react";
import { api } from "../api";
import { serverMessageOf } from "../api/errors";
import type { AttachmentDeletion } from "../api/adapter";
import { useNowSeconds } from "../hooks/useNowSeconds";
import { useI18n } from "../i18n";
import { formatAbsoluteDate } from "../lib/dateFormat";
import "./deleted-file.css";

/** A deleted file wherever it is listed: its name, that it was deleted, and
 * 復原 for as long as it can be restored. */
export function DeletedFile({
  attachmentId,
  filename,
  deletion,
  meta,
  onRestored,
}: {
  attachmentId: string;
  filename: string;
  deletion: AttachmentDeletion;
  /** A line of the host's own, between the name and the status. */
  meta?: ReactNode;
  /** For a host that no event tells to read its files again. */
  onRestored?: () => void;
}) {
  const { t, msg } = useI18n();
  const until = deletion.restorableUntil;
  const now = useNowSeconds(until);
  const restorable = until !== null && now < until;
  // Stays set after a success: the host's next read replaces this mark.
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function restore() {
    setRestoring(true);
    setError(null);
    try {
      await api.restoreAttachments([attachmentId]);
      onRestored?.();
    } catch (e) {
      setError(serverMessageOf(e) || t.fileDelete.restoreFailed);
      setRestoring(false);
    }
  }

  return (
    <span className="deleted-file" data-testid="deleted-file">
      <span className="deleted-file__text">
        <span className="deleted-file__name" data-hint={filename}>
          {filename}
        </span>
        {meta}
        <span className="deleted-file__status">
          {/* "Before" the local day on which the time runs out, so the file can
           * be restored during all of the time the sentence names. */}
          {msg.fileDeleted(restorable ? formatAbsoluteDate(until, until) : null)}
        </span>
        {error && (
          <span className="deleted-file__error" role="alert">
            {error}
          </span>
        )}
      </span>
      {restorable && (
        <button
          type="button"
          className="file-action"
          aria-label={msg.fileRestore(filename)}
          disabled={restoring}
          onClick={() => void restore()}
        >
          {t.fileDelete.restore}
        </button>
      )}
    </span>
  );
}
