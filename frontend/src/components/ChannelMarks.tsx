import type { ReactNode } from "react";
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
  const status = useChannelStatusContext();
  if (!status || !status.legacyMemberIds.includes(memberId)) return null;
  // An unknown machine is joined only when every machine is.
  const machineStates = Object.values(status.machines);
  const machineState = machineId ? status.machines[machineId] : undefined;
  const machineJoined = machineId
    ? machineState === "joined"
    : machineStates.length > 0 && machineStates.every((m) => m === "joined");
  const hint = machineJoined
    ? t.channel.legacyMemberHint
    : machineState === "key_removed"
      ? t.channel.legacyMemberKeyRemovedHint
      : t.channel.legacyMemberWaitHint;
  return <WarningMark tone="caution" hint={hint} testId="channel-legacy-member" />;
}

/** Machine rows: neutral shield once joined, yellow until the warden has
 * joined or while its key stays removed, red on a key conflict. */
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
  if (state === "key_removed") {
    return <WarningMark tone="caution" hint={t.channel.machineKeyRemovedHint} testId="channel-machine-key-removed" />;
  }
  return (
    <WarningMark
      tone="caution"
      hint={online ? t.channel.machineNotJoinedHint : t.channel.machineOfflineNotJoinedHint}
      testId="channel-machine-not-joined"
    />
  );
}
