import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { ChannelKeyStoreError, forgetThisBrowser, labelFromUserAgent } from "../channel/browserChannel";
import { joinReadiness, markJoinApproved, passwordJoin, pollJoinStatus, type JoinReadiness } from "../channel/passwordJoin";
import "./login.css";
import "./channelJoin.css";

const POLL_MS = 3000;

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
  const { t } = useI18n();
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
    joinReadiness().then(setReady, (err: unknown) => setReadyError(String(err)));
  }, [code]);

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
      const text = String(err instanceof Error ? err.message : err);
      setError(err instanceof ChannelKeyStoreError ? `${t.channel.browserKeyStoreFailed}${text}` : text);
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
        {ready && !ready.passwordJoinAvailable ? (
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
