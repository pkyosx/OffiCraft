import { useCallback, useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { ApiError, isHttpStatus, serverMessageOf } from "../api/errors";
import { useI18n } from "../i18n";
import { api } from "../api";
import {
  browserChannelState,
  CHANNEL_STATE_EVENT,
  channelReloadReason,
  subscribeReloadForChannel,
  type BrowserChannelState,
} from "../channel/browserChannel";
import { useChannelStatus } from "../hooks/useChannelStatus";
import { useDeveloperMode } from "../hooks/useDeveloperMode";
import { useMachines } from "../hooks/useMachines";
import { useMembers } from "../hooks/useMembers";
import type { ChannelStatusView, Member } from "../types";
import { ConsolePageSection } from "./ConsolePageSection";
import { InfoHint } from "./InfoHint";
import { InstantHint } from "./InstantHint";
import { legacyMemberHint, unjoinedMachineHint } from "./ChannelMarks";
import { AlertTriangleIcon, ChevronLeftIcon, CircleCheckIcon, ServerIcon, ShieldIcon, UserIcon } from "./icons";
import "./profile-dropdown.css";

// The member the server asks for help (seedMiraID in ocserverd); the name on
// the button is whatever the roster calls it.
const ASSISTANT_ID = "mira";

/** "cannot-join": this browser cannot hold a channel key (no service worker,
 * or no key storage); a reload does not change that. */
type BrowserShown = "protected" | "needs-reload" | "cannot-join";

function shownFor(st: BrowserChannelState): BrowserShown {
  if (st.state === "active") return "protected";
  if (st.state === "not-joined" && (st.reason === "unsupported" || st.reason === "key-store")) return "cannot-join";
  return "needs-reload";
}

/** How this browser's requests travel, as its service worker says; null until
 * it has answered. A page waiting for a reload into the channel sends nothing
 * through it, whatever the worker says. */
function useBrowserShown(): BrowserShown | null {
  const [st, setSt] = useState<BrowserChannelState | null>(null);
  const reloadReason = useSyncExternalStore(subscribeReloadForChannel, channelReloadReason);
  const refresh = useCallback(() => {
    void browserChannelState().then(setSt);
  }, []);
  useEffect(() => {
    refresh();
    window.addEventListener(CHANNEL_STATE_EVENT, refresh);
    return () => window.removeEventListener(CHANNEL_STATE_EVENT, refresh);
  }, [refresh]);
  if (reloadReason) return "needs-reload";
  return st ? shownFor(st) : null;
}

/** Whether only the server host can make password joining work; null until
 * read. Read again with every channel status while `needed`, since a server
 * restart changes it. A failed read keeps the last answer. */
function usePasswordJoinDisabled(status: ChannelStatusView | null, needed: boolean) {
  const [disabled, setDisabled] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!needed) return;
    let stale = false;
    api.getAuthStatus().then(
      (next) => {
        if (stale) return;
        setDisabled(next.passwordJoinDisabled);
        setFailed(false);
      },
      () => {
        if (!stale) setFailed(true);
      },
    );
    return () => {
      stale = true;
    };
  }, [status, needed]);
  return { disabled, failed: failed && disabled === null };
}

