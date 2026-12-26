import { useI18n } from "../i18n";
import type { McpMember, McpPermissions } from "../api/adapter";
import "./mcp-consent.css";

const PERMISSIONS = ["canSend", "canReadMessages", "canReadCards"] as const;

/** What one AI tool may do, and with which members: the same check boxes on the
 * Allow page and in Settings. */
export function McpPermissionFields({
  permissions,
  onPermissions,
  members,
  chosen,
  onChosen,
  disabled = false,
}: {
  permissions: McpPermissions;
  onPermissions: (change: Partial<McpPermissions>) => void;
  members: McpMember[];
  chosen: string[];
  onChosen: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const { t } = useI18n();
  const a = t.aiTools;
  return (
    <>
      <fieldset className="mcp-choices" disabled={disabled}>
        <legend>{a.permissionsLabel}</legend>
        {PERMISSIONS.map((key) => (
          <label key={key}>
            <input
              type="checkbox"
              checked={permissions[key]}
              onChange={(e) => onPermissions({ [key]: e.target.checked })}
            />
            {a[key]}
          </label>
        ))}
      </fieldset>
      <fieldset className="mcp-choices" disabled={disabled}>
        <legend>{a.membersLabel}</legend>
        {members.map((m) => (
          <label key={m.id}>
            <input
              type="checkbox"
              checked={chosen.includes(m.id)}
              onChange={(e) =>
                onChosen(e.target.checked ? [...chosen, m.id] : chosen.filter((id) => id !== m.id))
              }
            />
            {m.name}
          </label>
        ))}
      </fieldset>
    </>
  );
}
