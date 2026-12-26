import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type { McpConnection, McpPermissions } from "../api/adapter";
import { stationPublicOrigin } from "../consoleShell/station";
import { formatAbsolute } from "../lib/dateFormat";
import { useMembers } from "../hooks/useMembers";
import { useWindowActive } from "../hooks/useWindowActive";
import { Breadcrumbs, type Crumb } from "./Breadcrumbs";
import { McpPermissionFields } from "./McpPermissionFields";
import "./settings.css";
import "./mcp-consent.css";

/** 設定 › 整合 › 透過 MCP 連接 OffiCraft: the address to give an AI tool, and what each tool the
 * owner allowed may do. */
export function McpIntegrationPage({ crumbs }: { crumbs: Crumb[] }) {
  const { t } = useI18n();
  const a = t.aiTools;
  const { members } = useMembers({ showsUnread: false });
  const [list, setList] = useState<McpConnection[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [copied, setCopied] = useState(false);
  const address = `${stationPublicOrigin()}/mcp`;

  // Allow is pressed in another tab: read again when the owner comes back.
  const active = useWindowActive();
  useEffect(() => {
    api.listMcpConnections().then(
      (next) => {
        setList(next);
        setError("");
      },
      () => setError(a.loadError),
    );
  }, [active, a]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setError(a.copyError);
    }
  }

  async function act(id: string, run: () => Promise<McpConnection[]>, failed: string) {
    setBusy(id);
    setError("");
    try {
      setList(await run());
    } catch {
      setError(failed);
    } finally {
      setBusy("");
    }
  }

  const change = (id: string, next: Partial<McpPermissions> & { memberIds?: string[] }) =>
    act(
      id,
      async () => {
        const saved = await api.updateMcpConnection(id, next);
        return (list ?? []).map((c) => (c.id === id ? saved : c));
      },
      a.saveError,
    );

  const now = Math.floor(Date.now() / 1000);
  const choosable = members.filter((m) => m.kind === "staff").map((m) => ({ id: m.id, name: m.name }));
  return (
    <div className="settings">
      <Breadcrumbs items={crumbs} />
      <h1 className="settings__title settings__title--doc">{a.title}</h1>
      <div className="param-card mcp-tool">
        <p className="mcp-tool__note">{a.intro}</p>
        <div className="mcp-tool__address">
          <code>{address}</code>
          <button type="button" className="btn btn--accent-ghost" onClick={() => void copy()}>
            {copied ? a.copied : a.copy}
          </button>
        </div>
      </div>
      {error && <div className="set-error">{error}</div>}
      <div className="set-group-label">{a.connected}</div>
      {list?.length === 0 && <p className="mcp-tool__note">{a.empty}</p>}
      {list?.map((c) => (
        <div className="param-card mcp-tool" key={c.id} data-testid={`ai-tool-${c.id}`}>
          <div className="mcp-tool__head">
            <div>
              <div className="mcp-tool__name">{c.clientName || t.mcpConsent.unnamedTool}</div>
              <p className="mcp-tool__used">
                {a.lastUsed(c.lastUsedTs === 0 ? null : formatAbsolute(c.lastUsedTs, now))}
              </p>
            </div>
            <button
              type="button"
              className="btn btn--danger-ghost"
              disabled={busy === c.id}
              onClick={() => void act(c.id, () => api.disconnectMcpTool(c.id), a.disconnectError)}
            >
              {a.disconnect}
            </button>
          </div>
          <McpPermissionFields
            permissions={c.permissions}
            onPermissions={(next) => void change(c.id, next)}
            members={choosable}
            chosen={c.members.map((m) => m.id)}
            onChosen={(memberIds) => void change(c.id, { memberIds })}
            disabled={busy === c.id}
          />
          <p className="mcp-tool__note">{a.appliesNext}</p>
        </div>
      ))}
    </div>
  );
}
