// OutsourcePanel — the office left rail's 外包 worker LIST (SPEC §4; row shape
// per the owner's 2026-07-14 screenshot report, folded to one task line
// 2026-07-16). Lists every LIVE (non-terminal) outsource worker.
//
// T-66a8 (owner mockup 2026-07-18): the 外包 block is no longer a collapsible
// section stacked under 正職 — the sidebar now switches 正職/外包 by a top tab
// (OfficeSidebarTabs). So this component lost its head entirely: the 「N / 上限」
// count moved to the tab's sub-line, the collapse toggle is gone (the tab IS
// the switcher), and the cap-setting popover moved to the 招攬新成員 button at
// the sidebar bottom (OutsourceCapPopover). What remains is the worker list,
// the honest load-failure notice, and the 已暫停指派 annotation (cap 0).
//
// Row shape (owner 2026-07-16 — one line, folding the 2026-07-14 report's
// lines 2+3):
//   avatar  with the presence dot on its corner (PresenceAvatar). The dot is
//           PRESENCE, not "is this row alive": an assigned worker may not have
//           started yet and must never look live.
//   line 1  the activity status icon, the name (the task's number, "-n" for the
//           nth worker on it; workers hired earlier keep an O- 代號), the icon
//           that opens the task when the name is its number, and at the right
//           end the member-card unread badge (wire unread_count)
//   line 2  the runtime warning marks, then the task type (外包沒有角色名 — the
//           bound task's type IS its role line). An O- 代號 does not say which
//           task it is, so its 任務編號 chip (→ #tasks/<taskId>) leads the type.
//   line 3  the task title.
// NO model name, no 識別鍵.
// Rows come 依任務建立時間新→舊 (the hook sorts + joins taskNo/taskTypeKey).
//
// Interactions (§4.2): clicking a row opens a CHAT CHANNEL with that worker
// (the caller routes chatId to the worker id — same ChatArea as members); the
// panel itself has NO management actions (the server owns assignment).

import { useI18n } from "../i18n";
import { taskTypeLabel } from "../lib/taskTypeLabel";
import { memberAvatar } from "../lib/avatarKind";
import { nameShowsTaskNo } from "../lib/taskNo";
import { useWindowActive } from "../hooks/useWindowActive";
import type { OutsourceWorkerView } from "../api/adapter";
import { Avatar } from "./Avatar";
import { CurrentTaskTitle } from "./CurrentTaskTitle";
import { TaskIdChip, TaskOpenIcon } from "./TaskChips";
import { RuntimeLoginWarningMark } from "./RuntimeLoginWarningMark";
import { ChannelLegacyMemberMark } from "./ChannelMarks";
import { PresenceAvatar } from "./PresenceAvatar";
import { NameWithActivity } from "./MemberActivity";
import { ChatGroupPanel } from "./ChatGroupPanel";
import type { ChatGrouping } from "./ChatGroupPanel";
import type { ChatGroupRow } from "./ChatGroupList";

/** The worker's ONE-LINE task line — [the way to the task → task type],
 * optionally led by the runtime warning mark. SHARED between the rail's
 * outsource row, the worker chat header's subtitle, the detail panel and the
 * reply-card header (owner's ruling: the places show the same thing). Presence
 * is not on this line: it is the avatar-corner dot.
 *
 *   · The way to the task is the task-id chip, or the open-task icon alone when
 *     the worker's name already is that number. Honest: rendered only when the
 *     bound task resolved (taskNo joined by useOutsourceWorkers).
 *   · "" typeKey = ad-hoc task → the tasks page's 自由代辦 word. */