function EnforceForm({ refresh }: { refresh: () => Promise<ChannelStatusView | null> }) {
  const { t } = useI18n();
  const c = t.channel;
  const p = t.profile;
  const [password, setPassword] = useState("");
  const [enforcing, setEnforcing] = useState(false);
  const [wrongPassword, setWrongPassword] = useState(false);
  const [refusal, setRefusal] = useState("");

  async function handleEnforce(e: FormEvent) {
    e.preventDefault();
    if (enforcing || !password) return;
    setEnforcing(true);
    setWrongPassword(false);
    setRefusal("");
    try {
      await api.enableChannelEnforce(password);
      setPassword("");
      await refresh();
    } catch (err) {
      if (isHttpStatus(err, 401)) {
        setWrongPassword(true);
        return;
      }
      // A 409 is either something that left the channel since the status was
      // read (the list shows it) or a refusal the list cannot explain, such as
      // this browser not going through the channel: that one shows the server's
      // reason.
      const next = isHttpStatus(err, 409) ? await refresh() : null;
      if (!next || (!next.enforce && next.migrationComplete)) {
        setRefusal(serverMessageOf(err) || c.enforceFailed);
      }
    } finally {
      setEnforcing(false);
    }
  }

  return (
    <form className="profile-dd__channel-enforce" data-testid="channel-enforce-form" onSubmit={handleEnforce}>
      <div className="profile-dd__hint">{c.enforcePasswordPrompt}</div>
      <input
        className="profile-dd__input"
        type="password"
        autoComplete="current-password"
        placeholder={p.currentPasswordPlaceholder}
        aria-label={p.currentPasswordPlaceholder}
        value={password}
        disabled={enforcing}
        onChange={(e) => {
          setPassword(e.target.value);
          setWrongPassword(false);
          setRefusal("");
        }}
      />
      {wrongPassword && (
        <div className="profile-dd__error" role="alert">
          {p.pwdErrorCurrent}
        </div>
      )}
      <button
        type="submit"
        className="profile-dd__submit"
        data-testid="channel-enforce"
        disabled={enforcing || !password}
      >
        {c.enforceButton}
      </button>
      {refusal && (
        <div className="profile-dd__hint" data-testid="channel-enforce-error" role="alert">
          {refusal}
        </div>
      )}
    </form>
  );
}

function WaitingNames({ status, members }: { status: ChannelStatusView; members: Member[] }) {
  const { t } = useI18n();
  const { machines } = useMachines();
  const machineOf = (memberId: string) => {
    const m = members.find((x) => x.id === memberId);
    return m ? (m.machine ?? m.desiredMachineId) : undefined;
  };
  return (
    <ul className="profile-dd__channel-names" data-testid="channel-waiting-list">
      {status.unmigratedMachines.map((x) => (
        <li key={x.machineId}>
          <InstantHint
            hint={unjoinedMachineHint(t, status, x.reason, machines.find((m) => m.machineId === x.machineId)?.online ?? true)}
            className="profile-dd__channel-name"
            data-testid="channel-waiting-machine"
          >
            <span className="profile-dd__channel-icon" aria-hidden="true">
              <ServerIcon size={12} />
            </span>
            {x.name}
          </InstantHint>
        </li>
      ))}
      {status.unmigratedMembers.map((x) => (
        <li key={x.memberId}>
          <InstantHint
            hint={legacyMemberHint(t, status, machineOf(x.memberId))}
            className="profile-dd__channel-name"
            data-testid="channel-waiting-member"
          >
            <span className="profile-dd__channel-icon" aria-hidden="true">
              <UserIcon size={12} />
            </span>
            {x.name}
          </InstantHint>
        </li>
      ))}
    </ul>
  );
}

/** 頭像選單 › 帳號安全 › 加密通道. There is deliberately no way to stop
 * enforcing here: that is only the server host's CLI. */
