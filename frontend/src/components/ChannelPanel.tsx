import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type { ChannelClientKeyView } from "../types";
import { formatAbsolute } from "../lib/dateFormat";
import { channelJoinedCounts, markRewaking, useChannelStatus } from "../hooks/useChannelStatus";
import { useActorName } from "../hooks/useActorName";
import { ConfirmModal } from "./ConfirmModal";
import { BrowserChannelState } from "./BrowserChannelState";
import { CHANNEL_STATE_EVENT, leaveThisBrowser, readChannelRecord } from "../channel/browserChannel";
import { requestFailureText } from "../channel/channelErrorText";
import { ChannelPendingBrowsers } from "./ChannelPendingBrowsers";
import "./profile-dropdown.css";

/** 頭像選單 › 帳號安全 › 加密通道: state, joined devices, re-wake, enforce on.
 * There is deliberately no "off": that is only the server host's CLI. */
export function ChannelPanel() {
  const { t, msg } = useI18n();
  const c = t.channel;
  const { status, error, refresh } = useChannelStatus();
  const name = useActorName();
  const [confirmRemove, setConfirmRemove] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState("");
  const [rewakeBusy, setRewakeBusy] = useState(false);
  const [rewakeNote, setRewakeNote] = useState("");
  const [confirmEnforce, setConfirmEnforce] = useState(false);
  const [enforcing, setEnforcing] = useState(false);
  const [enforceError, setEnforceError] = useState("");
  const [ownKeyId, setOwnKeyId] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const readOwnKey = () => {
      void readChannelRecord()
        .then((rec) => {
          if (live) setOwnKeyId(rec?.keyId ?? null);
        })
        .catch(() => undefined);
    };
    readOwnKey();
    window.addEventListener(CHANNEL_STATE_EVENT, readOwnKey);
    return () => {
      live = false;
      window.removeEventListener(CHANNEL_STATE_EVENT, readOwnKey);
    };
  }, []);

  const nowSecs = Math.floor(Date.now() / 1000);
  const liveKeys = (status?.keys ?? []).filter((k) => k.status !== "revoked");
  const machinesWithLiveKey = new Set(liveKeys.map((k) => k.machineId).filter(Boolean));
  // A machine whose key the Owner removed and that has not rejoined: kept on
  // the page so it does not silently disappear.
  const removedMachines = [
    ...new Set(
      (status?.keys ?? [])
        .filter((k) => k.kind === "machine" && k.status === "revoked" && k.machineId)
        .map((k) => k.machineId as string),
    ),
  ].filter((id) => !machinesWithLiveKey.has(id) && status?.machines[id] !== undefined);
  const removeTarget = liveKeys.find((k) => k.keyId === confirmRemove);
  const notJoined = Object.entries(status?.machines ?? {})
    .filter(([, s]) => s !== "joined")
    .map(([id]) => id);
  const legacy = status?.legacyMemberIds ?? [];
  const joined = status ? channelJoinedCounts(status) : { machines: 0, browsers: 0 };

  function keyLabel(k: ChannelClientKeyView): string {
    const kind = k.kind === "machine" ? c.kindMachine : c.kindBrowser;
    const who = k.machineId ? name(k.machineId) : k.label;
    return `${kind} · ${who || k.keyId}`;
  }

  async function handleRemove(keyId: string) {
    setRemoving(true);
    setRemoveError("");
    try {
      // This browser's own row leaves the same way as "leave" above: removed
      // only on the server, the local record would refuse every request.
      if (keyId === ownKeyId) {
        await leaveThisBrowser();
        return;
      }
      await api.removeChannelKey(keyId);
      setConfirmRemove(null);
      await refresh();
    } catch (err) {
      setRemoveError(requestFailureText(err, t.channel) || c.removeFailed);
    } finally {
      setRemoving(false);
    }
  }

  async function handleRewake() {
    setRewakeBusy(true);
    setRewakeNote("");
    try {
      const results = await api.rewakeLegacyMembers();
      const refused = results.filter((r) => !r.ok).map((r) => name(r.memberId));
      const sent = results.filter((r) => r.ok).map((r) => r.memberId);
      markRewaking(sent);
      const parts = [
        sent.length ? msg.channelRewakeSent(sent.length) : "",
        refused.length ? `${c.rewakeSomeRefused}${refused.join(", ")}` : "",
      ].filter(Boolean);
      setRewakeNote(parts.length ? parts.join(" ") : c.rewakeDone);
      await refresh();
    } catch (err) {
      setRewakeNote(requestFailureText(err, t.channel) || c.rewakeFailed);
    } finally {
      setRewakeBusy(false);
    }
  }

  async function handleEnforce() {
    setEnforcing(true);
    setEnforceError("");
    try {
      await api.enableChannelEnforce();
      setConfirmEnforce(false);
      await refresh();
    } catch (err) {
      setEnforceError(requestFailureText(err, t.channel) || c.enforceFailed);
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
        <div className="profile-dd__field-label">{msg.channelJoined(joined.machines, joined.browsers)}</div>
        <div className="profile-dd__field-label">{status.enforce ? c.legacyRefused : c.legacyAccepted}</div>
        {status.serverFingerprint ? (
          <div className="profile-dd__hint">{`${c.serverKeyLabel} ${status.serverFingerprint.slice(0, 16)}…`}</div>
        ) : (
          <div className="profile-dd__hint">{c.channelDisabled}</div>
        )}
      </div>

      <div className="profile-dd__form">
        <div className="profile-dd__field-label">{c.devicesTitle}</div>
        {liveKeys.length + removedMachines.length === 0 && <div className="profile-dd__hint">{c.devicesEmpty}</div>}
      </div>
      {liveKeys.length + removedMachines.length > 0 && (
        <ul className="profile-dd__pk-list">
          {liveKeys.map((k) => (
            <li className="profile-dd__pk" key={k.keyId} data-testid={`channel-key-${k.keyId}`}>
              <span className="profile-dd__pk-name">{keyLabel(k)}</span>
              {k.keyId === ownKeyId && <span className="profile-dd__pk-flag">{c.thisBrowserFlag}</span>}
              {k.lastSeenTs !== null && (
                <span className="profile-dd__pk-meta">
                  {`${c.lastSeenLabel} ${formatAbsolute(k.lastSeenTs, nowSecs)}`}
                </span>
              )}
              {k.status === "pending" && <span className="profile-dd__pk-flag">{c.statusPending}</span>}
              <button
                type="button"
                className="profile-dd__theme-mini profile-dd__theme-mini--danger profile-dd__pk-delete"
                onClick={() => {
                  setRemoveError("");
                  setConfirmRemove(k.keyId);
                }}
              >
                {c.remove}
              </button>
            </li>
          ))}
          {removedMachines.map((id) => (
            <li className="profile-dd__pk" key={`removed-${id}`} data-testid={`channel-removed-machine-${id}`}>
              <span className="profile-dd__pk-name">{`${c.kindMachine} · ${name(id)}`}</span>
              <span className="profile-dd__pk-flag">{c.machineRemovedFlag}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="profile-dd__form">
        <div className="profile-dd__field-label">{c.rewakeTitle}</div>
        {legacy.length === 0 ? (
          <div className="profile-dd__hint">{c.rewakeNone}</div>
        ) : (
          <>
            <div className="profile-dd__hint">{legacy.map(name).join(", ")}</div>
            <div className="profile-dd__hint">{c.rewakeHint}</div>
            <button
              type="button"
              className="profile-dd__submit"
              data-testid="channel-rewake-all"
              disabled={rewakeBusy}
              onClick={() => void handleRewake()}
            >
              {rewakeBusy ? c.rewakeBusy : c.rewakeButton}
            </button>
          </>
        )}
        {rewakeNote && <div className="profile-dd__hint">{rewakeNote}</div>}
      </div>

      <div className="profile-dd__form">
        <div className="profile-dd__field-label">{c.enforceTitle}</div>
        {!status.enforce && status.serverFingerprint && (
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

      {confirmRemove !== null && (
        <ConfirmModal
          testId="channel-key-remove-confirm"
          danger
          busy={removing}
          cancelLabel={c.cancel}
          confirmLabel={c.remove}
          error={removeError || null}
          body={
            <>
              <div className="profile-dd__pk-name">
                {confirmRemove === ownKeyId ? c.browserForgetConfirmTitle : c.removeConfirmTitle}
              </div>
              <div>
                {confirmRemove === ownKeyId
                  ? status.enforce
                    ? c.browserForgetConfirmEnforce
                    : c.browserForgetConfirmBody
                  : removeTarget?.kind === "machine"
                    ? c.removeMachineConfirmBody
                    : c.removeConfirmBody}
              </div>
            </>
          }
          onCancel={() => setConfirmRemove(null)}
          onConfirm={() => void handleRemove(confirmRemove)}
        />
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
            <>
              <div className="profile-dd__field-label">{c.confirmJoined}</div>
              <ul>
                {liveKeys.length === 0 && <li>{c.confirmNone}</li>}
                {liveKeys.map((k) => (
                  <li key={k.keyId}>{keyLabel(k)}</li>
                ))}
              </ul>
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
              <ul>
                <li>{c.cRotate}</li>
                <li>{c.cOtherBrowsers}</li>
                <li>{c.cShare}</li>
                <li>{c.cInstall}</li>
                <li>{c.cOffline}</li>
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