export function OutsourceTaskLine({
  worker: w,
  onOpenTask,
  mark,
  iconBesideName,
  idPrefix,
}: {
  worker: OutsourceWorkerView;
  onOpenTask: (taskId: string) => void;
  /** Lead the line with the runtime warning mark (where the avatar carries the
   * presence dot: the rail row and the chat header). */
  mark?: boolean;
  /** The caller draws the open-task icon beside the name itself (the rail
   * row), so this line leaves it out. */
  iconBesideName?: boolean;
  /** data-testid namespace: `${idPrefix}-task-line-<id>` / `-task-<id>` /
   * `-type-<id>` — "outsource" (rail) keeps its historical testids. */
  idPrefix: string;
}) {
  const { t } = useI18n();
  const typeLabel = taskTypeLabel(t, w.taskTypeKey ?? "", w.taskTypeName ?? "") || t.tasks.adhoc;
  const nameIsTask = nameShowsTaskNo(w.codename, w.taskNo ?? "");
  return (
    <span
      className="outsource-row__task-line"
      data-testid={`${idPrefix}-task-line-${w.id}`}
    >
      {mark && (
        <RuntimeLoginWarningMark
          warnings={w.runtimeLoginWarnings}
          modelCallWarnings={w.modelCallWarnings}
        />
      )}
      {mark && <ChannelLegacyMemberMark memberId={w.id} machineId={w.desiredMachineId} />}
      {nameIsTask
        ? !iconBesideName && <OpenTaskIcon worker={w} onOpenTask={onOpenTask} idPrefix={idPrefix} />
        : w.taskNo && (
            <TaskIdChip
              taskNo={w.taskNo}
              label={t.office.outsource.openTask}
              onOpen={() => onOpenTask(w.taskId)}
              testId={`${idPrefix}-task-${w.id}`}
            />
          )}
      <span
        className="outsource-row__type"
        data-testid={`${idPrefix}-type-${w.id}`}
        title={typeLabel}
      >
        {typeLabel}
      </span>
    </span>
  );
}

function OpenTaskIcon({
  worker: w,
  onOpenTask,
  idPrefix,
}: {
  worker: OutsourceWorkerView;
  onOpenTask: (taskId: string) => void;
  idPrefix: string;
}) {
  const { t } = useI18n();
  return (
    <TaskOpenIcon
      label={t.office.outsource.openTask}
      onOpen={() => onOpenTask(w.taskId)}
      testId={`${idPrefix}-task-${w.id}`}
    />
  );
}

export function OutsourcePanel({
  workers,
  error,
  maxParallel,
  selectedId,
  onOpenChat,
  onOpenDetail,
  onOpenTask,
  grouping,
}: {
  /** LIVE workers, already sorted 任務建立新→舊 + chip-joined
   * (useOutsourceWorkers). */
  workers: OutsourceWorkerView[];
  /** Honest load-failure flag — never render a dead fetch as an empty panel. */
  error: boolean;
  /** The global cap; -1 = 無限, 0 = assignment paused (annotated below). The
   * cap DISPLAY itself moved to the 外包 tab's sub-line (OfficeSidebarTabs);
   * this panel keeps maxParallel only to annotate the paused (0) state. */
  maxParallel: number | null;
  /** The worker whose chat is currently open (row highlight); "" = none. */
  selectedId: string;
  onOpenChat: (workerId: string) => void;
  /** Open the worker's lean detail panel (avatar target, mirroring MemberCard:
   * the row body opens the chat, the avatar opens the detail). */
  onOpenDetail: (workerId: string) => void;
  /** Jump to the bound task's card (#tasks/<taskId>) — the row's open-task
   * icon, or its task-id chip. */
  onOpenTask: (taskId: string) => void;
  /** The owner's groups for this tab; without it the list is plain rows. */
  grouping?: ChatGrouping;
}) {
  const { t } = useI18n();
  const byId = new Map(workers.map((w) => [w.id, w]));
  const rowProps = (w: OutsourceWorkerView) => ({
    worker: w,
    selected: w.id === selectedId,
    testId: `outsource-row-${w.id}`,
    onOpenChat,
    onOpenDetail,
    onOpenTask,
  });

  return (
    <section className="outsource-panel" data-testid="outsource-panel">
      {/* 0 = 暫停指派 — annotated explicitly (Seth ruling). */}
      {maxParallel === 0 && (
        <div className="outsource-panel__paused" data-testid="outsource-paused">
          {t.office.outsource.paused}
        </div>
      )}

      {error && (
        <div className="office__error">{t.office.outsource.loadError}</div>
      )}

      {grouping ? (
        <ChatGroupPanel
          {...grouping}
          tab="outsource"
          className="outsource-panel__list"
          testId="outsource-list"
          ids={workers.map((w) => w.id)}
          workers={workers}
          nameOf={(id) => byId.get(id)?.codename ?? id}
          unreadOf={(id) => byId.get(id)?.unreadCount ?? 0}
          renderRow={(id, sortable) => <OutsourceRow {...rowProps(byId.get(id)!)} sortable={sortable} />}
          renderOverlay={(id) => <OutsourceRow {...rowProps(byId.get(id)!)} testId={undefined} />}
        />
      ) : (
        <div className="outsource-panel__list" data-testid="outsource-list">
          {workers.map((w) => (
            <OutsourceRow key={w.id} {...rowProps(w)} />
          ))}
        </div>
      )}
    </section>
  );
}

