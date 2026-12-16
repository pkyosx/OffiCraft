// useWorkerCodenames — the lazy identity cache for ids in no held list.
// GET /api/members/{id} serves released workers and dismissed staff, so an id
// missing from every list the caller holds still resolves to its name; a failed
// fetch is negative-cached (raw-id fallback, no refetch loop).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const getOutsourceWorker = vi.fn();
// The SSE seam, held so a test can push a topic the way the transport would.
// `useWorkerCurrentTasks` is the only subscriber here (T-196).
let sinks: ((topic: string, delta?: { ids: string[] }) => void)[] = [];
vi.mock("../api", () => ({
  api: {
    getOutsourceWorker: (id: string) => getOutsourceWorker(id),
    subscribeEvents: (
      sink: (topic: string, delta?: { ids: string[] }) => void,
    ) => {
      sinks.push(sink);
      return () => {
        sinks = sinks.filter((s) => s !== sink);
      };
    },
  },
}));

import {
  useWorkerAvatarUrls,
  useWorkerCodenames,
  useWorkerCurrentTasks,
  updateCachedWorkerAvatar,
  __resetWorkerCodenameCache,
} from "./useWorkerCodenames";

/** Push one SSE topic and let the sink's microtask batch run. */
async function emit(topic: string) {
  await act(async () => {
    for (const s of [...sinks]) s(topic, { ids: ["whatever"] });
    await Promise.resolve();
  });
}

