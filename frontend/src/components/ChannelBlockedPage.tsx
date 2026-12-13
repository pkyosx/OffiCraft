import { useState } from "react";
import { useI18n } from "../i18n";
import { forgetThisBrowser, type ChannelBlockReason } from "../channel/browserChannel";
import { ChannelJoinFlow } from "./ChannelJoinFlow";
import "./login.css";

/** Full-page refusal shown instead of the console when this browser's traffic
 * cannot go through the encrypted channel. Deliberately offers no way to
 * continue unencrypted on the same page. */
export function ChannelBlockedPage({ reason, detail }: { reason: ChannelBlockReason; detail: string }) {
  const { t } = useI18n();
  const c = t.channel;
  const [busy, setBusy] = useState(false);
  const body =
    reason === "no-control" ? c.blockedNoControl : reason === "layer-failed" ? c.blockedLayerFailed : c.blockedEnforce;

  // Password join (ChannelJoinFlow.tsx) replaces the dead end for a browser
  // that has not joined; the old text stays for a station not ready for it.
  if (showsJoinFlow(reason)) {
    return <ChannelJoinFlow pending={reason === "join-pending"} code={detail} instructions={body} />;
  }

  async function forget() {
    setBusy(true);
    await forgetThisBrowser().catch(() => undefined);
    window.location.reload();
  }

  return (
    <div className="login" data-testid="channel-blocked" data-reason={reason}>
      <div className="login__card">
        <div className="login__error" role="heading" aria-level={1}>{reason === "enforce-not-joined" ? c.blockedEnforceTitle : c.blockedTitle}</div>
        <div className="login__hint">{body}</div>
        {detail && <div className="login__error">{`${c.blockedDetail}${detail}`}</div>}
        <button type="button" className="login__submit" onClick={() => window.location.reload()}>
          {c.blockedReload}
        </button>
        {reason !== "enforce-not-joined" && (
          <>
            <button
              type="button"
              className="login__submit login__submit--secondary"
              disabled={busy}
              onClick={() => void forget()}
            >
              {c.blockedForget}
            </button>
            <div className="login__hint">{c.blockedForgetNote}</div>
          </>
        )}
      </div>
    </div>
  );
}

// Not a type guard on purpose: the refusal card below keeps its full union.
function showsJoinFlow(reason: ChannelBlockReason): boolean {
  return reason === "enforce-not-joined" || reason === "join-pending";
}