function OutsourceRow({
  worker: w,
  selected,
  testId,
  onOpenChat,
  onOpenDetail,
  onOpenTask,
  sortable,
}: {
  worker: OutsourceWorkerView;
  selected: boolean;
  testId: string | undefined;
  onOpenChat: (workerId: string) => void;
  onOpenDetail: (workerId: string) => void;
  onOpenTask: (taskId: string) => void;
  sortable?: ChatGroupRow;
}) {
  const { t } = useI18n();
  // Badge suppression parity with MemberCard: the open, WATCHED conversation
  // consumes reads immediately, so its row never accumulates a badge — but a
  // backgrounded window genuinely accumulates unread and must show it.
  const windowActive = useWindowActive();
  return (
      <div
        {...sortable?.attributes}
        {...sortable?.listeners}
        ref={sortable?.ref}
        style={sortable?.style}
        data-chat-row={sortable?.rowId}
        onContextMenu={sortable?.onContextMenu}
        role="button"
        tabIndex={0}
        className={`outsource-row${selected ? " outsource-row--selected" : ""}${
          sortable ? ` ${sortable.className}` : ""
        }`}
        data-testid={testId}
        onClick={() => {
          if (!sortable || sortable.canActivate()) onOpenChat(w.id);
        }}
        onKeyDown={(e) => {
          if (sortable?.menuKey(e)) return;
          sortable?.listeners?.onKeyDown?.(e);
          if (e.defaultPrevented || (sortable && !sortable.canActivate())) return;
          if (e.key === "Enter" || (!sortable && e.key === " ")) {
            e.preventDefault();
            onOpenChat(w.id);
          }
        }}
      >
        {/* kind="outsource" renders the active theme's 外包 image; the
         * button mirrors MemberCard's avatar-as-detail-target so the two
         * rails read identically. */}
        <PresenceAvatar presence={w.presence} dotTestId={`outsource-presence-${w.id}`}>
          <button
            type="button"
            className="outsource-row__avatar-btn"
            aria-label={t.office.outsource.viewDetail}
            title={t.office.outsource.viewDetail}
            data-testid={`outsource-detail-${w.id}`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenDetail(w.id);
            }}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Avatar size={40} {...memberAvatar(w)} />
          </button>
        </PresenceAvatar>
        <span className="outsource-row__body">
          <span className="outsource-row__line">
            <NameWithActivity
              activity={w.activity}
              presence={w.presence}
              memberName={w.codename}
              testId={`activity-icon-${w.id}`}
              layout="list"
            >
              <span className="outsource-row__codename" title={w.codename}>
                {w.codename}
              </span>
            </NameWithActivity>
            {nameShowsTaskNo(w.codename, w.taskNo ?? "") && (
              <OpenTaskIcon worker={w} onOpenTask={onOpenTask} idPrefix="outsource" />
            )}
            {/* The member card's unread signal and suppression: the open,
             * watched chat never accumulates (owner: 外包有未讀也要有紅點). */}
            <span className="member-card__unread-slot">
              {(w.unreadCount ?? 0) > 0 && !(selected && windowActive) && (
                <span
                  className="member-card__unread"
                  data-testid={`outsource-unread-${w.id}`}
                >
                  {(w.unreadCount ?? 0) > 99 ? "99+" : w.unreadCount}
                </span>
              )}
            </span>
          </span>
          {/* line 2 — the shared OutsourceTaskLine (the worker chat
           * header renders the same line). */}
          <OutsourceTaskLine
            worker={w}
            onOpenTask={onOpenTask}
            mark
            iconBesideName
            idPrefix="outsource"
          />
          {/* line 3 (T-3451) — the bound task's real TITLE (not its type,
           * which line 2 already shows): 2-line clamp + hover full. The
           * wire already echoes it (OutsourceWorkerView.taskTitle); "" (a
           * task that could not resolve) shows the muted empty state. */}
          <CurrentTaskTitle
            title={w.taskTitle ?? ""}
            clamp
            testid={`outsource-task-title-${w.id}`}
          />
        </span>
      </div>
  );
}