export function ChannelPanel({ onBack }: { onBack: () => void }) {
  const { t, msg } = useI18n();
  const c = t.channel;
  const { status, error, refresh } = useChannelStatus();
  const browser = useBrowserShown();
  const developerMode = useDeveloperMode();
  const { members, loading: rosterLoading, error: rosterError } = useMembers({ showsUnread: false });
  const assistant = members.find((m) => m.id === ASSISTANT_ID)?.name || ASSISTANT_ID;
  // An id on the button is not a name: no button until the roster has loaded,
  // and none when it has no assistant. A roster that failed to load is not
  // "no assistant".
  const rosterHasAssistant = members.some((m) => m.id === ASSISTANT_ID);
  const [asking, setAsking] = useState(false);
  const [askResult, setAskResult] = useState("");
  const ready = !!status && !status.enforce && status.channelAvailable && status.migrationComplete;
  const { disabled: passwordJoinDisabled, failed: passwordJoinUnread } = usePasswordJoinDisabled(status, ready);

  async function handleAsk() {
    setAsking(true);
    setAskResult("");
    try {
      const outcome = await api.askChannelMigrationAssistant();
      if (outcome === "not_needed") {
        setAskResult(c.askNotNeeded);
        await refresh();
      } else if (outcome === "sent") {
        setAskResult(msg.channelAskSent(assistant));
      } else if (outcome === "already_sent") {
        setAskResult(msg.channelAskAlreadySent(assistant));
      } else {
        setAskResult(`${c.askFailed}${outcome}`);
      }
    } catch (err) {
      setAskResult(err instanceof ApiError && err.status === 409 ? c.askNoAssistant : `${c.askFailed}${serverMessageOf(err)}`);
    } finally {
      setAsking(false);
    }
  }

  const head = (
    <div className="profile-dd__channel-head" data-testid="channel-head">
      <button type="button" className="profile-dd__back" onClick={onBack}>
        <ChevronLeftIcon size={16} />
        <span>{c.menuTitle}</span>
      </button>
      {status && browser === "protected" && (
        <InstantHint
          hint={c.browserProtected}
          className="profile-dd__channel-shield"
          data-testid="channel-browser-protected"
          role="img"
          aria-label={c.browserProtected}
        >
          <ShieldIcon size={14} />
        </InstantHint>
      )}
      <InfoHint about={c.menuTitle} hint={c.about} />
    </div>
  );

  if (!status) {
    return (
      <>
        {head}
        {error && (
          <div className="profile-dd__form">
            <div className="profile-dd__error">{c.loadFailed}</div>
            <button type="button" className="profile-dd__submit" onClick={() => void refresh()}>
              {c.retry}
            </button>
          </div>
        )}
      </>
    );
  }

  const unmigrated = !status.enforce && status.channelAvailable && !status.migrationComplete;
  return (
    <>
      {head}
      <div className="profile-dd__form profile-dd__channel" data-testid="channel-panel">
        <div className="profile-dd__hint">{c.summary}</div>

        {browser === "needs-reload" && (
          <div className="profile-dd__channel-browser" data-testid="channel-browser-reload">
            <span className="profile-dd__channel-icon profile-dd__channel-icon--caution" aria-hidden="true">
              <AlertTriangleIcon size={14} />
            </span>
            <span className="profile-dd__channel-browser-label">{c.browserLabel}</span>
            <span className="profile-dd__channel-browser-state">{c.browserNeedsReload}</span>
            <button type="button" className="profile-dd__channel-reload" onClick={() => window.location.reload()}>
              {c.blockedReload}
            </button>
          </div>
        )}

        {!status.enforce && !status.channelAvailable && <div className="profile-dd__hint">{c.channelDisabled}</div>}

        {status.enforce && (
          <div className="profile-dd__channel-enforced" data-testid="channel-enforced">
            <span className="profile-dd__channel-icon profile-dd__channel-icon--ok" aria-hidden="true">
              <CircleCheckIcon size={14} />
            </span>
            {c.enforced}
          </div>
        )}

        {unmigrated && (
          <div className="profile-dd__channel-waiting" data-testid="channel-waiting">
            <div className="profile-dd__hint">{c.waitingFor}</div>
            <WaitingNames status={status} members={members} />
            {rosterHasAssistant ? (
              <button
                type="button"
                className="profile-dd__submit"
                data-testid="channel-ask-assistant"
                disabled={asking}
                onClick={() => void handleAsk()}
              >
                {msg.channelAskAssistant(assistant)}
              </button>
            ) : (
              !rosterLoading &&
              !rosterError && (
                <div className="profile-dd__hint" data-testid="channel-no-assistant">
                  {c.noAssistantOnRoster}
                </div>
              )
            )}
            {askResult && (
              <div className="profile-dd__hint" data-testid="channel-ask-result" role="status">
                {askResult}
              </div>
            )}
          </div>
        )}

        {ready && browser === "protected" && passwordJoinUnread && (
          <>
            <div className="profile-dd__error">{c.loadFailed}</div>
            <button type="button" className="profile-dd__submit" onClick={() => void refresh()}>
              {c.retry}
            </button>
          </>
        )}

        {ready && browser === "protected" && passwordJoinDisabled === true && (
          <div className="profile-dd__hint" data-testid="channel-password-join-disabled">
            {c.passwordJoinDisabled}
          </div>
        )}

        {ready && browser === "protected" && passwordJoinDisabled === false && <EnforceForm refresh={refresh} />}

        {ready && browser !== null && browser !== "protected" && (
          <div className="profile-dd__hint" data-testid="channel-enforce-not-via">
            {c.notViaChannelCannotEnforce}
          </div>
        )}

        {/* One that is on stays, or it could not be turned off. */}
        {status.consolePage && (developerMode || status.consolePage.enabled) && (
          <ConsolePageSection page={status.consolePage} enforce={status.enforce} refresh={refresh} />
        )}
      </div>
    </>
  );
}
