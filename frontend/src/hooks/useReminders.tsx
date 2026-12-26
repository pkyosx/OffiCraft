import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { ReminderCreate, ReminderUpdate } from "../api/adapter";
import type { ReminderView } from "../types";
import { watchFailedReads } from "../lib/failedReads";

export interface UseReminders {
  /** Every pending reminder, soonest first; null until a read has answered. */
  reminders: readonly ReminderView[] | null;
  create: (reminder: ReminderCreate) => Promise<void>;
  update: (id: string, change: ReminderUpdate) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

/** Every pending reminder (GET /api/reminders), re-read on each `reminder`
 * delta. A write rejects when the server refuses it. */
export function useReminders(): UseReminders {
  const [reminders, setReminders] = useState<readonly ReminderView[] | null>(null);
  const loadRef = useRef<() => void>(() => {});

  useEffect(() => {
    let alive = true;
    const reads = watchFailedReads(() => load());
    const load = () => {
      reads
        .land(api.listReminders(), (rows) => {
          if (alive) setReminders(rows);
        })
        .catch((e) => console.warn("useReminders: load failed", e));
    };
    loadRef.current = load;
    load();
    const unsubscribe = api.subscribeEvents((topic) => {
      if (topic === "reminder") load();
    });
    return () => {
      alive = false;
      reads.stop();
      unsubscribe();
    };
  }, []);

  return useMemo(() => {
    const thenReload = (write: Promise<unknown>) => write.then(() => loadRef.current());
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

/** App's one `useReminders`; null outside a provider. */
export function useRemindersContext(): UseReminders | null {
  return useContext(RemindersContext);
}
