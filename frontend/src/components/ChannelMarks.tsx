import { useEffect, type ReactNode } from "react";
import { useI18n } from "../i18n";
import type { MemberLifecycle } from "../types";
import { clearRewaking, useChannelRewaking, useChannelStatusContext } from "../hooks/useChannelStatus";
import { WarningMark } from "./RuntimeLoginWarningMark";
import { InstantHint } from "./InstantHint";
import { RotateCcwIcon, ShieldIcon } from "./icons";
import "./runtime-login-warning.css";

/** A muted icon with the same hint behaviour and footprint as WarningMark, for
 * states that are information rather than something to act on. */
function NeutralMark({ hint, testId, children }: { hint: string; testId: string; children: ReactNode }) {
  return (
    <InstantHint
      hint={hint}
      className="runtime-login-warning runtime-login-warning--neutral"
      data-testid={testId}
      role="img"
      aria-label={hint}
    >
      {children}
    </InstantHint>
  );
}

/** Yellow beside a member still on the old direct connection; a neutral
 * "restarting" mark while a re-woken member is on its way back. Staff and
 * outsource workers both render this one mark: the server lists both kinds in
 * legacy_member_ids. `machineId` is where it runs, when known. */
export function ChannelLegacyMemberMark({
  memberId,
  presence,
  machineId,
}: {
  memberId: string;
  presence: MemberLifecycle | undefined;
  machineId: string | null | undefined;
}) {
  const { t } = useI18n();
  const status = useChannelStatusContext();
  const rewaking = useChannelRewaking();
  const legacy = !!status && status.legacyMemberIds.includes(memberId);
  const pending = rewaking.has(memberId);
  const back = !!status && !legacy && presence === "online";
  useEffect(() => {
    if (pending && back) clearRewaking(memberId);
  }, [pending, back, memberId]);
  if (!status) return null;
  if (!legacy) {
    if (!pending || back) return null;
    return (
      <NeutralMark hint={t.channel.rewakingMemberHint} testId="channel-rewaking-member">
        <RotateCcwIcon size={13} />
      </NeutralMark>
    );
  }
  // An unknown machine is joined only when every machine is.
  const machineStates = Object.values(status.machines);
  const machineJoined = machineId
    ? status.machines[machineId] === "joined"
    : machineStates.length > 0 && machineStates.every((m) => m === "joined");
  return (
    <WarningMark
      tone="caution"
      hint={machineJoined ? t.channel.legacyMemberHint : t.channel.legacyMemberWaitHint}
      testId="channel-legacy-member"
    />
  );
}

/** Machine rows: neutral shield once joined, yellow until the warden has
 * joined, red on a key conflict. */
export function ChannelMachineMark({ machineId, online }: { machineId: string; online: boolean }) {
  const { t } = useI18n();
  const status = useChannelStatusContext();
  const state = status?.machines[machineId];
  if (!state) return null;
  if (state === "joined") {
    return (
      <NeutralMark hint={t.channel.machineJoinedHint} testId="channel-machine-joined">
        <ShieldIcon size={13} />
      </NeutralMark>
    );
  }
  if (state === "conflict") {
    return <WarningMark hint={t.channel.machineConflictHint} testId="channel-machine-conflict" />;
  }
  return (
    <WarningMark
      tone="caution"
      hint={online ? t.channel.machineNotJoinedHint : t.channel.machineOfflineNotJoinedHint}
      testId="channel-machine-not-joined"
    />
  );
}
