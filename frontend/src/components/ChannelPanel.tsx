import { useCallback, useEffect, useState } from "react";
import { ApiError, serverMessageOf } from "../api/errors";
import { useI18n } from "../i18n";
import { api } from "../api";
import { browserChannelState, CHANNEL_STATE_EVENT } from "../channel/browserChannel";
import { useChannelStatus } from "../hooks/useChannelStatus";
import { useActorName } from "../hooks/useActorName";
import { ConfirmModal } from "./ConfirmModal";
import "./profile-dropdown.css";

// The member the server asks for help (seedMiraID in ocserverd); the name on
// the button is whatever the roster calls it.
const ASSISTANT_ID = "mira";

/** Whether this browser's requests go through the channel, as its service
 * worker says; null until it has answered. */
function useBrowserViaChannel(): boolean | null {
  const [via, setVia] = useState<boolean | null>(null);
  const refresh = useCallback(() => {
    void browserChannelState().then((st) => setVia(st.state === "active"));
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener(CHANNEL_STATE_EVENT, refresh);
    return () => window.removeEventListener(CHANNEL_STATE_EVENT, refresh);
  }, [refresh]);
  return via;
}

/** 頭像選單 › 帳號安全 › 加密通道: one status line and at most one button.
 * There is deliberately no "off": that is only the server host's CLI. */
export function ChannelPanel() {
  const { t, msg } = useI18n();
  const c = t.channel;
  const { status, error, refresh } = useChannelStatus();
  const via = useBrowserViaChannel();
  const name = useActorName();
  const assistant = name(ASSISTANT_ID);
  const [confirmEnforce, setConfirmEnforce] = useState(false);
  const [enforcing, setEnforcing] = useState(false);
  const [enforceError, setEnforceError] = useState("");
  const [asking, setAsking] = useState(false);
  const [askResult, setAskResult] = useState("");

  async function handleEnforce() {
    setEnforcing(true);
    setEnforceError("");
    try {
      await api.enableChannelEnforce();
      setConfirmEnforce(false);
      await refresh();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        // Something left the channel since the status was read: show what.
        setConfirmEnforce(false);
        await refresh();
      } else {
        setEnforceError(serverMessageOf(err) || c.enforceFailed);
      }
    } finally {
      setEnforcing(false);
    }
  }

  async function handleAsk() {
    setAsking(true);
    setAskResult("");
    try {
      const outcome = await api.askChannelMigrationAssistant();
      if (outcome === "not_needed") {
        setAskResult(c.askNotNeeded);
        await refresh();
      } else {
        setAskResult(outcome === "already_sent" ? msg.channelAskAlreadySent(assistant) : msg.channelAskSent(assistant));
      }
    } catch (err) {
      setAskResult(err instanceof ApiError && err.status === 409 ? c.askNoAssistant : `${c.askFailed}${serverMessageOf(err)}`);
    } finally {
      setAsking(false);
    }
  }

  if (!status) {
    return error ? (
      <div className="profile-dd__form">
        <div className="profile-dd__error">{c.loadFailed}</div>
        <button type="button" className="profile-dd__submit" onClick={() => void refresh()}>
          {c.retry}
        </button>
      </div>
    ) : null;
  }

  const unmigrated = !status.enforce && status.channelAvailable && !status.migrationComplete;
  return (
    <>
      <div className="profile-dd__form" data-testid="channel-state">
        <div className="profile-dd__field-label">
          {via !== null && <span data-testid="channel-state-browser">{msg.channelBrowserState(via)}</span>}
          {via !== null && " · "}
          <span data-testid="channel-state-enforce">{msg.channelEnforceState(status.enforce)}</span>
        </div>
      </div>

      {!status.enforce && !status.channelAvailable && (
        <div className="profile-dd__form">
          <div className="profile-dd__hint">{c.channelDisabled}</div>
        </div>
      )}

      {unmigrated && (
        <div className="profile-dd__form" data-testid="channel-unmigrated">
          <div className="profile-dd__hint">{c.unmigratedTitle}</div>
          <ul className="profile-dd__hint" data-testid="channel-unmigrated-list">
            {status.unmigratedMachines.map((x) => (
              <li key={x.machineId}>{msg.channelUnmigratedMachine(x.name, x.reason === "conflict")}</li>
            ))}
            {status.unmigratedMembers.map((x) => (
              <li key={x.memberId}>{x.name}</li>
            ))}
          </ul>
          <button
            type="button"
            className="profile-dd__submit"
            data-testid="channel-ask-assistant"
            disabled={asking}
            onClick={() => void handleAsk()}
          >
            {msg.channelAskAssistant(assistant)}
          </button>
          {askResult && (
            <div className="profile-dd__hint" data-testid="channel-ask-result" role="status">
              {askResult}
            </div>
          )}
        </div>
      )}

      {!status.enforce && status.channelAvailable && status.migrationComplete && (
        <div className="profile-dd__form">
          <button
            type="button"
            className="profile-dd__submit profile-dd__submit--danger"
            data-testid="channel-enforce-on"
            onClick={() => {
              setEnforceError("");
              setConfirmEnforce(true);
            }}
          >
            {c.enforceButton}
          </button>
        </div>
      )}

      {confirmEnforce && (
        <ConfirmModal
          testId="channel-enforce-confirm"
          title={c.confirmTitle}
          danger
          busy={enforcing}
          cancelLabel={c.cancel}
          confirmLabel={c.confirmButton}
          error={enforceError || null}
          body={
            <ul data-testid="channel-enforce-confirm-body">
              <li>{c.confirmOnlyChannel}</li>
              <li>{c.confirmSignInAgain}</li>
              <li>{c.confirmNoOff}</li>
            </ul>
          }
          onCancel={() => setConfirmEnforce(false)}
          onConfirm={() => void handleEnforce()}
        />
      )}
    </>
  );
}
