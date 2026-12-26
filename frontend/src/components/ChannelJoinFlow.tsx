import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useI18n } from "../i18n";
import type { Dict } from "../i18n/locales/zh";
import type { Messages as Msg } from "../i18n/compose";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import {
  channelSignInBlock,
  ChannelKeyStoreError,
  labelFromUserAgent,
  stationSaysChannelOnly,
  type ChannelIncapability,
} from "../channel/browserChannel";
import { joinReadiness, passwordJoin, WorkerRefusal, type JoinReadiness } from "../channel/passwordJoin";
import { finishPasskeyJoin, startPasskeyJoin, type PasskeyJoinStarted } from "../channel/passkeyJoin";
import { classifyBrowserError, getPasskeyAssertion, passkeysSupported } from "../lib/webauthn";
import { usePageMayUsePasskeys } from "../hooks/usePageMayUsePasskeys";
import { ChannelUnsupportedNotice } from "./ChannelUnsupportedNotice";
import { SignInError, StationUnreachableNotice } from "./ConsoleShellNotice";
import { PasskeySignInButton, SignInCard, SignInForm } from "./LoginPage";
import "./login.css";

const ANSWER_FAILED_KINDS = new Set(["join_reply", "join_server_key"]);
/** The worker kept the key of a join made in another tab since this page
 * loaded; a reload opens this tab with that join. */
const JOINED_IN_ANOTHER_TAB_KIND = "key_of_another_join";

function joinedInAnotherTab(err: unknown): boolean {
  return err instanceof WorkerRefusal && err.kind === JOINED_IN_ANOTHER_TAB_KIND;
}

/** What a throttled join reads as on the login wall. The worker passes on the
 * station's message, not its Retry-After header. */
function throttledText(err: WorkerRefusal, msg: Msg): string {
  const secs = Number(/retry in (\d+)s/.exec(err.message)?.[1]);
  return msg.loginThrottled(Number.isFinite(secs) && secs > 0 ? secs : 1);
}

function otherFailureText(err: unknown, t: Dict): string {
  // An answer from outside the channel is not proven to be the station's, so
  // the shell does not put its words on screen.
  if (CONSOLE_SHELL && err instanceof WorkerRefusal && err.status) {
    console.error("Console shell: the station refused the join.", err);
    return `${t.channelJoin.errorOther}${t.channel.requestTechnicalDetail}HTTP ${err.status}`;
  }
  const raw = String(err instanceof Error ? err.message : err);
  return `${t.channelJoin.errorOther}${t.channel.requestTechnicalDetail}${raw}`;
}

/** Why the join failed, in the login wall's words where it has them; what the
 * worker or the station said in English stays only as the technical detail of
 * the rest. */
function joinFailureText(err: unknown, t: Dict, msg: Msg, mfaRequired: boolean): string {
  const j = t.channelJoin;
  if (err instanceof WorkerRefusal) {
    const wrong = mfaRequired ? t.login.errorWithCode : t.login.error;
    if (err.kind === "join_auth") return wrong;
    if (joinedInAnotherTab(err)) return j.errorJoinedInAnotherTab;
    if (err.kind && ANSWER_FAILED_KINDS.has(err.kind)) return j.errorAnswerAltered;
    if (err.kind === "unreachable") return j.errorUnreachable;
    if (err.status === 401) return wrong;
    if (err.status === 429) return throttledText(err, msg);
  }
  return otherFailureText(err, t);
}

function passkeyJoinFailureText(err: unknown, t: Dict, msg: Msg, expired: boolean): string {
  const j = t.channelJoin;
  if (err instanceof WorkerRefusal) {
    if (joinedInAnotherTab(err)) return j.errorJoinedInAnotherTab;
    if (err.kind && ANSWER_FAILED_KINDS.has(err.kind)) return j.errorAnswerAltered;
    if (err.kind === "unreachable") return j.errorUnreachable;
    if (err.status === 401) return expired ? j.passkeyErrorExpired : t.login.passkeyFailed;
    if (err.status === 429) return throttledText(err, msg);
    if (err.status === 400) return j.passkeyErrorAddress;
  }
  return otherFailureText(err, t);
}

// The dialog needs time too: an answer that reaches the station after it
// forgot the join is refused like a wrong passkey.
const PASSKEY_JOIN_FRESH_MARGIN_MS = 60_000;
const PASSKEY_JOIN_MIN_REFRESH_MS = 30_000;

function fresh(s: PasskeyJoinStarted | null): s is PasskeyJoinStarted {
  return s !== null && Date.now() < s.expiresAt - PASSKEY_JOIN_FRESH_MARGIN_MS;
}

/** Keeps a started passkey join ready before the button is pressed: WebAuthn
 * may need the press's user activation (Safari), which a WebSocket and TLS
 * handshake after the press could outlast. Restarted before the station
 * forgets it while the page is visible, and on return to the page. */
