import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useI18n } from "../i18n";
import type { Dict } from "../i18n/locales/zh";
import {
  channelSignInBlock,
  ChannelKeyStoreError,
  labelFromUserAgent,
  stationSaysChannelOnly,
  type ChannelIncapability,
} from "../channel/browserChannel";
import { joinReadiness, passwordJoin, WorkerRefusal, type JoinReadiness } from "../channel/passwordJoin";
import { ChannelUnsupportedNotice } from "./ChannelUnsupportedNotice";
import "./login.css";
import "./channelJoin.css";

const ANSWER_FAILED_KINDS = new Set(["join_reply", "join_server_key"]);

/** Why the join failed, in the console's language; what the worker or the
 * station said in English stays only as the technical detail of the rest. */
function joinFailureText(err: unknown, t: Dict): string {
  const j = t.channelJoin;
  const raw = String(err instanceof Error ? err.message : err);
  if (err instanceof WorkerRefusal) {
    if (err.kind === "join_auth") return j.errorWrongPassword;
    if (err.kind && ANSWER_FAILED_KINDS.has(err.kind)) return j.errorAnswerAltered;
    if (err.status === 401) return j.errorRefused;
    if (err.status === 429) return j.errorThrottled;
  }
  return `${j.errorOther}${t.channel.requestTechnicalDetail}${raw}`;
}

/** The page an unjoined browser sees on a channel-only station: a password
 * join (OPAQUE, the password stays in this browser) that also signs it in.
 * `instructions` is the blocked-page text, kept for a station that cannot
 * join by password yet. */
export function ChannelJoinFlow({ instructions }: { instructions: ReactNode }) {
  const { t, adoptStationLanguage } = useI18n();
  const j = t.channelJoin;
  const [ready, setReady] = useState<JoinReadiness | null>(null);
  const [readyError, setReadyError] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [enforceOff, setEnforceOff] = useState(false);
  const [block, setBlock] = useState<ChannelIncapability | null>(null);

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

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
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
      // Enforce mode can be turned off, or the station's password record go
      // away, after this page loaded (both a 409): read again, so the page
      // says why instead of the station's words.
      const conflict = err instanceof WorkerRefusal && err.status === 409;
      if (conflict && (await stationSaysChannelOnly()) === false) {
        setEnforceOff(true);
        setBusy(false);
        return;
      }
      const now = conflict ? await joinReadiness().catch(() => null) : null;
      if (now) setReady(now);
      if (!now || (now.passwordJoinAvailable && !now.passwordJoinDisabled)) setError(joinFailureText(err, t));
      setBusy(false);
    }
  }

  return (
    <div className="login" data-testid="channel-join">
      <form className="login__card" onSubmit={(e) => void submit(e)}>
        <div className="login__hint channel-join__title" role="heading" aria-level={1}>{j.title}</div>
        {enforceOff ? (
          <>
            <div className="login__hint">{j.enforceOff}</div>
            <button type="button" className="login__submit" onClick={() => window.location.reload()}>
              {j.reload}
            </button>
          </>
        ) : ready?.passwordJoinDisabled ? (
          // The instructions do not hold when the identity key is the part
          // that failed (no browser can then join, by sign-in or otherwise),
          // and this flag does not say which part failed.
          <div className="login__hint">{j.disabled}</div>
        ) : block ? (
          <ChannelUnsupportedNotice reason={block} />
        ) : ready && !ready.passwordJoinAvailable ? (
          <>
            <div className="login__hint">{j.noRecord}</div>
            <div className="login__hint">{instructions}</div>
          </>
        ) : (
          <>
            <div className="login__hint">{j.intro}</div>
            {readyError && (
              <>
                <div className="login__error">{`${j.failed}${readyError}`}</div>
                <button type="button" className="login__submit" onClick={() => void readReadiness()}>
                  {t.channel.retry}
                </button>
              </>
            )}
            <label className="login__hint channel-join__label">
              {j.password}
              <input
                className="login__input"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={busy || !ready}
                autoFocus
              />
            </label>
            {ready?.mfaRequired && (
              <label className="login__hint channel-join__label">
                {j.code}
                <input
                  className="login__input"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={totp}
                  onChange={(e) => setTotp(e.target.value)}
                  disabled={busy}
                />
              </label>
            )}
            {error && <div className="login__error">{`${j.failed}${error}`}</div>}
            <button type="submit" className="login__submit" disabled={busy || !ready || password === "" || (ready.mfaRequired && totp.trim() === "")}>
              {busy ? j.working : j.submit}
            </button>
          </>
        )}
      </form>
    </div>
  );
}
