import { useState } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import { requestFailureText } from "../channel/channelErrorText";
import type { ChannelStatusView } from "../types";
import "./profile-dropdown.css";

/** Browsers that joined by password and wait for this (already joined)
 * device: their label and confirmation code, Approve / Reject. Renders
 * nothing when none wait. */
export function ChannelPendingBrowsers({ status, onChanged }: { status: ChannelStatusView; onChanged: () => void }) {
  const { t } = useI18n();
  const j = t.channelJoin;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const pending = status.keys.filter((k) => k.kind === "browser" && k.status === "pending");
  if (pending.length === 0) return null;

  async function act(keyId: string, approve: boolean, code: string) {
    setBusy(keyId);
    setError("");
    try {
      // The code shown is sent back: approval binds to what the Owner compared.
      if (approve) await api.approveChannelKey(keyId, code);
      else await api.removeChannelKey(keyId);
      onChanged();
    } catch (err) {
      setError(`${j.actionFailed}${requestFailureText(err, t.channel)}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="profile-dd__form" data-testid="channel-pending-browsers">
      <div className="profile-dd__field-label">{j.pendingTitle}</div>
      <div className="profile-dd__hint">{j.pendingHint}</div>
      <ul className="profile-dd__pk-list">
        {pending.map((k) => {
          const code = k.confirmationCode ?? "";
          return (
            <li className="profile-dd__pk" key={k.keyId} data-testid={`channel-pending-${k.keyId}`}>
              <span className="profile-dd__pk-name">{k.label}</span>
              <span className="profile-dd__pk-meta">{`${j.codeLabel} ${code.slice(0, 3)} ${code.slice(3)}`}</span>
              <button
                type="button"
                className="profile-dd__theme-mini"
                disabled={busy !== null}
                onClick={() => void act(k.keyId, true, code)}
              >
                {j.approve}
              </button>
              <button
                type="button"
                className="profile-dd__theme-mini profile-dd__theme-mini--danger"
                disabled={busy !== null}
                onClick={() => void act(k.keyId, false, code)}
              >
                {j.reject}
              </button>
            </li>
          );
        })}
      </ul>
      {error && <div className="profile-dd__hint">{error}</div>}
    </div>
  );
}
