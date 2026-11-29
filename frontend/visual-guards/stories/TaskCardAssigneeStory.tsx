// CT story: a live TaskCard whose 負責人 display name is long enough to ellipse
// at 390px, for the guard that keeps the name inside the card and 轉派 on the
// head's first line.
import { I18nProvider } from "../../src/i18n";
import { TaskCard } from "../../src/components/TaskCard";
import { LONG_ASSIGNEE, LONG_MEMBER, NOOP, WORKERS } from "./taskFixtures";

export function TaskCardAssigneeStory() {
  return (
    <I18nProvider>
      <TaskCard
        task={LONG_ASSIGNEE}
        members={[LONG_MEMBER]}
        workers={WORKERS}
        nowTs={3000}
        onTerminate={NOOP as never}
        onMarkDuplicate={NOOP as never}
        onSetPriority={NOOP as never}
        onReassign={NOOP as never}
        onSendMessage={NOOP as never}
        onHydrate={(async () => LONG_ASSIGNEE) as never}
      />
    </I18nProvider>
  );
}
