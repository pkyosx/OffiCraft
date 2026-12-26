import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { McpConsent, McpConsentRequest } from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { useI18n } from "../i18n";
import { LoginBrand } from "./BrandLogo";
import "./mcp-consent.css";

type Failure = "gone" | "bad" | "other";

function failureOf(err: unknown): Failure {
  if (isHttpStatus(err, 404)) return "gone";
  if (isHttpStatus(err, 400)) return "bad";
  return "other";
}

/** The owner's answer to an AI tool that asks to send messages to a member. */
export function McpConsentPage({
  request,
  goTo = (url) => window.location.replace(url),
}: {
  request: McpConsentRequest;
  goTo?: (url: string) => void;
}) {
  const { t } = useI18n();
  const c = t.mcpConsent;
  const [consent, setConsent] = useState<McpConsent | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = c.pageTitle;
  }, [c]);

  const load = useCallback(() => {
    let alive = true;
    setFailure(null);
    api
      .answerMcpConsent(request)
      .then((next) => {
        if (alive) setConsent(next);
      })
      .catch((err) => {
        if (alive) setFailure(failureOf(err));
      });
    return () => {
      alive = false;
    };
  }, [request]);
  useEffect(load, [load]);

  async function answer(decision: "allow" | "deny") {
    setBusy(true);
    try {
      goTo((await api.answerMcpConsent(request, decision)).redirectUrl);
    } catch (err) {
      setFailure(failureOf(err));
      setBusy(false);
    }
  }

  if (failure !== null) {
    return (
      <main className="login">
        <div className="login__card mcp-consent" data-testid="mcp-consent-failed">
          <LoginBrand />
          <h1 className="mcp-consent__title">{c.failedTitle}</h1>
          <p>
            {failure === "gone"
              ? c.endpointGone
              : failure === "bad"
                ? c.badRequest
                : c.failed}
          </p>
          {failure === "other" && (
            <div className="mcp-consent__actions">
              <button type="button" className="btn" onClick={load}>
                {c.retry}
              </button>
            </div>
          )}
        </div>
      </main>
    );
  }
  if (consent === null) return null; // one round trip, no flash

  return (
    <main className="login">
      <div className="login__card mcp-consent" data-testid="mcp-consent">
        <LoginBrand />
        <h1 className="mcp-consent__title">
          {c.title(consent.clientName || c.unnamedTool, consent.memberName)}
        </h1>
        <p>
          <strong>{c.canLabel}</strong>
          {c.can}
          <br />
          <strong>{c.cannotLabel}</strong>
          {c.cannot}
        </p>
        <p>
          {c.returnLead}
          <strong>{consent.redirectHost}</strong>
          {c.returnTail}
        </p>
        <p>{c.disconnectHint}</p>
        <div className="mcp-consent__actions">
          <button
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => void answer("deny")}
          >
            {c.deny}
          </button>
          <button
            type="button"
            className="btn mcp-consent__allow"
            disabled={busy}
            onClick={() => void answer("allow")}
          >
            {c.allow}
          </button>
        </div>
      </div>
    </main>
  );
}
