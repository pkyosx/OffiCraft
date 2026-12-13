/**
 * Shared presence badge — the SINGLE place that renders a member's live
 * presence line: the 5-state lifecycle dot (the sole VISUAL carrier of
 * presence — its colour distinguishes offline/waking/online-awake/stopping/
 * stopped), the warning exclamation when there is one (a machine reporting
 * the runtime logged out, or the member's model calls failing), and the role.
 *
 * WHY the trim (Seth 定案): presence used to be expressed THREE times on one
 * line — the dot, a status word (`t.lifecycle.status[visual]`, e.g.
 * "Online · Awake"), AND a last-seen subtitle ("Last seen X" / "Never
 * online"). All three said the same "is the member online" thing → redundant;
 * worse, an online member still read "Never online" (a matching last-seen was
 * dishonest for a live member). Now the dot's colour is the only presence
 * signal and the text is just the role — no status word, no last-seen.
 *
 * The member's name is rendered on the identity line by the caller (not here).
 */
import { useI18n } from "../i18n";
import type { Dict } from "../i18n/locales/zh";
import type { Member } from "../types";
import { LifecycleDot, presenceVisual } from "./LifecycleDot";
import type { LifecycleVisualStatus } from "./LifecycleDot";
import { RuntimeLoginWarningMark } from "./RuntimeLoginWarningMark";
import { ChannelLegacyMemberMark } from "./ChannelMarks";
import { UserGearIcon } from "./icons";

/** Map the REAL five-state lifecycle onto the one-per-state visual union the
 * lifecycle dot consumes. Thin member-shaped wrapper over the ONE shared
 * derivation (`presenceVisual`, LifecycleDot.tsx) the 外包 surfaces also use —
 * the mapping itself is written exactly once (T-59d6). */
export function lifecycleVisual(member: Member): LifecycleVisualStatus {
  return presenceVisual(member.lifecycle);
}

// i18n label for a known seed key; a CUSTOM role (M2-2, open key space)
// falls back to its server-resolved title, then the raw key (honest, never
// blank chrome).
export function roleLabel(t: Dict, member: Pick<Member, "role" | "roleName">): string {
  return (t.office.role as Record<string, string>)[member.role] ?? (member.roleName || member.role);
}

/** `dot={false}` on the surfaces whose avatar carries the dot (PresenceAvatar):
 * the badge is then only the warning mark and the role. `onOpenRole` turns the
 * role into a bordered pill button that opens its definition. */
export function PresenceBadge({
  member,
  dot = true,
  onOpenRole,
}: {
  member: Member;
  dot?: boolean;
  onOpenRole?: () => void;
}) {
  const { t } = useI18n();
  const visual = lifecycleVisual(member);
  const role = roleLabel(t, member);
  return (
    <span className="presence-badge">
      {dot && <LifecycleDot status={visual} />}
      <RuntimeLoginWarningMark
        warnings={member.runtimeLoginWarnings}
        modelCallWarnings={member.modelCallWarnings}
      />
      <ChannelLegacyMemberMark
        memberId={member.id}
        presence={member.lifecycle}
        machineId={member.machine ?? member.desiredMachineId}
      />
      {/* Role only — presence itself is carried entirely by the dot's colour.
       * No status word, no last-seen (that was the triple-expressed-presence
       * redundancy + the "online yet Never online" bug). */}
      {onOpenRole ? (
        <button
          type="button"
          className="presence-badge__role"
          aria-label={t.mp.roleLink(role)}
          title={t.chat.roleSettingsLink}
          data-testid="mp-role-settings"
          onClick={onOpenRole}
        >
          <span>{role}</span>
          <UserGearIcon size={13} />
        </button>
      ) : (
        <span className="presence-badge__sub">{role}</span>
      )}
    </span>
  );
}
