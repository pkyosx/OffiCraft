import type { OutsourceWorkerView } from "../api/adapter";
import type { Member } from "../types";

/** The roster row `GET /api/members` gives for an outsource worker. */
export function outsourceRow(worker: OutsourceWorkerView): Member {
  return {
    id: worker.id,
    name: worker.codename,
    kind: "outsource",
    role: "",
    status: "offline",
    lifecycle: worker.presence ?? "offline",
    model: worker.model,
    effort: "medium",
    machine: null,
    account: null,
    contextPct: null,
    estimatedCost: null,
    bankedCost: null,
    refocusSince: null,
    desiredMachineId: "",
    desiredState: "",
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: worker.unreadCount ?? 0,
    outsource: worker,
  } as Member;
}
