import type { Member } from "../types";
import { refreshRoster, useRoster, type RosterInterest } from "./sharedRoster";

interface UseMembers {
  /** Everyone on the roster, outsource members included. */
  members: Member[];
  loading: boolean;
  /** True when the first load REJECTED — so the UI can tell an honest empty
   * roster apart from a failed load (never render a failure as "members · 0"). */
  error: boolean;
  refetch: () => Promise<void>;
}

const WITH_UNREAD: RosterInterest = { live: ["unread"] };
const WITHOUT_UNREAD: RosterInterest = { live: [] };

/** The shared roster. A view that draws no unread badge says so with
 * `showsUnread: false`, and chat events then cost it nothing; its
 * `unreadCount`s may be out of date. */
export function useMembers(opts?: { showsUnread?: boolean }): UseMembers {
  const roster = useRoster(opts?.showsUnread === false ? WITHOUT_UNREAD : WITH_UNREAD);
  return { ...roster, refetch: refreshRoster };
}
