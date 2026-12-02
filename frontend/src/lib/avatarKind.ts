import type { AvatarKind, AvatarState, AvatarStateKind } from "./themeBundle";
import type { MemberActivity, MemberAvatarStateUrls, MemberLifecycle } from "../types";

/** The role avatar kind of a member-like row: an outsource worker (id "ow-…"
 * or kind "outsource") → "outsource"; an assistant-role member → "assistant";
 * anyone else → "staff". The owner is not a member and never routes here. */
export function avatarKindForMember(m: {
  id?: string;
  kind?: string;
  role?: string;
}): AvatarStateKind {
  if (m.id?.startsWith("ow-") || m.kind === "outsource") return "outsource";
  if (m.role === "assistant") return "assistant";
  return "staff";
}

/** Everything Avatar needs to draw one person. `state` picks the per-state
 * images; null or absent draws the default ones. */
export interface AvatarSource {
  kind: AvatarKind | null;
  src?: string;
  stateSrcs?: MemberAvatarStateUrls;
  state?: AvatarState | null;
}

/** The activity state whose image a member shows: only an online member with a
 * reported activity has one. Waking, stopping, offline, stopped and "status
 * unknown" all show the default image (owner ruling). */
export function avatarStateFor(
  presence: MemberLifecycle | string | undefined,
  activity: MemberActivity | null | undefined,
): AvatarState | null {
  return presence === "online" && activity ? activity.state : null;
}

/** The default avatar of a member row, whatever its activity. Every screen
 * outside the office chat area draws this one. */
export function memberDefaultAvatar(m: {
  id?: string;
  kind?: string;
  role?: string;
  avatarUrl?: string;
}): AvatarSource {
  return { kind: avatarKindForMember(m), src: m.avatarUrl };
}

/** The office chat area's avatar of a member row (staff `lifecycle` or worker
 * `presence`): it follows the member's activity state. Pass the row a live
 * roster hook keeps. */
export function memberAvatar(m: {
  id?: string;
  kind?: string;
  role?: string;
  avatarUrl?: string;
  avatarStateUrls?: MemberAvatarStateUrls;
  activity?: MemberActivity | null;
  lifecycle?: MemberLifecycle;
  presence?: MemberLifecycle | string;
}): AvatarSource {
  return {
    ...memberDefaultAvatar(m),
    stateSrcs: m.avatarStateUrls,
    state: avatarStateFor(m.lifecycle ?? m.presence, m.activity),
  };
}
