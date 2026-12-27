import { useState, type FormEvent, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { login, passkeyLogin } from "../api/auth";
import { isHttpStatus, retryAfterSeconds } from "../api/errors";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { signInMustNotGoDirect, type ChannelIncapability } from "../channel/browserChannel";
import {
  classifyBrowserError,
  getPasskeyAssertion,
  localhostAlternative,
  passkeysSupported,
} from "../lib/webauthn";
import { usePageMayUsePasskeys } from "../hooks/usePageMayUsePasskeys";
import { LoginBrand } from "./BrandLogo";
import { ChannelUnsupportedNotice } from "./ChannelUnsupportedNotice";
import { SignInError } from "./ConsoleShellNotice";
import { ConsoleShellStation } from "./ConsoleShellStation";
import "./login.css";

/** Why a `?login=` link did not log in: refused (throttledFor null) or braked. */
export type LoginLinkFailure = { throttledFor: number | null };

/**
 * Owner login wall — shown ONLY in real-backend mode when no token exists
 * (AuthGate owns that decision; mock mode never renders this). Submits the
 * deploy password — plus a TOTP code when the server says one is required — to
 * POST /api/login; on success the server-minted owner token is persisted
 * (api/auth.login) and onSuccess() lets AuthGate boot the app.
 * HONEST: a wrong credential yields a 401 → inline error, no entry, no fake token.
 *
 * 🔴 THE ERROR WORDING IS A SECURITY DECISION, NOT A COPY CHOICE. The server
 * answers ONE indistinguishable 401 for "wrong password" and "wrong code",
 * because naming the failing half would confirm a correct password to an
 * attacker who has guessed only that half. This wall therefore CANNOT know
 * which field is wrong, and says so honestly by naming both — rather than
 * guessing at one and sending the owner to re-type the field that was fine.
 *
 * `mfaRequired` arrives from the PUBLIC /api/auth/status probe, which is the
 * only way to render the right fields before anyone holds a token.
 */
export function LoginPage({
  onSuccess,
  mfaRequired = false,
  refreshMfaRequired,
  loginLinkFailure = null,
  passkeyLoginAvailable: passkeyOfferedByStation = false,
  channelBlock = null,
}: {
  onSuccess: () => void;
  mfaRequired?: boolean;
  /** Re-read the public auth probe; resolves to whether a code is required NOW.
   * Called only when a login is refused while this wall shows no code field —
   * see the 401 branch below. */
  refreshMfaRequired?: () => Promise<boolean>;
  /** A `?login=` link that did not log in on the way here (AuthGate). */
  loginLinkFailure?: LoginLinkFailure | null;
  /** From the public auth probe: whether this host can offer passkey sign-in. */
  passkeyLoginAvailable?: boolean;
  /** From AuthGate (channelSignInBlock): set, the wall offers no way to sign in. */
  channelBlock?: ChannelIncapability | null;
}) {
  const { t, msg } = useI18n();
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState(false);
  /** Seconds to wait, from a 429's Retry-After. null = not throttled. */
  const [throttledFor, setThrottledFor] = useState<number | null>(
    loginLinkFailure?.throttledFor ?? null,
  );
  /** Set when a refused login turned out to be a MISSING code, not a wrong
   * password — the wall was out of date and has just grown its code field. */
  const [codeNowRequired, setCodeNowRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const [passkeyOutcome, setPasskeyOutcome] = useState<"" | "cancelled" | "noToJSON" | "failed">("");
  const browserSupportsPasskeys = passkeysSupported();
  const passkeyLoginAvailable = usePageMayUsePasskeys() && passkeyOfferedByStation;
  const showPasskey = passkeyLoginAvailable && browserSupportsPasskeys;
  const showUnsupportedHint = passkeyLoginAvailable && !browserSupportsPasskeys;
  const showLocalhostHint =
    !CONSOLE_SHELL && !passkeyLoginAvailable && window.location.hostname === "127.0.0.1";

  function clearErrors() {
    if (error) setError(false);
    if (throttledFor !== null) setThrottledFor(null);
    if (codeNowRequired) setCodeNowRequired(false);
    if (passkeyOutcome) setPasskeyOutcome("");
  }

  async function handlePasskey() {
    if (busy || passkeyBusy) return;
    setPasskeyBusy(true);
    setError(false);
    setThrottledFor(null);
    setCodeNowRequired(false);
    setPasskeyOutcome("");
    if (await signInMustNotGoDirect()) {
      window.location.reload();
      return;
    }
    try {
      await passkeyLogin(getPasskeyAssertion);
      onSuccess();
    } catch (err) {
      if (isHttpStatus(err, 429)) setThrottledFor(retryAfterSeconds(err));
      else {
        const outcome = classifyBrowserError(err);
        setPasskeyOutcome(outcome === "cancelled" || outcome === "noToJSON" ? outcome : "failed");
      }
      setPasskeyBusy(false);
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy || !password || (mfaRequired && !code)) return;
    setBusy(true);
    setError(false);
    setThrottledFor(null);
    setCodeNowRequired(false);
    if (await signInMustNotGoDirect()) {
      window.location.reload();
      return;
    }
    try {
      await login(password, mfaRequired ? code : undefined);
      onSuccess();
    } catch (err) {
      // 429 is the credential-attempt brake, NOT a wrong credential — telling
      // the owner "wrong password" here would send them chasing a typo that
      // does not exist.
      if (isHttpStatus(err, 429)) {
        setThrottledFor(retryAfterSeconds(err));
      } else if (!mfaRequired && refreshMfaRequired && (await refreshMfaRequired())) {
        // 🔴 THE WALL WAS OUT OF DATE, not the password. Being refused while
        // showing no code field is exactly what a stale wall looks like — the
        // factor was armed on another device, or the first-paint probe failed
        // and left the default. Re-probing turns a permanent "wrong password"
        // dead end (escapable only by reloading, which nothing on screen
        // suggests) into a code field and a sentence saying why it appeared.
        setCodeNowRequired(true);
      } else {
        setError(true);
      }
      // The password is cleared but the code is NOT: a TOTP code is short-lived,
      // so the owner's next attempt needs a fresh one anyway, and wiping the
      // field they just read off their phone is the more annoying half.
      setPassword("");
      setBusy(false);
    }
  }

  if (channelBlock) {
    return (
      <SignInCard>
        <ChannelUnsupportedNotice reason={channelBlock} />
      </SignInCard>
    );
  }

  return (
    <SignInForm
      password={password}
      onPasswordChange={(v) => {
        setPassword(v);
        clearErrors();
      }}
      mfaRequired={mfaRequired}
      code={code}
      onCodeChange={(v) => {
        setCode(v);
        clearErrors();
      }}
      fieldsDisabled={busy}
      busy={busy}
      passkeyBusy={passkeyBusy}
      submitDisabled={busy || passkeyBusy || !password || (mfaRequired && !code)}
      onSubmit={handleSubmit}
      onPasskey={showPasskey ? () => void handlePasskey() : undefined}
      notices={
        <>
          {loginLinkFailure !== null && loginLinkFailure.throttledFor === null && (
            <SignInError>{t.login.loginLinkInvalid}</SignInError>
          )}
          {throttledFor !== null && (
            <SignInError>{msg.loginThrottled(throttledFor)}</SignInError>
          )}
          {codeNowRequired && (
            <SignInError>{t.login.codeNowRequired}</SignInError>
          )}
          {error && (
            <SignInError>
              {mfaRequired ? t.login.errorWithCode : t.login.error}
            </SignInError>
          )}
          {passkeyOutcome === "cancelled" && (
            <div className="login__hint">{t.login.passkeyCancelled}</div>
          )}
          {passkeyOutcome === "failed" && (
            <SignInError>{t.login.passkeyFailed}</SignInError>
          )}
          {passkeyOutcome === "noToJSON" && (
            <SignInError>{t.login.passkeyNoToJSON}</SignInError>
          )}
        </>
      }
      footer={
        <>
          {showUnsupportedHint && <div className="login__hint">{t.login.passkeyUnsupported}</div>}
          {showLocalhostHint && (
            <div className="login__hint">{msg.passkeyIpHint(localhostAlternative())}</div>
          )}
        </>
      }
    />
  );
}

/** The sign-in card without the form: the wordmark, then whatever stands in
 * for the form. */
export function SignInCard({ testId, children }: { testId?: string; children: ReactNode }) {
  return (
    <div className="login" data-testid={testId}>
      <div className="login__card">
        <LoginBrand />
        <ConsoleShellStation />
        {children}
      </div>
    </div>
  );
}

export function PasskeySignInButton({
  busy,
  disabled,
  onPress,
}: {
  busy: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      className="login__submit login__submit--secondary"
      disabled={disabled}
      onClick={onPress}
    >
      {busy ? t.login.passkeyWaiting : t.login.passkeySubmit}
    </button>
  );
}

/** The sign-in form as the login wall shows it. The page a browser that has
 * not joined the encrypted channel sees renders the same form, so the two
 * cannot drift apart. */
export function SignInForm({
  testId,
  password,
  onPasswordChange,
  mfaRequired,
  code,
  onCodeChange,
  fieldsDisabled,
  busy,
  passkeyBusy,
  submitDisabled,
  onSubmit,
  onPasskey,
  notices,
  footer,
}: {
  testId?: string;
  password: string;
  onPasswordChange: (value: string) => void;
  mfaRequired: boolean;
  code: string;
  onCodeChange: (value: string) => void;
  fieldsDisabled: boolean;
  busy: boolean;
  passkeyBusy: boolean;
  submitDisabled: boolean;
  onSubmit: (e: FormEvent) => void;
  /** Set, the passkey button is shown. */
  onPasskey?: () => void;
  /** Errors and notices, between the fields and the submit button. */
  notices?: ReactNode;
  footer?: ReactNode;
}) {
  const { t } = useI18n();
  // With a finger as the pointer, focusing the password opens the on-screen
  // keyboard over the passkey button. The console shell learns only after the
  // first render whether it can show that button, too late for autoFocus.
  const keyboardWouldCoverPasskey =
    (!!onPasskey || CONSOLE_SHELL) &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(pointer: coarse)").matches;
  return (
    <div className="login" data-testid={testId}>
      <form className="login__card" aria-label={t.login.submit} onSubmit={onSubmit}>
        <LoginBrand />
        <ConsoleShellStation />

        <input
          className="login__input"
          type="password"
          value={password}
          autoFocus={!keyboardWouldCoverPasskey}
          autoComplete="current-password"
          placeholder={t.login.passwordPlaceholder}
          aria-label={t.login.passwordPlaceholder}
          disabled={fieldsDisabled}
          onChange={(e) => onPasswordChange(e.target.value)}
        />

        {mfaRequired && (
          <>
            <input
              className="login__input"
              type="text"
              value={code}
              // one-time-code lets password managers and iOS/Android autofill
              // offer the code straight from the authenticator.
              autoComplete="one-time-code"
              inputMode="numeric"
              placeholder={t.login.codePlaceholder}
              aria-label={t.login.codePlaceholder}
              disabled={fieldsDisabled}
              onChange={(e) => onCodeChange(e.target.value)}
            />
            <div className="login__hint">{t.login.codeHint}</div>
          </>
        )}

        {notices}

        <button type="submit" className="login__submit" disabled={submitDisabled}>
          {busy ? t.login.submitting : t.login.submit}
        </button>

        {onPasskey && (
          <PasskeySignInButton busy={passkeyBusy} disabled={busy || passkeyBusy} onPress={onPasskey} />
        )}
        {footer}
      </form>
    </div>
  );
}
