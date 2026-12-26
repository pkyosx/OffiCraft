import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { McpConsent, McpPermissions } from "../api/adapter";
import { McpPermissionFields } from "./McpPermissionFields";
import { isHttpStatus } from "../api/errors";
import { useI18n } from "../i18n";
import { LoginBrand } from "./BrandLogo";
import "./mcp-consent.css";

type Failure = "bad" | "other";

function failureOf(err: unknown): Failure {
  if (isHttpStatus(err, 400)) return "bad";
  return "other";
}

/** The owner's answer to an AI tool that asks to talk to members: which ones,
 * and whether it may read their replies. */
export function McpConsentPage({
  query,
  goTo = (url) => window.location.replace(url),
}: {
  query: string;
  goTo?: (url: string) => void;
}) {
  const { t } = useI18n();
  const c = t.mcpConsent;
  const [consent, setConsent] = useState<McpConsent | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const [chosen, setChosen] = useState<string[]>([]);
  const [permissions, setPermissions] = useState<McpPermissions>({
    canSend: true,
    canReadMessages: false,
    canReadCards: false,
  });

  useEffect(() => {
    document.title = c.pageTitle;
  }, [c]);

  const load = useCallback(() => {
    let alive = true;
    setFailure(null);
    api
      .answerMcpConsent(query)
      .then((next) => {
        if (alive) setConsent(next);
      })
      .catch((err) => {
        if (alive) setFailure(failureOf(err));
      });
    return () => {
      alive = false;
    };
  }, [query]);
  useEffect(load, [load]);

  async function answer(decision: "allow" | "deny") {
    setBusy(true);
    try {
      const said =
        decision === "allow"
          ? ({ decision, memberIds: chosen, permissions } as const)
          : ({ decision } as const);
      goTo((await api.answerMcpConsent(query, said)).redirectUrl);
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
            {failure === "bad" ? c.badRequest : c.failed}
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
          {c.title(consent.clientName || c.unnamedTool)}
        </h1>
        <McpPermissionFields
          permissions={permissions}
          onPermissions={(change) => setPermissions({ ...permissions, ...change })}
          members={consent.members}
          chosen={chosen}
          onChosen={setChosen}
        />
        <p>{c.readNote}</p>
        <p>{c.cannot}</p>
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
            disabled={busy || chosen.length === 0}
            onClick={() => void answer("allow")}
          >
            {c.allow}
          </button>
        </div>
      </div>
    </main>
  );
}
