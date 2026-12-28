// The three surfaces outside the rail that name an outsource worker, each
// drawn by its real components: the chat header (ChatArea, with every header
// button an outsource peer has), the detail panel's identity card and a reply
// card's asker block. A task opened, or a tap that reaches the surface itself,
// is written on <body data-opened>.
import { I18nProvider, useI18n } from "../../src/i18n";
import { ChatArea } from "../../src/components/ChatArea";
import { OpenTaskIcon, OutsourceTaskLine } from "../../src/components/OutsourcePanel";
import { PersonBlock } from "../../src/components/PersonBlock";
import { replyCardAskerTask } from "../../src/components/ReplyCardBody";
import { WorkerDetailPanel } from "../../src/components/WorkerDetailPanel";
import { RemindersProvider } from "../../src/hooks/useReminders";
import type { OutsourceWorkerView } from "../../src/api/adapter";
import type { Member } from "../../src/types";
import { mkWorker } from "./currentTaskFixtures";
import "../../src/components/replies.css";
import "../../src/components/office.css";

const opened = (what: string) => document.body.setAttribute("data-opened", what);
const noop = () => {};
const written = async () => {};

function ChatHeader({ worker }: { worker: OutsourceWorkerView }) {
  const member = {
    id: worker.id,
    name: worker.codename,
    role: "",
    status: "online",
    lifecycle: "online",
    kind: "outsource",
    unreadCount: 0,
  } as Member;
  const task = { worker, onOpenTask: (id: string) => opened(`task ${id}`), idPrefix: "surface" };
  return (
    <RemindersProvider value={{ reminders: [], create: written, update: written, remove: written }}>
      <div style={{ height: 700, display: "flex", flexDirection: "column" }}>
        <ChatArea
          member={member}
          onOpenDetail={() => opened("surface")}
          onOpenReplies={noop}
          headerNameIcon={<OpenTaskIcon {...task} />}
          headerSub={
            <span className="chat__header-outsource">
              <OutsourceTaskLine {...task} mark />
            </span>
          }
          headerTaskTitle={worker.taskTitle}
        />
      </div>
    </RemindersProvider>
  );
}

function AskerCard({ worker }: { worker: OutsourceWorkerView }) {
  const { t } = useI18n();
  return (
    <div className="replies" style={{ padding: 12 }}>
      <article className="reply-card" onClick={() => opened("surface")}>
        <PersonBlock
          name={worker.codename}
          nameTestId="reply-card-asker-name"
          avatar={{ kind: "outsource" }}
          openLabel="傳訊息給開卡人"
          onOpen={noop}
          {...replyCardAskerTask({
            t,
            worker,
            cardTask: null,
            cardId: "rc-1",
            onOpenTask: (id) => opened(`task ${id}`),
          })}
        />
      </article>
    </div>
  );
}

export function OpenTaskIconStory({
  surface,
  codename,
  taskNo,
}: {
  surface: "chat header" | "identity card" | "asker block";
  codename: string;
  taskNo: string;
}) {
  const worker = mkWorker({ codename, taskNo, taskId: taskNo, taskTitle: "查帳單" });
  return (
    <I18nProvider>
      {surface === "chat header" && <ChatHeader worker={worker} />}
      {surface === "identity card" && (
        <WorkerDetailPanel worker={worker} onBack={noop} onOpenTask={() => opened(`task ${taskNo}`)} onStop={written} />
      )}
      {surface === "asker block" && <AskerCard worker={worker} />}
    </I18nProvider>
  );
}
