import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type { McpConnection, McpConnectionChange, McpMember } from "../api/adapter";
import { stationPublicOrigin } from "../consoleShell/station";
import { formatAbsolute } from "../lib/dateFormat";
import { useMembers } from "../hooks/useMembers";
import { useWindowActive } from "../hooks/useWindowActive";
import { Breadcrumbs, type Crumb } from "./Breadcrumbs";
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

  const change = (id: string, next: McpConnectionChange) =>
    act(
      id,
      async () => {
        const saved = await api.updateMcpConnection(id, next);
        return (list ?? []).map((c) => (c.id === id ? saved : c));
      },
      a.saveError,
    );

  const now = Math.floor(Date.now() / 1000);
  const staff = members.filter((m) => m.kind === "staff");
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
          <AccessFields
            connection={c}
            staff={staff}
            onChange={(next) => void change(c.id, next)}
            disabled={busy === c.id}
          />
          <p className="mcp-tool__note">{a.appliesNext}</p>
        </div>
      ))}
    </div>
  );
}

/** What one tool may do, and with which members. */
function AccessFields({
  connection: c,
  staff,
  onChange,
  disabled,
}: {
  connection: McpConnection;
  staff: McpMember[];
  onChange: (change: McpConnectionChange) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const a = t.aiTools;
  const picked = c.members.map((m) => m.id);
  return (
    <>
      <fieldset className="mcp-choices" disabled={disabled}>
        <legend>{a.permissionsLabel}</legend>
        <label>
          <input type="checkbox" checked={c.canRead} onChange={(e) => onChange({ canRead: e.target.checked })} />
          <ChoiceText name={a.read} detail={a.readDetail} />
        </label>
        <label>
          <input type="checkbox" checked={c.canWrite} onChange={(e) => onChange({ canWrite: e.target.checked })} />
          <ChoiceText name={a.write} detail={a.writeDetail} />
        </label>
      </fieldset>
      <fieldset className="mcp-choices" disabled={disabled}>
        <legend>{a.membersLabel}</legend>
        <label>
          <input
            type="radio"
            name={`mcp-members-${c.id}`}
            checked={c.allMembers}
            onChange={() => onChange({ allMembers: true })}
          />
          <ChoiceText name={a.allMembers} detail={a.allMembersDetail} />
        </label>
        <label>
          <input
            type="radio"
            name={`mcp-members-${c.id}`}
            checked={!c.allMembers}
            onChange={() => onChange({ allMembers: false })}
          />
          <ChoiceText name={a.pickMembers} />
        </label>
        {!c.allMembers && (
          <div className="mcp-choices__picks">
            {staff.map((m) => (
              <label key={m.id}>
                <input
                  type="checkbox"
                  checked={picked.includes(m.id)}
                  onChange={(e) =>
                    onChange({ memberIds: e.target.checked ? [...picked, m.id] : picked.filter((id) => id !== m.id) })
                  }
                />
                <ChoiceText name={m.name} />
              </label>
            ))}
            <label>
              <input
                type="checkbox"
                checked={c.allOutsource}
                onChange={(e) => onChange({ allOutsource: e.target.checked })}
              />
              <ChoiceText name={a.allOutsource} detail={a.allOutsourceDetail} />
            </label>
          </div>
        )}
      </fieldset>
    </>
  );
}

function ChoiceText({ name, detail }: { name: string; detail?: string }) {
  return (
    <span className="mcp-choices__text">
      {name}
      {detail && <small>{detail}</small>}
    </span>
  );
}
