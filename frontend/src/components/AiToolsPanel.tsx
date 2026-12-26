import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type { McpConnection } from "../api/adapter";
import { stationPublicOrigin } from "../consoleShell/station";
import { formatAbsolute } from "../lib/dateFormat";
import { useWindowActive } from "../hooks/useWindowActive";
import "./profile-dropdown.css";

/** 頭像選單 › 帳號安全 › AI 工具連接: the address to give a tool, and the tools
 * the owner allowed. */
export function AiToolsPanel() {
  const { t } = useI18n();
  const a = t.aiTools;
  const [list, setList] = useState<McpConnection[] | null>(null);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const address = `${stationPublicOrigin()}/mcp`;

  // Allow is pressed in another tab: read again when the owner comes back.
  const active = useWindowActive();
  useEffect(() => {
    if (!active) return;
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

  async function disconnect(id: string) {
    setError("");
    try {
      setList(await api.disconnectMcpTool(id));
    } catch {
      setError(a.disconnectError);
    }
  }

  const now = Math.floor(Date.now() / 1000);
  return (
    <>
      <div className="profile-dd__form">
        <div className="profile-dd__hint">{a.intro}</div>
        <code className="profile-dd__code">{address}</code>
        <button type="button" className="profile-dd__submit" onClick={() => void copy()}>
          {copied ? a.copied : a.copy}
        </button>
        {error && <div className="profile-dd__error">{error}</div>}
      </div>
      {list?.length === 0 && <div className="profile-dd__hint profile-dd__pk-pad">{a.empty}</div>}
      {list !== null && list.length > 0 && (
        <ul className="profile-dd__pk-list">
          {list.map((c) => (
            <li className="profile-dd__pk" key={c.id} data-testid={`ai-tool-${c.id}`}>
              <span className="profile-dd__pk-name">{c.clientName || t.mcpConsent.unnamedTool}</span>
              <span className="profile-dd__pk-meta">{a.members(c.members.map((m) => m.name))}</span>
              <span className="profile-dd__pk-meta">{c.canRead ? a.canRead : a.cannotRead}</span>
              <span className="profile-dd__pk-meta">
                {a.lastUsed(c.lastUsedTs === 0 ? null : formatAbsolute(c.lastUsedTs, now))}
              </span>
              <button
                type="button"
                className="profile-dd__submit profile-dd__submit--danger"
                onClick={() => void disconnect(c.id)}
              >
                {a.disconnect}
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
