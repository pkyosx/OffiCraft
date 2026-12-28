import type { ReactNode } from "react";
import type { ChannelMachineState, ChannelStatusView } from "../types";
import type { Dict } from "../i18n/locales/zh";
import { useI18n } from "../i18n";
import { useChannelStatusContext } from "../hooks/useChannelStatus";
import { WarningMark } from "./RuntimeLoginWarningMark";
import { InstantHint } from "./InstantHint";
import { ShieldIcon } from "./icons";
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

/** Yellow beside a member still on the old direct connection. Staff and
 * outsource workers both render this one mark: the server lists both kinds in
 * legacy_member_ids. `machineId` is where it runs, when known. */
export function ChannelLegacyMemberMark({
  memberId,
  machineId,
}: {
  memberId: string;
  machineId: string | null | undefined;
}) {
  const { t } = useI18n();
  const { status } = useChannelStatusContext();
  if (!status || !status.legacyMemberIds.includes(memberId)) return null;
  return <WarningMark tone="caution" hint={legacyMemberHint(t, status, machineId)} testId="channel-legacy-member" />;
}

export function legacyMemberHint(t: Dict, status: ChannelStatusView, machineId: string | null | undefined): string {
  // An unknown machine is joined only when every machine is.
  const machineStates = Object.values(status.machines);
  const machineJoined = machineId
    ? status.machines[machineId] === "joined"
    : machineStates.length > 0 && machineStates.every((m) => m === "joined");
  return machineJoined ? t.channel.legacyMemberHint : t.channel.legacyMemberWaitHint;
}

export function unjoinedMachineHint(
  t: Dict,
  status: ChannelStatusView,
  reason: Exclude<ChannelMachineState, "joined">,
  online: boolean,
): string {
  if (reason === "conflict") return t.channel.machineConflictHint;
  if (reason === "revoked") return t.channel.machineRevokedHint;
  // Under enforce mode the warden's own join is refused at the gate.
  if (status.enforce) return t.channel.machineNotJoinedEnforceHint;
  return online ? t.channel.machineNotJoinedHint : t.channel.machineOfflineNotJoinedHint;
}

/** Machine rows: neutral shield once joined, yellow until the warden has
 * joined (waiting brings it while enforce mode is off), red when only a
 * reinstall brings it back: its keys were all revoked, or a key conflict. */
export function ChannelMachineMark({ machineId, online }: { machineId: string; online: boolean }) {
  const { t } = useI18n();
  const { status } = useChannelStatusContext();
  const state = status?.machines[machineId];
  if (!state) return null;
  if (state === "joined") {
    return (
      <NeutralMark hint={t.channel.machineJoinedHint} testId="channel-machine-joined">
        <ShieldIcon size={13} />
      </NeutralMark>
    );
  }
  const hint = unjoinedMachineHint(t, status, state, online);
  if (state === "conflict") return <WarningMark hint={hint} testId="channel-machine-conflict" />;
  if (state === "revoked") return <WarningMark hint={hint} testId="channel-machine-revoked" />;
  return <WarningMark tone="caution" hint={hint} testId="channel-machine-not-joined" />;
}
