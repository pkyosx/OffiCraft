import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { AttachmentUses } from "../api/adapter";
import { ApiError, serverMessageOf } from "../api/errors";
import { useI18n } from "../i18n";
import { formatAbsolute } from "../lib/dateFormat";
import { formatHash } from "../lib/hashRoute";
import { ConfirmModal } from "./ConfirmModal";
import "./attachment-delete.css";

const OWNER_ID = "owner";
const SYSTEM_ID = "system";

/** Asks before files are deleted: where each appears, and which stay. The one
 * way the cockpit deletes attachments. */
export function AttachmentDeleteDialog({
  files,
  onClose,
  onLeave = onClose,
  onDeleted,
}: {
  files: readonly { id: string; filename: string }[];
  onClose: () => void;
  /** The link to the Collection was followed: whatever would cover that page has
   * to close too. */
  onLeave?: () => void;
  onDeleted: () => void;
}) {
  const { t, msg } = useI18n();
  const f = t.fileDelete;
  // What was asked for when the dialog opened: a refetch behind it must neither
  // read again nor change what the reader is confirming.
  const [asked] = useState(files);
  const [uses, setUses] = useState<AttachmentUses[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const answer = await api.listAttachmentUses(asked.map((x) => x.id));
      if (alive.current) setUses(answer);
    } catch (e) {
      if (alive.current) setLoadError([f.loadFailed, serverMessageOf(e)].filter(Boolean).join(" "));
    }
  }, [asked, f.loadFailed]);
  const loadRef = useRef(load);
  useEffect(() => {
    alive.current = true;
    void loadRef.current();
    return () => {
      alive.current = false;
    };
  }, []);

  const nameOf = (id: string) =>
    asked.find((x) => x.id === id)?.filename || uses?.find((u) => u.id === id)?.filename || id;
  const going = uses?.filter((u) => u.deletable) ?? [];
  const kept = uses?.filter((u) => !u.deletable) ?? [];

  async function confirmDelete() {
    setBusy(true);
    setDeleteError(null);
    try {
      await api.deleteAttachments(going.map((u) => u.id));
    } catch (e) {
      // Without the server's own code (a proxy's error page, a lost answer) the
      // files may be gone all the same.
      const refused = e instanceof ApiError && e.code !== "";
      setDeleteError(refused ? msg.fileDeleteFailed(serverMessageOf(e)) : f.failedNoAnswer);
      // What it was refused for (a file added to the Collection since) belongs in the list.
      if (refused) await load();
      setBusy(false);
      return;
    }
    // Closed by the event of this very deletion: the host may show another file by now.
    if (alive.current) onDeleted();
  }

  const titled = uses === null ? asked.map((x) => x.id) : going.map((u) => u.id);
  const title =
    titled.length === 0
      ? f.titleNone
      : titled.length === 1
        ? msg.fileDeleteTitleOne(nameOf(titled[0]!))
        : msg.fileDeleteTitleMany(titled.length);

  return (
    <ConfirmModal
      testId="attachment-delete"
      confirmTestId="attachment-delete-confirm"
      title={title}
      body={
        uses === null ? (
          loadError === null && (asked.length === 1 ? f.loadingOne : f.loadingMany)
        ) : (
          <>
            {going.length > 0 && f.body}
            {going.map((u) => (
              <div className="attachment-delete__file" key={u.id}>
                {going.length > 1 && <div className="attachment-delete__name">{nameOf(u.id)}</div>}
                <FilePlaces uses={u} />
              </div>
            ))}
            {kept.map((u) => (
              <div className="attachment-delete__kept" key={u.id}>
                <div className="attachment-delete__name">{msg.fileDeleteKept(nameOf(u.id))}</div>
                <KeptReason uses={u} onLeave={onLeave} />
              </div>
            ))}
          </>
        )
      }
      error={loadError ?? deleteError}
      cancelLabel={t.common.cancel}
      confirmLabel={loadError === null ? f.delete : f.retry}
      danger={loadError === null}
      busy={busy}
      confirmDisabled={loadError === null && going.length === 0}
      onCancel={onClose}
      onConfirm={() => void (loadError === null ? confirmDelete() : load())}
    />
  );
}

function FilePlaces({ uses }: { uses: AttachmentUses }) {
  const { t, msg } = useI18n();
  const now = Date.now() / 1000;
  const person = (id: string, name: string) =>
    id === OWNER_ID ? t.fileDelete.chatYou : name || (id === SYSTEM_ID ? t.chat.systemSender : id);
  const chatPlace = (c: AttachmentUses["chats"][number]) => {
    const [a, b] = [person(c.from, c.fromName), person(c.to, c.toName)];
    const ownerFirst = c.to === OWNER_ID ? { a: b, b: a } : { a, b };
    return msg.fileDeleteChat({
      ...ownerFirst,
      at: formatAbsolute(c.ts, now),
      messageDeleted: c.messageDeleted,
    });
  };
  return (
    <ul className="attachment-delete__places">
      {uses.chats.map((c) => (
        <li key={c.messageId}>{chatPlace(c)}</li>
      ))}
      {uses.replyCards.map((c) => (
        <li key={`${c.cardId}-${c.side}`}>{msg.fileDeleteReplyCard(c.summary, c.side)}</li>
      ))}
      {uses.tasks.map((x) => (
        <li key={`${x.artifactId}-${x.version}`}>{msg.fileDeleteTask(x)}</li>
      ))}
    </ul>
  );
}

function KeptReason({ uses, onLeave }: { uses: AttachmentUses; onLeave: () => void }) {
  const { t } = useI18n();
  const f = t.fileDelete;
  if (uses.reason === "collection") {
    return (
      <>
        {f.keptCollectionLead}
        <a href={formatHash({ page: "shared_docs" })} onClick={onLeave}>
          {f.keptCollectionLink}
        </a>
        {f.keptCollectionTail}
      </>
    );
  }
  return <>{uses.reason === "not_found" ? f.keptNotFound : uses.reasonText}</>;
}
