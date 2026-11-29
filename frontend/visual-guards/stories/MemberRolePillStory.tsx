// The REAL MemberDetailPanel with the role jump wired, so the role pill is
// measured inside the identity card's real flex chain and app CSS.
import { useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { MemberDetailPanel } from "../../src/components/MemberDetailPanel";
import type { Member } from "../../src/types";

const member: Member = {
  id: "mira",
  name: "OffiCraft 自動化測試員",
  role: "assistant",
  status: "online",
  lifecycle: "online",
  model: "claude-opus-4-8",
  effort: "high",
  kind: "staff",
  desiredMachineId: "",
  machine: null,
  account: null,
  contextPct: 42,
  estimatedCost: 7,
  bankedCost: 0,
  terminalAttachCommand: "tmux -L officraft attach -t member-mira",
  refocusSince: null,
  lastOp: "",
  lastOpOk: null,
  lastOpLog: "",
  lastOpAt: null,
  unreadCount: 0,
};

export function MemberRolePillStory() {
  const [opened, setOpened] = useState(0);
  return (
    <I18nProvider>
      <div className="app__main" data-role-opened={opened}>
        <MemberDetailPanel member={member} onBack={() => {}} onOpenRoleSettings={() => setOpened((n) => n + 1)} />
      </div>
    </I18nProvider>
  );
}
