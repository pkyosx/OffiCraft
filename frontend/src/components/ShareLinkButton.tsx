// The ONE share control for a file or a comparison: an icon that opens a small
// dialog saying who can open the link, showing it, and copying it. The dialog
// can show the link's QR code in place of all that. An external reply card shows
// its link in the same dialog (ReplyCardExternal.tsx).
//
// 🔴 WHO MAY SEE IT: only a reader whose session is CERTAIN. Both mint routes
// are gated like every other route, so on the unauthenticated ?sig= page this
// would be a control that fails on click and a way to re-mint the link the
// reader was sent. This component cannot know whether its token is alive; each
// host places it only where the answer is structural.

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { CheckIcon, ChevronLeftIcon, CloseIcon, CopyIcon, QrCodeIcon, ShareArrowIcon } from "./icons";
import { isLoopbackHost } from "../lib/httpsRedirect";
import { qrSvg } from "../lib/qrSvg";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import "./confirm-modal.css";
import "./share-link.css";

/** The most bytes a 69-module symbol holds at qrSvg's level M; with its quiet
 * zone that is 77 modules, 3 px each in the 234 px a 320 px wide screen leaves
 * (share-link.css). That a phone needs those 3 px is an estimate. A minted
 * link is ASCII, so its length is its byte count. */
const QR_MAX_LINK_LENGTH = 331;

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
  const { t, msg } = useI18n();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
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
      {open && (
        <ShareLinkDialog
          name={name}
          title={msg.shareTitle(name)}
          hint={t.share.hint}
          link={mint}
          onClose={() => {
            setOpen(false);
            button.current?.focus();
          }}
        />
      )}
    </>
  );
}

export function ShareLinkDialog({
  name,
  title,
  hint,
  link: source,
  onClose,
  children,
}: {
  /** The QR page's tooltip, where a long title is cut. */
  name?: string;
  title: string;
  /** Who can do what with the link. */
  hint: string;
  /** The link, or what mints it. */
  link: string | (() => Promise<string>);
  onClose: () => void;
  /** Drawn under the link; stays mounted, unseen, behind the QR code. */
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const [link, setLink] = useState<string | null>(typeof source === "string" ? source : null);
  const [error, setError] = useState<"mint" | "copy" | null>(null);
  const [copied, setCopied] = useState(false);
  const [view, setView] = useState<"link" | "qr" | "link-again">("link");
  const pending = useRef<Promise<string> | null>(null);
  const alive = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);
  useEscapeLayer(onClose, rootRef);
  const downOnBackdrop = useRef(false);
  const titleId = useId();
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  function mintOnce(): Promise<string> {
    if (pending.current === null) {
      const p = typeof source === "string" ? Promise.resolve(source) : source();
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

  const onlyThisComputer = isLoopbackHost(new URL(link ?? window.location.origin).host);
  const offersQr = !onlyThisComputer && (link === null || link.length <= QR_MAX_LINK_LENGTH);

  const showsQr = view === "qr" && link !== null;

  return (
    <div
      ref={rootRef}
      className="confirm-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-testid="share-link-dialog"
      onPointerDown={(e) => {
        downOnBackdrop.current = e.target === e.currentTarget;
      }}
      onPointerUp={(e) => {
        if (e.target !== e.currentTarget) downOnBackdrop.current = false;
      }}
      onClick={(e) => {
        const fromBackdrop = downOnBackdrop.current;
        downOnBackdrop.current = false;
        if (fromBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div className="confirm-modal__box">
        <div className="share-link__head">
          {showsQr && (
            // The icon that opened this page is gone, so focus moves here;
            // `link-again` returns it to the icon.
            <button
              type="button"
              className="share-link__icon-btn"
              aria-label={t.share.back}
              title={t.share.back}
              autoFocus
              onClick={() => setView("link-again")}
            >
              <ChevronLeftIcon size={16} />
            </button>
          )}
          <h2 id={titleId} className="confirm-modal__title share-link__title" title={showsQr ? name : undefined}>
            <span className={showsQr ? "share-link__title-clamp" : undefined}>{title}</span>
          </h2>
          <button
            type="button"
            className="share-link__icon-btn share-link__icon-btn--bare"
            aria-label={t.share.close}
            title={t.share.close}
            onClick={onClose}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        {showsQr ? (
          <div
            className="share-link__qr"
            data-testid="share-link-qr"
            dangerouslySetInnerHTML={{ __html: qrSvg(link, { title: t.share.qr }) }}
          />
        ) : (
          <>
            <div className="confirm-modal__body">
              <p className="share-link__hint">{onlyThisComputer ? t.share.hintThisComputer : hint}</p>
              <div className="share-link__row">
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
                <button
                  type="button"
                  className="share-link__icon-btn"
                  data-testid="share-link-copy"
                  aria-label={copied ? t.share.copied : t.share.copy}
                  title={copied ? t.share.copied : t.share.copy}
                  onClick={() => void onCopy()}
                >
                  {copied ? <CheckIcon size={16} /> : <CopyIcon size={16} />}
                </button>
                {offersQr && (
                  <button
                    type="button"
                    className="share-link__icon-btn"
                    aria-label={t.share.qr}
                    title={t.share.qr}
                    autoFocus={view === "link-again"}
                    disabled={link === null}
                    onClick={() => setView("qr")}
                  >
                    <QrCodeIcon size={16} />
                  </button>
                )}
                {/* Always mounted: a live region that arrives with its words is not announced. */}
                <span className="share-link__sr-text" role="status">
                  {copied ? t.share.copied : ""}
                </span>
              </div>
            </div>
            {error && (
              <div className="confirm-modal__error">
                {error === "mint" ? t.share.mintFailed : t.share.copyFailed}
              </div>
            )}
          </>
        )}
        {children && <div hidden={showsQr}>{children}</div>}
      </div>
    </div>
  );
}
