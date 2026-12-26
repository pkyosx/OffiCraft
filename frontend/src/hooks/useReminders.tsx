import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import { whenReadMaySend } from "../api/client";
import type { ReminderCreate, ReminderFilter, ReminderUpdate } from "../api/adapter";
import type { ReminderView } from "../types";
import { createDeltaSink } from "../lib/deltaSink";
import { createFreshRead } from "../lib/freshRead";

export interface UseReminders {
  /** What the server answered for the filter, soonest first; null until it has. */
  reminders: readonly ReminderView[] | null;
  create: (reminder: ReminderCreate) => Promise<void>;
  update: (id: string, change: ReminderUpdate) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

const LIST = "list";

/** The reminders that match the filter, picked by the server and read again on
 * each `reminder` delta, which also comes when a task that has some changes
 * hands. A write rejects when the server refuses it. */
export function useReminders(filter: ReminderFilter): UseReminders {
  const [reminders, setReminders] = useState<readonly ReminderView[] | null>(null);
  const reloadRef = useRef<() => void>(() => {});
  const key = JSON.stringify(filter);

  useEffect(() => {
    const asked = JSON.parse(key) as ReminderFilter;
    if ("taskIds" in asked && asked.taskIds.length === 0) {
      setReminders([]);
      return;
    }
    let alive = true;
    let issued = 0;
    const read = createFreshRead<typeof LIST, ReminderView[]>({
      request: () => api.listReminders(asked),
      begin: () => ++issued,
      maySend: whenReadMaySend,
      onAnswer: (rows) => {
        if (alive) setReminders(rows);
      },
      onFailed: (e) => console.warn("useReminders: load failed", e),
      needs: () => (alive ? [LIST] : []),
    });
    const changed = (interrupted?: boolean) => {
      read.changed(LIST);
      read.ensure([LIST], { interrupted });
    };
    reloadRef.current = () => changed();
    read.ensure([LIST]);
    const unsubscribe = api.subscribeEvents(
      createDeltaSink((batch) => {
        if (batch.topics.has("reminder")) changed(batch.resync);
      }),
    );
    return () => {
      alive = false;
      reloadRef.current = () => {};
      read.reset();
      unsubscribe();
    };
  }, [key]);

  return useMemo(() => {
    const thenReload = (write: Promise<unknown>) => write.then(() => reloadRef.current());
    return {
      reminders,
      create: (reminder) => thenReload(api.createReminder(reminder)),
      update: (id, change) => thenReload(api.updateReminder(id, change)),
      remove: (id) => thenReload(api.deleteReminder(id)),
    };
  }, [reminders]);
}

const RemindersContext = createContext<UseReminders | null>(null);

export function RemindersProvider({ value, children }: { value: UseReminders; children: React.ReactNode }) {
  return <RemindersContext.Provider value={value}>{children}</RemindersContext.Provider>;
}

/** Reads the filter's reminders for everything inside. */
export function RemindersScope({ filter, children }: { filter: ReminderFilter; children: React.ReactNode }) {
  return <RemindersProvider value={useReminders(filter)}>{children}</RemindersProvider>;
}

/** The surrounding scope's reminders; null outside one. */
export function useRemindersContext(): UseReminders | null {
  return useContext(RemindersContext);
}