describe("useWorkerCodenames", () => {
  beforeEach(() => {
    __resetWorkerCodenameCache();
    getOutsourceWorker.mockReset();
  });

  it("resolves a released worker and a dismissed staff member to their names via the per-id read", async () => {
    getOutsourceWorker.mockImplementation(async (id: string) =>
      id === "ow-abc"
        ? { id: "ow-abc", codename: "X-1" }
        : { id: "m-left", codename: "阿哲" },
    );
    const { result } = renderHook(() =>
      useWorkerCodenames(["ow-abc", "m-left"]),
    );
    await waitFor(() => {
      expect(result.current).toEqual(
        new Map([
          ["ow-abc", "X-1"],
          ["m-left", "阿哲"],
        ]),
      );
    });
    expect(getOutsourceWorker.mock.calls).toEqual([["ow-abc"], ["m-left"]]);
  });

  it("shares the per-id read for a released worker's personal avatar", async () => {
    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      avatarUrl: "/api/chat/attachment/ava-x1",
    });
    const { result } = renderHook(() => useWorkerAvatarUrls(["ow-abc"]));
    await waitFor(() => {
      expect(result.current.get("ow-abc")).toBe(
        "/api/chat/attachment/ava-x1",
      );
    });
    expect(getOutsourceWorker).toHaveBeenCalledTimes(1);
  });

  it("updates mounted released-worker avatar consumers after an owner mutation", async () => {
    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      avatarUrl: "/api/chat/attachment/ava-old",
    });
    const { result } = renderHook(() => useWorkerAvatarUrls(["ow-abc"]));
    await waitFor(() => {
      expect(result.current.get("ow-abc")).toContain("ava-old");
    });
    act(() => {
      updateCachedWorkerAvatar("ow-abc", "/api/chat/attachment/ava-new");
    });
    await waitFor(() => {
      expect(result.current.get("ow-abc")).toContain("ava-new");
    });
  });

  it("an answer for one id → re-renders only the callers holding that id", async () => {
    let answerB!: (w: unknown) => void;
    getOutsourceWorker.mockImplementation((id: string) =>
      id === "ow-a"
        ? Promise.resolve({ id: "ow-a", codename: "O-1" })
        : new Promise((resolve) => (answerB = resolve)),
    );
    let rendersA = 0;
    let rendersB = 0;
    const a = renderHook(() => {
      rendersA += 1;
      return useWorkerCodenames(["ow-a"]);
    });
    const b = renderHook(() => {
      rendersB += 1;
      return useWorkerCodenames(["ow-b"]);
    });
    await waitFor(() => expect(a.result.current.get("ow-a")).toBe("O-1"));
    const settledA = rendersA;
    const beforeB = rendersB;

    await act(async () => answerB({ id: "ow-b", codename: "O-2" }));

    await waitFor(() => expect(b.result.current.get("ow-b")).toBe("O-2"));
    expect(rendersB).toBe(beforeB + 1);
    expect(rendersA).toBe(settledA);
  });

  it("never reads an empty id", async () => {
    const { result } = renderHook(() => useWorkerCodenames([""]));
    expect(result.current.size).toBe(0);
    expect(getOutsourceWorker).not.toHaveBeenCalled();
  });

  it("negative-caches a failed fetch and keeps the raw-id fallback", async () => {
    getOutsourceWorker.mockRejectedValue(new Error("404"));
    const first = renderHook(() => useWorkerCodenames(["ow-gone"]));
    await waitFor(() => {
      expect(getOutsourceWorker).toHaveBeenCalledTimes(1);
    });
    expect(first.result.current.get("ow-gone")).toBeUndefined();
    // A second mount must NOT refetch the known-unresolvable id.
    const second = renderHook(() => useWorkerCodenames(["ow-gone"]));
    expect(second.result.current.get("ow-gone")).toBeUndefined();
    expect(getOutsourceWorker).toHaveBeenCalledTimes(1);
  });

  it("fetches each id once, including one that joins after mount, and shares the cache across mounts", async () => {
    getOutsourceWorker.mockImplementation(async (id: string) =>
      id === "ow-abc"
        ? { id: "ow-abc", codename: "X-1" }
        : { id: "m-new", codename: "新人" },
    );
    const first = renderHook(({ ids }) => useWorkerCodenames(ids), {
      initialProps: { ids: ["ow-abc"] },
    });
    await waitFor(() => {
      expect(first.result.current.get("ow-abc")).toBe("X-1");
    });
    first.rerender({ ids: ["ow-abc", "m-new"] });
    await waitFor(() => {
      expect(first.result.current).toEqual(
        new Map([
          ["ow-abc", "X-1"],
          ["m-new", "新人"],
        ]),
      );
    });
    const second = renderHook(() => useWorkerCodenames(["ow-abc", "m-new"]));
    expect(second.result.current.get("ow-abc")).toBe("X-1");
    expect(getOutsourceWorker.mock.calls).toEqual([["ow-abc"], ["m-new"]]);
  });
  // ── T-196: the current-task accessor ───────────────────────────────────────
  // The same per-id read now feeds a THIRD display fact (the worker's bound
  // task), and unlike a codename or an avatar that fact CHANGES while a page is
  // open — so this accessor subscribes where the others do not.

  it("keeps the WHOLE worker row from the identity read, not just codename + avatar", async () => {
    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      taskId: "T-9",
      taskNo: "T-9",
      taskTitle: "把那一列補上",
      taskTypeName: "OffiCraft · 開發",
    });
    const { result } = renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() => {
      expect(result.current.get("ow-abc")?.taskTitle).toBe("把那一列補上");
    });
    expect(result.current.get("ow-abc")?.taskNo).toBe("T-9");
    // Still ONE read — the task rides the fetch the codename already paid for.
    expect(getOutsourceWorker).toHaveBeenCalledTimes(1);
  });

  it("re-reads the worker when a task delta lands, so the line is not a fact from page-load", async () => {
    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      taskId: "T-9",
      taskTitle: "舊的那一張",
    });
    const { result } = renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() =>
      expect(result.current.get("ow-abc")?.taskTitle).toBe("舊的那一張"),
    );

    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      taskId: "T-10",
      taskTitle: "現在這一張",
    });
    await emit("task");

    await waitFor(() =>
      expect(result.current.get("ow-abc")?.taskTitle).toBe("現在這一張"),
    );
  });

  it("several cards by the same worker → one read per change, not one per card", async () => {
    getOutsourceWorker.mockResolvedValue({ id: "ow-abc", codename: "X-1", taskId: "T-9", taskTitle: "舊的那一張" });
    const { result } = renderHook(() => useWorkerCurrentTasks(["ow-abc", "ow-abc", "ow-abc"]));
    await waitFor(() => expect(result.current.get("ow-abc")?.taskTitle).toBe("舊的那一張"));
    getOutsourceWorker.mockClear();
    getOutsourceWorker.mockResolvedValue({ id: "ow-abc", codename: "X-1", taskId: "T-10", taskTitle: "現在這一張" });

    await emit("member");

    await waitFor(() => expect(result.current.get("ow-abc")?.taskTitle).toBe("現在這一張"));
    expect(getOutsourceWorker.mock.calls).toEqual([["ow-abc"]]);
  });

  it("re-reads on member too — assignment and release move the task", async () => {
    getOutsourceWorker.mockResolvedValue({ id: "ow-abc", codename: "X-1", taskId: "T-9" });
    renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));

    // 🔴 "member" is the topic the SERVER really publishes for assignment /
    // claim / release since T-197 folded the worker middle layer in. Emitting
    // the retired "outsource_worker" name here would pass against ANY topic
    // set — the fake bus has no vocabulary — while the real subscription heard
    // nothing at all, which is the exact shape this test used to have.
    await emit("member");

    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(2));
  });

  it("does NOT re-read on the retired outsource_worker topic — the server no longer publishes it", async () => {
    // The negative half of the pair above. `hub.go` drops any topic outside
    // the closed vocabulary SILENTLY, so a hook still listening for the old
    // name would look identical to a healthy one on the wire; only this
    // assertion separates "subscribed to the live topic" from "subscribed to a
    // name nothing can ever send".
    getOutsourceWorker.mockResolvedValue({ id: "ow-abc", codename: "X-1", taskId: "T-9" });
    renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));

    await emit("outsource_worker");

    expect(getOutsourceWorker).toHaveBeenCalledTimes(1);
  });

  it("ignores chat topics — they move only the unread badge, which this line never draws", async () => {
    getOutsourceWorker.mockResolvedValue({ id: "ow-abc", codename: "X-1", taskId: "T-9" });
    renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));

    await emit("chat");
    await emit("chat_read");

    expect(getOutsourceWorker).toHaveBeenCalledTimes(1);
  });

  it("keeps the last known row when a re-read fails — a failed read is not evidence the task is gone", async () => {
    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      taskId: "T-9",
      taskTitle: "還在做的那一張",
    });
    const { result } = renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() =>
      expect(result.current.get("ow-abc")?.taskTitle).toBe("還在做的那一張"),
    );

    getOutsourceWorker.mockRejectedValue(new Error("offline"));
    await emit("task");

    expect(result.current.get("ow-abc")?.taskTitle).toBe("還在做的那一張");
  });

  it("a round whose reads REJECT still lifts the latch — the next delta is served", async () => {
    // 🔴 The latch decides whether ANY future delta is served, so leaving it
    // stuck means the line freezes on a stale fact with nothing to show for it.
    //
    // ⚠️ Measured, and the two halves do NOT fail the same way. Removing BOTH
    // protections reddens exactly this assertion. Removing only the `finally`
    // is the SILENT one: every assertion still passes and the run exits 0.
    // Removing only the per-read reject handler passes every assertion too but
    // fails the run on an unhandled rejection — loud, just not here. So this
    // case pins the pair; the `finally` is the half nothing else would catch.
    getOutsourceWorker.mockResolvedValueOnce({ id: "ow-abc", codename: "X-1", taskId: "T-9" });
    renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));

    getOutsourceWorker.mockRejectedValue(new Error("offline"));
    await emit("task");
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(2));

    getOutsourceWorker.mockResolvedValue({ id: "ow-abc", codename: "X-1", taskId: "T-10" });
    await emit("task");

    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(3));
  });

  it("never re-reads an id that resolved to nothing — the negative cache still holds", async () => {
    getOutsourceWorker.mockRejectedValue(new Error("404"));
    const { result } = renderHook(() => useWorkerCurrentTasks(["ow-gone"]));
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));
    expect(result.current.get("ow-gone")).toBeUndefined();

    await emit("task");

    expect(getOutsourceWorker).toHaveBeenCalledTimes(1);
  });
  it("wakes the OTHER cache consumers after a re-read, not just itself", async () => {
    // The cache is shared and `cache.size` does not move on an overwrite, so a
    // re-read that notified nobody would leave a mounted codename/avatar
    // consumer memoised on the row it read at mount.
    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      taskId: "T-9",
      avatarUrl: "/api/chat/attachment/ava-old",
    });
    const tasks = renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    const avatars = renderHook(() => useWorkerAvatarUrls(["ow-abc"]));
    await waitFor(() =>
      expect(avatars.result.current.get("ow-abc")).toContain("ava-old"),
    );

    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      taskId: "T-9",
      avatarUrl: "/api/chat/attachment/ava-new",
    });
    await emit("task");

    await waitFor(() =>
      expect(avatars.result.current.get("ow-abc")).toContain("ava-new"),
    );
    expect(tasks.result.current.get("ow-abc")?.taskId).toBe("T-9");
  });

  it("a current-task re-read of one worker → leaves callers holding only another worker un-rendered", async () => {
    getOutsourceWorker.mockImplementation(async (id: string) => ({
      id,
      codename: id === "ow-a" ? "O-1" : "O-2",
      taskId: "T-9",
    }));
    const tasks = renderHook(() => useWorkerCurrentTasks(["ow-a"]));
    let rendersB = 0;
    const b = renderHook(() => {
      rendersB += 1;
      return useWorkerCodenames(["ow-b"]);
    });
    await waitFor(() => expect(b.result.current.get("ow-b")).toBe("O-2"));
    await waitFor(() => expect(tasks.result.current.get("ow-a")?.taskId).toBe("T-9"));
    const settledB = rendersB;
    getOutsourceWorker.mockClear();

    await emit("task");

    await waitFor(() => expect(getOutsourceWorker.mock.calls).toEqual([["ow-a"]]));
    await act(async () => {
      await Promise.resolve();
    });
    expect(rendersB).toBe(settledB);
  });

  it("coalesces bursts into ONE trailing round — a delta that lands mid-round is not lost", async () => {
    // 🔴 The mid-round burst must NOT simply be dropped. The reads already in
    // flight were sent BEFORE it, so they cannot carry what it reports; letting
    // the round finish and stopping there writes back the state as it was a
    // moment ago. In a quiet studio the next unrelated delta may never come, so
    // "it will refresh eventually" means "never". One trailing round, no more.
    let settle: (() => void) | null = null;
    getOutsourceWorker.mockResolvedValueOnce({ id: "ow-abc", codename: "X-1", taskId: "T-9" });
    renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));

    getOutsourceWorker.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = () => resolve({ id: "ow-abc", codename: "X-1", taskId: "T-10" });
        }),
    );
    await emit("task"); // starts the round, which now hangs
    expect(getOutsourceWorker).toHaveBeenCalledTimes(2);
    await emit("task"); // lands mid-round
    await emit("task"); // and another — still ONE trailing round, not two
    expect(getOutsourceWorker, "no second round while one is in flight").toHaveBeenCalledTimes(2);

    const first = settle!;
    getOutsourceWorker.mockResolvedValue({ id: "ow-abc", codename: "X-1", taskId: "T-11" });
    await act(async () => {
      first();
      await Promise.resolve();
    });
    // The round that was overtaken runs again — exactly once for both bursts.
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(3));
  });

  it("a worker released DURING a refresh round is still seen: the trailing round is the one that reports it", async () => {
    // The race the coalescing exists for. The reads in flight were sent while
    // the worker was still on the job; without the trailing round the cache
    // keeps that row and the reply card list keeps drawing finished work as
    // current — permanently, if nothing else happens in the studio.
    let settle: (() => void) | null = null;
    getOutsourceWorker.mockResolvedValueOnce({
      id: "ow-abc",
      codename: "X-1",
      status: "active",
      taskId: "T-9",
      taskTitle: "還在做",
    });
    const { result } = renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() =>
      expect(result.current.get("ow-abc")?.status).toBe("active"),
    );

    // A round starts and hangs; it will answer with the PRE-release row.
    getOutsourceWorker.mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = () => resolve({
            id: "ow-abc",
            codename: "X-1",
            status: "active",
            taskId: "T-9",
            taskTitle: "還在做",
          });
        }),
    );
    await emit("task");

    // The release lands while that round is still in flight.
    const first = settle!;
    getOutsourceWorker.mockResolvedValue({
      id: "ow-abc",
      codename: "X-1",
      status: "released",
      taskId: "T-9",
      taskTitle: "還在做",
    });
    await emit("member");
    await act(async () => {
      first();
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(result.current.get("ow-abc")?.status).toBe("released"),
    );
  });
});
