import { useCallback, useEffect, useState } from "react";
import { serverMessageOf } from "../api/errors";
import { useI18n } from "../i18n";
import {
  browserChannelState,
  CHANNEL_STATE_EVENT,
  leaveThisBrowser,
  type BrowserChannelState as State,
} from "../channel/browserChannel";
import { ConfirmModal } from "./ConfirmModal";

/** "This browser: encrypted channel active / not joined" on the Encrypted
 * channel page. Read from the service worker, not the server. */
export function BrowserChannelState({ enforce }: { enforce: boolean }) {
  const { t } = useI18n();
  const c = t.channel;
  const [st, setSt] = useState<State | null>(null);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [leaveError, setLeaveError] = useState("");

  const refresh = useCallback(() => {
    void browserChannelState().then(setSt);
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener(CHANNEL_STATE_EVENT, refresh);
    return () => window.removeEventListener(CHANNEL_STATE_EVENT, refresh);
  }, [refresh]);

  async function leave() {
    setLeaving(true);
    setLeaveError("");
    try {
      await leaveThisBrowser();
    } catch (err) {
      setLeaveError(serverMessageOf(err) || c.removeFailed);
      setLeaving(false);
    }
  }

  if (!st) return null;
  let line: string;
  let detail = "";
  let notes: string[] = [];
  if (st.state === "active") {
    line = c.browserActive;
    detail = `${c.browserCounts} ${st.viaChannel}`;
    // The worker sees only requests from pages it already controls, so a
    // count of direct requests would leave out signing in and the live
    // connection opened before the join.
    notes = [c.browserCountsScope, c.browserBeforeJoin];
  } else if (st.state === "failed") {
    line = c.browserFailed;
    detail = st.detail;
  } else {
    line =
      st.reason === "unsupported" ? c.browserUnsupported : st.reason === "no-worker" ? c.browserNoWorker : c.browserNotJoined;
    detail =
      st.reason === "waiting" ? c.browserJoining : st.reason === "key-store" ? `${c.browserKeyStoreFailed}${st.detail}` : st.detail;
  }
  return (
    <div className="profile-dd__form" data-testid="channel-browser-state" data-state={st.state}>
      <div className="profile-dd__field-label">{`${c.browserTitle}: ${line}`}</div>
      {detail && <div className="profile-dd__hint">{detail}</div>}
      {notes.map((n) => <div key={n} className="profile-dd__hint">{n}</div>)}
      {st.state !== "not-joined" && (
        <button
          type="button"
          className="profile-dd__theme-mini profile-dd__theme-mini--danger"
          data-testid="channel-browser-forget"
          onClick={() => {
            setLeaveError("");
            setConfirmLeave(true);
          }}
        >
          {c.browserForget}
        </button>
      )}
      {confirmLeave && (
        <ConfirmModal
          testId="channel-browser-forget-confirm"
          danger
          busy={leaving}
          cancelLabel={c.cancel}
          confirmLabel={c.remove}
          error={leaveError || null}
          body={
            <>
              <div className="profile-dd__pk-name">{c.browserForgetConfirmTitle}</div>
              <div>{enforce ? c.browserForgetConfirmEnforce : c.browserForgetConfirmBody}</div>
            </>
          }
          onCancel={() => setConfirmLeave(false)}
          onConfirm={() => void leave()}
        />
      )}
    </div>
  );
}
