import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useI18n } from "../i18n";
import type { Dict } from "../i18n/locales/zh";
import { ChannelKeyStoreError, forgetThisBrowser, labelFromUserAgent } from "../channel/browserChannel";
import {
  joinReadiness,
  markJoinApproved,
  passwordJoin,
  pollJoinStatus,
  WorkerRefusal,
  type JoinReadiness,
} from "../channel/passwordJoin";
import "./login.css";
import "./channelJoin.css";

const POLL_MS = 3000;

const ANSWER_FAILED_KINDS = new Set(["join_reply", "join_code_mismatch", "join_server_key"]);

/** Why the join failed, in the console's language; what the worker or the
 * station said in English stays only as the technical detail of the rest. */
function joinFailureText(err: unknown, t: Dict): string {
  const j = t.channelJoin;
  const raw = String(err instanceof Error ? err.message : err);
  if (err instanceof ChannelKeyStoreError) return `${t.channel.browserKeyStoreFailed}${raw}`;
  if (err instanceof WorkerRefusal) {
    if (err.kind === "join_auth") return j.errorWrongPassword;
    if (err.kind && ANSWER_FAILED_KINDS.has(err.kind)) return j.errorAnswerAltered;
    if (err.status === 401) return j.errorRefused;
    if (err.status === 429) return j.errorThrottled;
  }
  return `${j.errorOther}${t.channel.requestTechnicalDetail}${raw}`;
}

/** The page an unjoined browser sees on a channel-only station: a password
 * join (OPAQUE, the password stays in this browser), then a wait for a device
 * that has already joined to approve it. `instructions` is the existing
 * blocked-page text, kept for a station that cannot join by password yet. */
export function ChannelJoinFlow({
  pending,
  code: pendingCode,
  instructions,
}: {
  pending: boolean;
  code: string;
  instructions: ReactNode;
}) {
  const { t, adoptStationLanguage } = useI18n();
  const j = t.channelJoin;
  const [code, setCode] = useState(pending ? pendingCode : "");
  const [ready, setReady] = useState<JoinReadiness | null>(null);
  const [readyError, setReadyError] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [rejected, setRejected] = useState(false);

  useEffect(() => {
    if (code) return;
    // This page stands in for the login wall, which is where the station's
    // language is otherwise adopted; the cache it writes also carries the
    // waiting page, whose key may reach nothing but its status poll.
    joinReadiness().then(
      (r) => {
        adoptStationLanguage(r.displayLanguage);
        setReady(r);
      },
      (err: unknown) => setReadyError(String(err)),
    );
  }, [code, adoptStationLanguage]);

  useEffect(() => {
    if (!pending || rejected) return;
    let stop = false;
    const tick = async () => {
      try {
        const st = await pollJoinStatus();
        if (stop) return;
        if (st === "active") {
          await markJoinApproved();
          window.location.reload();
          return;
        }
        if (st === "rejected") {
          setRejected(true);
          return;
        }
      } catch {
        // A dropped poll is retried; nothing is sent outside the channel.
      }
      if (!stop) window.setTimeout(() => void tick(), POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
    };
  }, [pending, rejected]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const c = await passwordJoin(password, totp.trim(), labelFromUserAgent());
      setPassword("");
      setCode(c);
      // Reload so the worker takes over with the new key; the guard brings the
      // page back here as "waiting for approval".
      window.location.reload();
    } catch (err) {
      setError(joinFailureText(err, t));
      setBusy(false);
    }
  }

  async function startOver() {
    await forgetThisBrowser().catch(() => undefined);
    window.location.reload();
  }

  if (code) {
    return (
      <div className="login" data-testid="channel-join-wait">
        <div className="login__card">
          <div className="login__hint channel-join__title" role="heading" aria-level={1}>{rejected ? j.rejected : j.waitTitle}</div>
          {!rejected && <div className="login__hint">{j.waitBody}</div>}
          <div className="login__hint">{j.codeLabel}</div>
          <div className="channel-join__code" data-testid="channel-join-code">{`${code.slice(0, 3)} ${code.slice(3)}`}</div>
          {rejected ? (
            <button type="button" className="login__submit" onClick={() => void startOver()}>
              {j.startOver}
            </button>
          ) : (
            <div className="login__hint">{j.waitChecking}</div>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="login" data-testid="channel-join">
      <form className="login__card" onSubmit={(e) => void submit(e)}>
        <div className="login__hint channel-join__title" role="heading" aria-level={1}>{j.title}</div>
        {ready?.passwordJoinDisabled ? (
          // The instructions do not hold when the identity key is the part
          // that failed (no browser can then join, by sign-in or otherwise),
          // and this flag does not say which part failed.
          <div className="login__hint">{j.disabled}</div>
        ) : ready && !ready.passwordJoinAvailable ? (
          <>
            <div className="login__hint">{j.noRecord}</div>
            <div className="login__hint">{instructions}</div>
          </>
        ) : (
          <>
            <div className="login__hint">{j.intro}</div>
            {readyError && <div className="login__error">{`${j.failed}${readyError}`}</div>}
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
            <button type="submit" className="login__submit" disabled={busy || !ready || password === ""}>
              {busy ? j.working : j.submit}
            </button>
          </>
        )}
      </form>
    </div>
  );
}
