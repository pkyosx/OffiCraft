import { useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { RemindersProvider, type UseReminders } from "../../src/hooks/useReminders";
import { ChatArea } from "../../src/components/ChatArea";
import "../../src/components/office.css";
import type { Member } from "../../src/types";
import type { ChatMessage } from "../../src/api/adapter";
import { __injectMockChat } from "../../src/api/mock";

const MEMBER = {
  id: "rd",
  name: "OffiCraft RD",
  role: "dev",
  status: "online",
  lifecycle: "online",
  model: "opus",
  effort: "medium",
  kind: "staff",
  desiredMachineId: "",
  machine: null,
  account: null,
  contextPct: null,
  estimatedCost: null,
  bankedCost: null,
  terminalAttachCommand: "",
  refocusSince: null,
  lastOp: "",
  lastOpOk: null,
  lastOpLog: "",
  lastOpAt: null,
  unreadCount: 0,
} as Member;

const noop = () => {};

const written = async () => {};
const remindersFor = (memberId: string, count: number): UseReminders => ({
  reminders: Array.from({ length: count }, (_, i) => ({
    id: `rm-${i}`,
    memberId,
    taskId: null, taskTitle: null,
    recipientId: memberId,
    body: "Send the comparison",
    remindTs: 4102444800 + i,
    createdBy: "owner",
    createdTs: 1,
  })),
  create: written,
  update: written,
  remove: written,
});

export function ChatSuggestedRepliesStory({
  replies,
  allHeaderButtons = false,
  name = MEMBER.name,
  thread = [],
  waitingReplies,
  openTasks,
  reminders,
  outsource = false,
  taskTitle,
}: {
  /** Leave out for a peer without the suggested-replies button. */
  replies?: string[];
  allHeaderButtons?: boolean;
  name?: string;
  /** Lands in the mock chat log before mounting, so the thread can be searched. */
  thread?: ChatMessage[];
  /** The 請示卡 jump with this many waiting cards; left out = no jump button. */
  waitingReplies?: number;
  /** The task jump's open-task count (staff with allHeaderButtons only). */
  openTasks?: number;
  /** The reminder button with this many reminders; left out = no button. */
  reminders?: number;
  /** An outsource peer: no task jump, whatever allHeaderButtons says. */
  outsource?: boolean;
  /** The outsource peer's current task, under its name. */
  taskTitle?: string;
}) {
  useState(() => thread.forEach(__injectMockChat));
  const [saved, setSaved] = useState(replies ?? []);
  const member = (outsource ? { ...MEMBER, id: "ow-ct", kind: "outsource", role: "", name } : { ...MEMBER, name }) as Member;
  const room = (
    <I18nProvider>
      <div style={{ height: 700, display: "flex", flexDirection: "column" }} data-testid="host">
        <ChatArea
          member={member}
          headerTaskTitle={taskTitle}
          suggestedReplies={saved}
          onSaveSuggestedReplies={replies ? setSaved : undefined}
          onOpenTasks={allHeaderButtons && !outsource ? noop : undefined}
          onOpenReplies={waitingReplies === undefined ? undefined : noop}
          waitingReplyCount={waitingReplies}
          openTaskCount={openTasks}
        />
      </div>
    </I18nProvider>
  );
  return reminders === undefined ? (
    room
  ) : (
    <RemindersProvider value={remindersFor(member.id, reminders)}>{room}</RemindersProvider>
  );
}