function usePreparedPasskeyJoin(offered: boolean) {
  const prepared = useRef<PasskeyJoinStarted | null>(null);
  const inFlight = useRef<Promise<PasskeyJoinStarted> | null>(null);
  const timer = useRef(0);

  const restart = useCallback((): Promise<PasskeyJoinStarted> => {
    window.clearTimeout(timer.current);
    prepared.current = null;
    const p = startPasskeyJoin();
    inFlight.current = p;
    p.then(
      (s) => {
        if (inFlight.current !== p) return;
        inFlight.current = null;
        prepared.current = s;
        const wait = Math.max(s.expiresAt - PASSKEY_JOIN_FRESH_MARGIN_MS - Date.now(), PASSKEY_JOIN_MIN_REFRESH_MS);
        timer.current = window.setTimeout(() => {
          if (document.visibilityState === "visible") void restart().catch(() => undefined);
        }, wait);
      },
      () => {
        if (inFlight.current === p) inFlight.current = null;
      },
    );
    return p;
  }, []);

  useEffect(() => {
    if (!offered) return;
    void restart().catch(() => undefined);
    const onVisible = () => {
      if (document.visibilityState === "visible" && !inFlight.current && !fresh(prepared.current)) {
        void restart().catch(() => undefined);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(timer.current);
      prepared.current = null;
      inFlight.current = null;
    };
  }, [offered, restart]);

  return {
    /** The prepared join when it is still fresh; synchronous, so WebAuthn can
     * be called within the press. */
    ready: () => (fresh(prepared.current) ? prepared.current : null),
    /** One started now, or the one already on its way. */
    obtain: () => inFlight.current ?? restart(),
    /** The prepared join was used up; prepare the next one. */
    used: () => void restart().catch(() => undefined),
  };
}

/** The page an unjoined browser sees on a channel-only station: a password
 * join (OPAQUE, the password stays in this browser) or a passkey join, each of
 * which also signs it in. `instructions` is the blocked-page text, kept for a
 * station that cannot join by password yet. */
export function ChannelJoinFlow({ instructions }: { instructions: ReactNode }) {
  const { t, msg, adoptStationLanguage } = useI18n();
  const j = t.channelJoin;
  const [ready, setReady] = useState<JoinReadiness | null>(null);
  const [readyError, setReadyError] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [enforceOff, setEnforceOff] = useState(false);
  const [block, setBlock] = useState<ChannelIncapability | null>(null);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyError, setPasskeyError] = useState("");
  const [passkeyCancelled, setPasskeyCancelled] = useState(false);
  const [offerReload, setOfferReload] = useState(false);
  // Offered by host and enforce mode alone, never by whether a passkey exists,
  // and also while password joining is not ready or disabled.
  const pageMayUsePasskeys = usePageMayUsePasskeys();
  const passkeyOffered = pageMayUsePasskeys && !!ready?.passkeyJoinAvailable && passkeysSupported() && !block && !enforceOff;
  const passkeyJoin = usePreparedPasskeyJoin(passkeyOffered);

  const readReadiness = useCallback(
    () =>
      joinReadiness().then(
        async (r) => {
          const blocked = await channelSignInBlock(!r.passwordJoinDisabled);
          // This page stands in for the login wall, which is where the
          // station's language is otherwise adopted.
          adoptStationLanguage(r.displayLanguage);
          setBlock(blocked);
          setReadyError("");
          setReady(r);
          return r;
        },
        (err: unknown) => {
          setReadyError(String(err));
          return null;
        },
      ),
    [adoptStationLanguage],
  );

  useEffect(() => {
    void readReadiness();
  }, [readReadiness]);

  async function joinWithPasskey() {
    setPasskeyBusy(true);
    setPasskeyError("");
    setPasskeyCancelled(false);
    setOfferReload(false);
    setError("");
    const failed = async (err: unknown, text: string, prepareNext = false) => {
      if (!(await stationTurnedEnforceOff(err))) {
        // The station has taken the join_id, whether or not it accepted it.
        if (prepareNext) passkeyJoin.used();
        setPasskeyError(text);
        setOfferReload(joinedInAnotherTab(err));
      }
      setPasskeyBusy(false);
    };
    let started: PasskeyJoinStarted;
    let credential: Record<string, unknown>;
    try {
      started = passkeyJoin.ready() ?? (await passkeyJoin.obtain());
    } catch (err) {
      if (err instanceof ChannelKeyStoreError) {
        setBlock("key-store");
        setPasskeyBusy(false);
        return;
      }
      await failed(err, passkeyJoinFailureText(err, t, msg, false));
      return;
    }
    try {
      credential = await getPasskeyAssertion(started.options);
    } catch (err) {
      const outcome = classifyBrowserError(err);
      if (outcome === "cancelled") {
        setPasskeyCancelled(true);
        setPasskeyBusy(false);
        return;
      }
      await failed(err, outcome === "noToJSON" ? t.login.passkeyNoToJSON : t.login.passkeyFailed);
      return;
    }
    try {
      await finishPasskeyJoin(started, credential, labelFromUserAgent());
      window.location.reload();
    } catch (err) {
      const expired = Date.now() >= started.expiresAt;
      await failed(err, passkeyJoinFailureText(err, t, msg, expired), true);
    }
  }

  /** Enforce mode can be turned off after this page loaded (a 409): the page
   * then says so instead of the station's words. */
  async function stationTurnedEnforceOff(err: unknown): Promise<boolean> {
    const conflict = err instanceof WorkerRefusal && err.status === 409;
    if (conflict && (await stationSaysChannelOnly()) === false) {
      setEnforceOff(true);
      return true;
    }
    return false;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setPasskeyError("");
    setPasskeyCancelled(false);
    setOfferReload(false);
    setError("");
    try {
      await passwordJoin(password, totp.trim(), labelFromUserAgent());
      setPassword("");
      // Reload so the worker takes over with the new key and the console
      // opens with the token the join brought back.
      window.location.reload();
    } catch (err) {
      if (err instanceof ChannelKeyStoreError) {
        setBlock("key-store");
        setBusy(false);
        return;
      }
      // The station's password record can go away after this page loaded
      // (also a 409): read again, so the page says why.
      if (await stationTurnedEnforceOff(err)) {
        setBusy(false);
        return;
      }
      const conflict = err instanceof WorkerRefusal && err.status === 409;
      const now = conflict ? await joinReadiness().catch(() => null) : null;
      if (now) setReady(now);
      if (!now || (now.passwordJoinAvailable && !now.passwordJoinDisabled)) {
        // The shell cannot read enforce mode, but with a usable password record
        // it is the only thing left that answers 409.
        setError(CONSOLE_SHELL && now ? t.consoleShell.errorEnforceOff : joinFailureText(err, t, msg, !!ready?.mfaRequired));
        setOfferReload(joinedInAnotherTab(err));
      }
      setBusy(false);
    }
  }

  const joinNotices = (
    <>
      {passkeyCancelled && <div className="login__hint">{t.login.passkeyCancelled}</div>}
      {passkeyError && <SignInError>{passkeyError}</SignInError>}
      {offerReload && (
        <button type="button" className="login__submit" onClick={() => window.location.reload()}>
          {j.reload}
        </button>
      )}
    </>
  );
  const passkeyButton = passkeyOffered && (
    <PasskeySignInButton busy={passkeyBusy} disabled={busy || passkeyBusy} onPress={() => void joinWithPasskey()} />
  );

  if (enforceOff) {
    return (
      <SignInCard testId="channel-join">
        <div className="login__hint">{j.enforceOff}</div>
        <button type="button" className="login__submit" onClick={() => window.location.reload()}>
          {j.reload}
        </button>
      </SignInCard>
    );
  }
  if (ready?.passwordJoinDisabled) {
    return (
      <SignInCard testId="channel-join">
        {/* The instructions do not hold when the identity key is the part
            that failed (no browser can then join, by sign-in or otherwise),
            and this flag does not say which part failed. */}
        <div className="login__hint">{j.disabled}</div>
        {joinNotices}
        {passkeyButton}
      </SignInCard>
    );
  }
  if (block) {
    return (
      <SignInCard testId="channel-join">
        <ChannelUnsupportedNotice reason={block} />
      </SignInCard>
    );
  }
  if (ready && !ready.passwordJoinAvailable) {
    return (
      <SignInCard testId="channel-join">
        <div className="login__hint">{j.noRecord}</div>
        <div className="login__hint">{instructions}</div>
        {joinNotices}
        {passkeyButton}
      </SignInCard>
    );
  }

  return (
    <SignInForm
      // Remounted once the status arrives: the password field starts disabled,
      // and a disabled field does not take the autofocus the login wall's has.
      key={ready ? "ready" : "loading"}
      testId="channel-join"
      password={password}
      onPasswordChange={setPassword}
      mfaRequired={!!ready?.mfaRequired}
      code={totp}
      onCodeChange={setTotp}
      fieldsDisabled={busy || !ready}
      busy={busy}
      passkeyBusy={passkeyBusy}
      submitDisabled={busy || passkeyBusy || !ready || password === "" || (ready.mfaRequired && totp.trim() === "")}
      onSubmit={(e) => void submit(e)}
      onPasskey={passkeyOffered ? () => void joinWithPasskey() : undefined}
      notices={
        <>
          {readyError && (
            <>
              {CONSOLE_SHELL ? (
                <StationUnreachableNotice />
              ) : (
                <SignInError>{`${j.statusUnreadable}${t.channel.requestTechnicalDetail}${readyError}`}</SignInError>
              )}
              <button type="button" className="login__submit" onClick={() => void readReadiness()}>
                {t.channel.retry}
              </button>
            </>
          )}
          {error && <SignInError>{error}</SignInError>}
          {joinNotices}
        </>
      }
    />
  );
}
