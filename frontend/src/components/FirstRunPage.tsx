import { useEffect, useState, type FormEvent } from "react";
import { useI18n, type Language } from "../i18n";
import { api } from "../api";
import { isHttpStatus, retryAfterSeconds } from "../api/errors";
import { signInMustNotGoDirect, type ChannelIncapability } from "../channel/browserChannel";
import { LoginBrand } from "./BrandLogo";
import { ChannelUnsupportedNotice } from "./ChannelUnsupportedNotice";
import "./login.css";

/**
 * First-run setup wall — shown ONLY in real-backend mode when NO owner
 * password exists yet (AuthGate branches on GET /api/auth/status). The owner
 * first picks the language on a bilingual card; the page switches to it, then
 * the owner pastes the one-shot claim token the server printed to its local
 * serve log / installer banner, picks a password, and POST /api/auth/activate
 * claims the server, stores the password and the language, and logs the
 * session in (api.activate persists the minted owner token). HONEST error
 * mapping: 401 → wrong claim token, 409 → someone already set a password
 * (offer login), 422/local → length or mismatch — never a fake success.
 *
 * One-click first run: serve auto-opens the browser at /?code=<claim token>
 * (server browser.go), so the token field prefills from the query string and,
 * once a language is picked, focus lands on the password field. The
 * code is scrubbed from the URL immediately (history.replaceState) so it
 * never lingers in the address bar or history.
 */
function readClaimCodeFromURL(): string {
  return (new URLSearchParams(window.location.search).get("code") ?? "").trim();
}
export function FirstRunPage({
  onSuccess,
  onGotoLogin,
  channelBlock = null,
}: {
  onSuccess: () => void;
  onGotoLogin: () => void;
  /** From AuthGate (channelSignInBlock): set, the page offers no way to activate. */
  channelBlock?: ChannelIncapability | null;
}) {
  const { t, msg, setLanguage } = useI18n();
  const [chosen, setChosen] = useState<Language | null>(null);
  const [claimToken, setClaimToken] = useState(readClaimCodeFromURL);
  const [prefilled] = useState(() => claimToken !== "");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<
    "" | "claim" | "short" | "mismatch" | "taken" | "throttled"
  >("");
  /** Seconds from a 429's Retry-After (the shared credential-attempt brake). */
  const [retryAfter, setRetryAfter] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!prefilled) return;
    const url = new URL(window.location.href);
    if (url.searchParams.has("code")) {
      url.searchParams.delete("code");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, [prefilled]);

  const filled = claimToken.trim() !== "" && password !== "" && confirm !== "";

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (busy || !filled || chosen === null) return;
    if (password.length < 8) {
      setError("short");
      return;
    }
    if (password !== confirm) {
      setError("mismatch");
      return;
    }
    setBusy(true);
    setError("");
    if (await signInMustNotGoDirect()) {
      window.location.reload();
      return;
    }
    try {
      await api.activate(claimToken.trim(), password, chosen);
      onSuccess();
    } catch (err) {
      if (isHttpStatus(err, 409)) setError("taken");
      else if (isHttpStatus(err, 422)) setError("short");
      // 429 is the credential-attempt brake: the claim token is now throttled
      // (it is a secret an unauthenticated caller submits, so it shares login's
      // budget). Without this branch a first-run owner who fumbled a few times
      // is told their CORRECT token is wrong, with no wait shown and no reason
      // to try the same token again.
      else if (isHttpStatus(err, 429)) {
        setRetryAfter(retryAfterSeconds(err));
        setError("throttled");
      } else setError("claim"); // 401 wrong claim token (or unreachable server)
      setBusy(false);
    }
  }

  const errorText = {
    "": "",
    throttled: msg.loginThrottled(retryAfter),
    claim: t.firstRun.errorClaim,
    short: t.firstRun.errorTooShort,
    mismatch: t.firstRun.errorMismatch,
    taken: t.firstRun.errorTaken,
  }[error];

  if (chosen === null) {
    const pick = (next: Language) => {
      setLanguage(next);
      setChosen(next);
    };
    return (
      <div className="login">
        <div className="login__card" role="group" aria-label={t.firstRun.chooseLanguage}>
          <LoginBrand />
          <p className="login__hint">{t.firstRun.chooseLanguage}</p>
          <button
            type="button"
            className="login__submit login__submit--secondary"
            lang="zh-Hant"
            onClick={() => pick("zh")}
          >
            {t.firstRun.languageZh}
          </button>
          <button
            type="button"
            className="login__submit login__submit--secondary"
            lang="en"
            onClick={() => pick("en")}
          >
            {t.firstRun.languageEn}
          </button>
        </div>
      </div>
    );
  }

  if (channelBlock) {
    return (
      <div className="login">
        <div className="login__card">
          <LoginBrand />
          <ChannelUnsupportedNotice reason={channelBlock} />
          <button type="button" className="login__link" onClick={() => setChosen(null)}>
            {t.firstRun.changeLanguage}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="login">
      <form className="login__card" aria-label={t.firstRun.submit} onSubmit={handleSubmit}>
        <LoginBrand />
        <p className="login__hint">{t.firstRun.intro}</p>

        <input
          className="login__input"
          type="text"
          value={claimToken}
          autoFocus={!prefilled}
          autoComplete="off"
          placeholder={t.firstRun.claimPlaceholder}
          aria-label={t.firstRun.claimPlaceholder}
          disabled={busy}
          onChange={(e) => {
            setClaimToken(e.target.value);
            if (error) setError("");
          }}
        />
        <input
          className="login__input"
          type="password"
          value={password}
          autoFocus={prefilled}
          autoComplete="new-password"
          placeholder={t.firstRun.passwordPlaceholder}
          aria-label={t.firstRun.passwordPlaceholder}
          disabled={busy}
          onChange={(e) => {
            setPassword(e.target.value);
            if (error) setError("");
          }}
        />
        <input
          className="login__input"
          type="password"
          value={confirm}
          autoComplete="new-password"
          placeholder={t.firstRun.confirmPlaceholder}
          aria-label={t.firstRun.confirmPlaceholder}
          disabled={busy}
          onChange={(e) => {
            setConfirm(e.target.value);
            if (error) setError("");
          }}
        />

        {error && <div className="login__error">{errorText}</div>}
        {error === "taken" && (
          <button type="button" className="login__link" onClick={onGotoLogin}>
            {t.firstRun.gotoLogin}
          </button>
        )}

        <button
          type="submit"
          className="login__submit"
          disabled={busy || !filled}
        >
          {busy ? t.firstRun.submitting : t.firstRun.submit}
        </button>
        <button
          type="button"
          className="login__link"
          disabled={busy}
          onClick={() => {
            setChosen(null);
            setError("");
          }}
        >
          {t.firstRun.changeLanguage}
        </button>
      </form>
    </div>
  );
}
