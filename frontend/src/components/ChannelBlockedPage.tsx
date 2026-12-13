import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { leaveBrokenChannel, readChannelRecord, type ChannelBlockReason } from "../channel/browserChannel";
import { ChannelJoinFlow } from "./ChannelJoinFlow";
import { ConfirmModal } from "./ConfirmModal";
import "./login.css";

/** Full-page refusal shown instead of the console when this browser's traffic
 * cannot go through the encrypted channel. Deliberately offers no way to
 * continue unencrypted on the same page. */
export function ChannelBlockedPage({ reason, detail }: { reason: ChannelBlockReason; detail: string }) {
  const { t } = useI18n();
  const c = t.channel;
  const [busy, setBusy] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const fingerprint = useRememberedFingerprint(reason === "server-key-changed");

  if (showsJoinFlow(reason)) {
    return <ChannelJoinFlow pending={reason === "join-pending"} code={detail} instructions={c.blockedEnforce} />;
  }

  // The local record goes; the server key it named is removed after the next
  // join, through the channel (leaveBrokenChannel).
  async function leave() {
    setBusy(true);
    await leaveBrokenChannel().catch(() => undefined);
    window.location.reload();
  }

  const body =
    reason === "no-control"
      ? c.blockedNoControl
      : reason === "key-removed"
        ? c.blockedKeyRemoved
        : reason === "server-key-changed"
          ? c.blockedServerKeyChanged
          : reason === "unreachable"
            ? c.blockedUnreachable
            : c.blockedLayerFailed;

  return (
    <div className="login" data-testid="channel-blocked" data-reason={reason}>
      <div className="login__card">
        <div className="login__error" role="heading" aria-level={1}>{c.blockedTitle}</div>
        <div className="login__hint">{body}</div>
        {reason === "server-key-changed" && fingerprint && (
          <div className="login__hint">{`${c.blockedRememberedKey}${fingerprint}`}</div>
        )}
        {detail && <div className="login__hint">{`${c.blockedDetail}${detail}`}</div>}
        {reason === "key-removed" ? (
          <button type="button" className="login__submit" disabled={busy} onClick={() => void leave()}>
            {c.blockedRejoin}
          </button>
        ) : (
          <>
            <button type="button" className="login__submit" onClick={() => window.location.reload()}>
              {c.blockedReload}
            </button>
            <button
              type="button"
              className="login__submit login__submit--secondary"
              disabled={busy}
              onClick={() => setConfirmLeave(true)}
            >
              {reason === "server-key-changed" ? c.blockedForgetKeyChanged : c.blockedForget}
            </button>
            <div className="login__hint">{c.blockedForgetNote}</div>
          </>
        )}
      </div>
      {confirmLeave && (
        <ConfirmModal
          testId="channel-blocked-leave-confirm"
          danger
          busy={busy}
          cancelLabel={c.cancel}
          confirmLabel={c.blockedForget}
          body={<div>{reason === "server-key-changed" ? c.blockedForgetKeyChangedConfirm : c.blockedForgetConfirm}</div>}
          onCancel={() => setConfirmLeave(false)}
          onConfirm={() => void leave()}
        />
      )}
    </div>
  );
}

function useRememberedFingerprint(wanted: boolean): string {
  const [fp, setFp] = useState("");
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    readChannelRecord()
      .then((rec) => {
        if (live) setFp(rec?.serverFingerprint ?? "");
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [wanted]);
  return fp;
}

// Not a type guard on purpose: the refusal card below keeps its full union.
function showsJoinFlow(reason: ChannelBlockReason): boolean {
  return reason === "enforce-not-joined" || reason === "join-pending";
}
