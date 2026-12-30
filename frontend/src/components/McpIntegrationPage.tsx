import { useEffect, useState, type SetStateAction } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type { McpConnection, McpConnectionChange } from "../api/adapter";
import type { Member } from "../types";
import { formatAbsolute } from "../lib/dateFormat";
import { useMembers } from "../hooks/useMembers";
import { useWindowActive } from "../hooks/useWindowActive";
import { Breadcrumbs, type Crumb } from "./Breadcrumbs";
import { FilterLayerContext } from "./FilterPanel";
import { BotIcon } from "./icons";
import { InlineEdit } from "./InlineEdit";
import { TitleWithInfo } from "./InfoHint";
import { MultiSelectFilter } from "./MultiSelectFilter";
import "./settings.css";
import "./tasks.css";
import "./mcp-integration.css";

const NAME_MAX = 60;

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
  const [mfaOff, setMfaOff] = useState(false);
  const address = `${window.location.origin}/mcp`;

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
  useEffect(() => {
    let cancelled = false;
    api.getMfaState().then(
      (mfa) => !cancelled && setMfaOff(!mfa.enrolled),
      () => !cancelled && setMfaOff(true),
    );
    return () => {
      cancelled = true;
    };
  }, [active]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setError(a.copyError);
    }
  }

  async function act(id: string, run: () => Promise<SetStateAction<McpConnection[] | null>>, failed: string) {
    setBusy(id);
    setError("");
    try {
      setList(await run());
      return true;
    } catch {
      setError(failed);
      return false;
    } finally {
      setBusy("");
    }
  }

  const change = (id: string, next: McpConnectionChange) =>
    act(
      id,
      async () => {
        const saved = await api.updateMcpConnection(id, next);
        return (cur) => (cur ?? []).map((c) => (c.id === id ? saved : c));
      },
      a.saveError,
    );

  const now = Math.floor(Date.now() / 1000);
  const staff = members.filter((m) => m.kind === "staff");
  return (
    <div className="settings">
      <Breadcrumbs items={crumbs} />
      <h1 className="settings__title settings__title--doc">{a.title}</h1>
      <div className="set-group-label">
        <TitleWithInfo title={a.address} hint={a.addressHint} />
      </div>
      <div className="param-card">
        <div className="param-row">
          <code className="param-row__body mcp-tool__address">{address}</code>
          <button type="button" className="btn btn--accent-ghost" onClick={() => void copy()}>
            {copied ? a.copied : a.copy}
          </button>
        </div>
      </div>
      <p className="mcp-tool__sub">{a.addressPublic(mfaOff)}</p>
      {error && <div className="set-error">{error}</div>}
      <div className="set-group-label">{a.connected}</div>
      {list?.length === 0 && <p className="mcp-tool__sub">{a.empty}</p>}
      {list?.map((c) => {
        const name = c.clientName || t.mcpConsent.unnamedTool;
        return (
          <div className="param-card" key={c.id} data-testid={`ai-tool-${c.id}`}>
            <div className="param-row">
              <span className="set-entry__icon set-entry__icon--blue">
                <BotIcon size={18} />
              </span>
              <div className="param-row__body">
                <InlineEdit
                  value={c.clientName}
                  displayValue={name}
                  onCommit={(clientName) => change(c.id, { clientName })}
                  placeholder={a.renamePlaceholder}
                  ariaLabel={a.rename}
                  maxLength={NAME_MAX}
                  displayClassName="param-row__name mcp-tool__name"
                />
                <span className="mcp-tool__sub">{a.connectedAt(formatAbsolute(c.createdTs, now))}</span>
                <span className="mcp-tool__sub">
                  {a.lastUsed(c.lastUsedTs === 0 ? null : formatAbsolute(c.lastUsedTs, now))}
                </span>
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
          </div>
        );
      })}
    </div>
  );
}

const ALL = "all";
const OUTSOURCE = "outsource";

/** What one tool may do, and with which members, in the words of the allow page. */
function AccessFields({
  connection: c,
  staff,
  onChange,
  disabled,
}: {
  connection: McpConnection;
  staff: Member[];
  onChange: (change: McpConnectionChange) => void;
  disabled: boolean;
}) {
  const { t } = useI18n();
  const a = t.aiTools;
  const picked = c.members.map((m) => m.id);
  const who = c.allMembers
    ? a.allMembers
    : a.covers([...c.members.map((m) => m.name), ...(c.allOutsource ? [a.allOutsource] : [])]) || a.noMembers;

  function pick(next: Set<string>) {
    if (c.allMembers) {
      // Naming someone means only them; unticking "all" goes back to the earlier picks.
      const one = [...next].find((id) => id !== ALL);
      if (one === undefined) onChange({ allMembers: false });
      else onChange({ allMembers: false, allOutsource: one === OUTSOURCE, memberIds: one === OUTSOURCE ? [] : [one] });
    } else if (next.has(ALL)) onChange({ allMembers: true });
    else onChange({ allOutsource: next.has(OUTSOURCE), memberIds: [...next].filter((id) => id !== OUTSOURCE) });
  }

  return (
    <fieldset className="mcp-access" disabled={disabled}>
      <div className="param-row mcp-access__checks">
        <label>
          <input type="checkbox" checked={c.canRead} onChange={() => onChange({ canRead: !c.canRead })} />
          <b>{a.read}</b>
          <span>{a.covers(c.readable.map((what) => a.kinds[what]))}</span>
        </label>
        <label>
          <input type="checkbox" checked={c.canWrite} onChange={() => onChange({ canWrite: !c.canWrite })} />
          <b>{a.write}</b>
          <span>{a.covers(c.writable.map((what) => a.kinds[what]))}</span>
        </label>
      </div>
      <div className="param-row mcp-access__who">
        <span className="param-row__name">{a.canTalkTo}</span>
        <FilterLayerContext.Provider value={true}>
          <MultiSelectFilter
            noun={a.canTalkTo}
            allLabel={a.noMembers}
            summary={who}
            alignEnd
            options={[
              { value: ALL, label: a.allMembers },
              ...staff.map((m) => ({ value: m.id, label: m.name })),
              { value: OUTSOURCE, label: a.allOutsource },
            ]}
            selected={new Set(c.allMembers ? [ALL] : [...picked, ...(c.allOutsource ? [OUTSOURCE] : [])])}
            onChange={pick}
            testId={`mcp-members-${c.id}`}
          />
        </FilterLayerContext.Provider>
      </div>
    </fieldset>
  );
}
