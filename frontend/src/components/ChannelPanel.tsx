import { useState } from "react";
import { serverMessageOf } from "../api/errors";
import { useI18n } from "../i18n";
import { api } from "../api";
import { useChannelStatus } from "../hooks/useChannelStatus";
import { useActorName } from "../hooks/useActorName";
import { ConfirmModal } from "./ConfirmModal";
import { BrowserChannelState } from "./BrowserChannelState";
import { ChannelPendingBrowsers } from "./ChannelPendingBrowsers";
import "./profile-dropdown.css";

/** 頭像選單 › 帳號安全 › 加密通道: state, joined devices, members still on
 * the old connection, enforce on.
 * There is deliberately no "off": that is only the server host's CLI. */
export function ChannelPanel() {
  const { t } = useI18n();
  const c = t.channel;
  const { status, error, refresh } = useChannelStatus();
  const name = useActorName();
  const [confirmEnforce, setConfirmEnforce] = useState(false);
  const [enforcing, setEnforcing] = useState(false);
  const [enforceError, setEnforceError] = useState("");

  const notJoined = (status?.unmigratedMachines ?? []).map((m) => m.machineId);
  const legacy = status?.legacyMemberIds ?? [];

  async function handleEnforce() {
    setEnforcing(true);
    setEnforceError("");
    try {
      await api.enableChannelEnforce();
      setConfirmEnforce(false);
      await refresh();
    } catch (err) {
      setEnforceError(serverMessageOf(err) || c.enforceFailed);
    } finally {
      setEnforcing(false);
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

  return (
    <>
      <BrowserChannelState enforce={status.enforce} />
      <ChannelPendingBrowsers status={status} onChanged={() => void refresh()} />
      <div className="profile-dd__form" data-testid="channel-state">
        <div className="profile-dd__field-label">{status.enforce ? c.legacyRefused : c.legacyAccepted}</div>
        {!status.channelAvailable && <div className="profile-dd__hint">{c.channelDisabled}</div>}
      </div>

      <div className="profile-dd__form">
        <div className="profile-dd__field-label">{c.legacyMembersTitle}</div>
        <div className="profile-dd__hint">{legacy.length === 0 ? c.legacyMembersNone : legacy.map(name).join(", ")}</div>
      </div>

      <div className="profile-dd__form">
        <div className="profile-dd__field-label">{c.enforceTitle}</div>
        {!status.enforce && status.channelAvailable && (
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
        )}
        <div className="profile-dd__hint">{c.enforceOffNote}</div>
      </div>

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
            <>
              <div className="profile-dd__field-label">{c.confirmYellow}</div>
              <ul data-testid="channel-enforce-confirm-yellow">
                {notJoined.length + legacy.length === 0 && <li>{c.confirmNone}</li>}
                {notJoined.map((id) => (
                  <li key={id}>{`${c.kindMachine} · ${name(id)}`}</li>
                ))}
                {legacy.map((id) => (
                  <li key={id}>{name(id)}</li>
                ))}
              </ul>
              <div className="profile-dd__field-label">{c.consequencesTitle}</div>
              <ul data-testid="channel-enforce-confirm-consequences">
                <li>{c.cRotate}</li>
                <li>{c.cOtherBrowsers}</li>
                <li>{c.cShare}</li>
                <li>{c.cInstall}</li>
                <li>{c.cOffline}</li>
                <li>{c.cAssistant}</li>
                <li>{c.cPassword}</li>
                <li>{c.cPush}</li>
              </ul>
            </>
          }
          onCancel={() => setConfirmEnforce(false)}
          onConfirm={() => void handleEnforce()}
        />
      )}
    </>
  );
}
