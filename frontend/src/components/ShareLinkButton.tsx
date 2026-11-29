// The ONE share control for a file or a comparison: an icon that opens a small
// dialog saying who can open the link, showing it, and copying it.
//
// 🔴 WHO MAY SEE IT: only a reader whose session is CERTAIN. Both mint routes
// are gated like every other route, so on the unauthenticated ?sig= page this
// would be a control that fails on click and a way to re-mint the link the
// reader was sent. This component cannot know whether its token is alive; each
// host places it only where the answer is structural.

import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { ConfirmModal } from "./ConfirmModal";
import { ShareArrowIcon } from "./icons";
import "./share-link.css";

export function ShareLinkButton({
  name,
  mint,
  className,
}: {
  /** What the dialog title calls the thing being shared. */
  name: string;
  /** Resolves to the absolute ?sig= link; throws when the server will not mint. */
  mint: () => Promise<string>;
  /** The host's own icon-button skin, so it matches its neighbours. */
  className: string;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        data-testid="share-link"
        aria-label={t.share.button}
        title={t.share.button}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <ShareArrowIcon size={14} />
      </button>
      {open && <ShareLinkDialog name={name} mint={mint} onClose={() => setOpen(false)} />}
    </>
  );
}

function ShareLinkDialog({
  name,
  mint,
  onClose,
}: {
  name: string;
  mint: () => Promise<string>;
  onClose: () => void;
}) {
  const { t, msg } = useI18n();
  const [link, setLink] = useState<string | null>(null);
  const [error, setError] = useState<"mint" | "copy" | null>(null);
  const [copied, setCopied] = useState(false);
  const pending = useRef<Promise<string> | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  function mintOnce(): Promise<string> {
    if (pending.current === null) {
      const p = mint();
      pending.current = p;
      p.then(
        (next) => {
          if (alive.current) setLink(next);
        },
        (e) => {
          console.warn("ShareLinkButton: mint failed", e);
          // A failed mint is not cached: the next copy asks the server again.
          if (pending.current === p) pending.current = null;
          if (alive.current) setError("mint");
        },
      );
    }
    return pending.current;
  }

  // Minted on open, so that by the time the reader presses copy the link is
  // in hand and writeText runs inside the click — Safari refuses a clipboard
  // write that comes after an await.
  useEffect(() => {
    void mintOnce().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onCopy() {
    setError(null);
    setCopied(false);
    let next: string;
    try {
      next = link ?? (await mintOnce());
    } catch {
      return;
    }
    try {
      await navigator.clipboard.writeText(next);
      if (alive.current) setCopied(true);
    } catch (e) {
      console.warn("ShareLinkButton: copy failed", e);
      if (alive.current) setError("copy");
    }
  }

  return (
    <ConfirmModal
      testId="share-link-dialog"
      confirmTestId="share-link-copy"
      title={msg.shareTitle(name)}
      body={
        <>
          <p className="share-link__hint">{t.share.hint}</p>
          <input
            className="share-link__url"
            data-testid="share-link-url"
            type="text"
            readOnly
            value={link ?? ""}
            placeholder="…"
            aria-label={t.share.linkLabel}
            title={link ?? undefined}
            onFocus={(e) => e.currentTarget.select()}
          />
        </>
      }
      error={error === "mint" ? t.share.mintFailed : error === "copy" ? t.share.copyFailed : null}
      cancelLabel={t.share.close}
      confirmLabel={copied ? t.share.copied : t.share.copy}
      dismissOnBackdrop
      onCancel={onClose}
      onConfirm={() => void onCopy()}
    />
  );
}
