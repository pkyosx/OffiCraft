import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { leaveBrokenChannel, readChannelRecord, type ChannelBlockReason } from "../channel/browserChannel";
import { ChannelJoinFlow } from "./ChannelJoinFlow";
import { ConfirmModal } from "./ConfirmModal";
import { ConsoleShellStation } from "./ConsoleShellStation";
import { ConsoleShellStationPage } from "./ConsoleShellStationPage";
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

  if (reason === "station-not-chosen") return <ConsoleShellStationPage />;
  if (reason === "enforce-not-joined") return <ChannelJoinFlow instructions={c.blockedEnforce} />;

  // Only the local record goes: the key stays registered on the server, where
  // nothing can use it without the private key dropped here.
  async function leave() {
    setBusy(true);
    await leaveBrokenChannel().catch(() => undefined);
    window.location.reload();
  }

  const bodies: Record<typeof reason, string> = {
    "no-control": c.blockedNoControl,
    "layer-failed": c.blockedLayerFailed,
    "key-removed": CONSOLE_SHELL ? t.consoleShell.keyRemoved : c.blockedKeyRemoved,
    "server-key-changed": c.blockedServerKeyChanged,
    unreachable: c.blockedUnreachable,
    "station-outdated": t.consoleShell.stationOutdated,
    "page-outdated": t.consoleShell.pageOutdated,
    "console-not-opened": t.consoleShell.consoleNotOpened,
  };

  return (
    <div className="login" data-testid="channel-blocked" data-reason={reason}>
      <div className="login__card">
        <div className="login__error" role="heading" aria-level={1}>{c.blockedTitle}</div>
        <div className="login__hint">{bodies[reason]}</div>
        {reason === "server-key-changed" && fingerprint && (
          <div className="login__hint">{`${c.blockedRememberedKey}${fingerprint}`}</div>
        )}
        {/* The shell's own text already gives the reason; the station's is English or JSON. */}
        {detail && !(CONSOLE_SHELL && reason === "key-removed") && <div className="login__hint">{`${c.blockedDetail}${detail}`}</div>}
        {reason === "key-removed" ? (
          <button type="button" className="login__submit" disabled={busy} onClick={() => void leave()}>
            {c.blockedRejoin}
          </button>
        ) : (
          <>
            <button type="button" className="login__submit" onClick={() => window.location.reload()}>
              {c.blockedReload}
            </button>
            {/* Leaving means connecting directly, which the shell never does;
                there, changing the station drops the key and pin. */}
            {!CONSOLE_SHELL && (
              <>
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
          </>
        )}
        <ConsoleShellStation />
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
