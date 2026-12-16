// useWorkerCodenames — the lazy identity cache for ids in no held list.
// GET /api/members/{id} serves released workers and dismissed staff, so an id
// missing from every list the caller holds still resolves to its name; a failed
// fetch is negative-cached (raw-id fallback, no refetch loop).

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const getOutsourceWorker = vi.fn();
const listMembers = vi.fn<() => Promise<unknown[]>>();
// The SSE seam, held so a test can push a topic the way the transport would.
let sinks: ((topic: string, delta?: { ids: string[] }) => void)[] = [];
vi.mock("../api", () => ({
  api: {
    getOutsourceWorker: (id: string) => getOutsourceWorker(id),
    listMembers: () => listMembers(),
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

import { setToken } from "../api/auth";
import type { OutsourceWorkerView } from "../api/adapter";
import { deferred } from "../test/deferred";
import { outsourceRow } from "../test/outsourceRow";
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

  it("another session's login forgets every identity and reads them again", async () => {
    getOutsourceWorker.mockResolvedValueOnce({ id: "ow-abc", codename: "X-1" });
    const { result } = renderHook(() => useWorkerCodenames(["ow-abc"]));
    await waitFor(() => expect(result.current.get("ow-abc")).toBe("X-1"));

    const next = deferred<unknown>();
    getOutsourceWorker.mockReturnValueOnce(next.promise);
    act(() => setToken("another-owner"));
    expect(result.current.get("ow-abc")).toBeUndefined();
    await act(async () => next.resolve({ id: "ow-abc", codename: "Y-9" }));
    expect(result.current.get("ow-abc")).toBe("Y-9");
  });
});

describe("useWorkerCurrentTasks", () => {
  const onTask = (taskTitle: string, over: Partial<OutsourceWorkerView> = {}) =>
    ({
      id: "ow-abc",
      codename: "X-1",
      model: "",
      effort: "",
      status: "active",
      taskId: "T-9",
      taskTitle,
      ...over,
    }) as OutsourceWorkerView;

  beforeEach(() => {
    getOutsourceWorker.mockReset();
    listMembers.mockReset().mockResolvedValue([]);
  });

  async function listedWorker() {
    listMembers.mockResolvedValueOnce([outsourceRow(onTask("舊標題"))]);
    // One id per card, as a page with several cards by one member passes them.
    const view = renderHook(() => useWorkerCurrentTasks(["ow-abc", "ow-abc", "ow-abc"]));
    await waitFor(() => expect(view.result.current.get("ow-abc")?.taskTitle).toBe("舊標題"));
    return view;
  }

  it("a listed worker comes from the roster, never by id", async () => {
    await listedWorker();
    expect(listMembers).toHaveBeenCalledTimes(1);
    expect(getOutsourceWorker).not.toHaveBeenCalled();
  });

  it.each([
    ["a renamed task", "task", onTask("新標題")],
    ["a relabelled task", "task", onTask("舊標題", { taskTypeName: "審查", taskTypeKey: "review" })],
    ["a closed task", "task", onTask("舊標題", { taskStatus: "done" })],
    ["another assignment", "member", onTask("另一張", { taskId: "T-10", taskNo: "T-10" })],
  ])("%s reaches every card of the member with one list read (%s event)", async (_what, topic, now) => {
    const { result } = await listedWorker();
    listMembers.mockResolvedValueOnce([outsourceRow(now)]);
    await emit(topic);
    await waitFor(() => expect(result.current.get("ow-abc")).toEqual(now));
    expect(listMembers).toHaveBeenCalledTimes(2);
    expect(getOutsourceWorker).not.toHaveBeenCalled();
  });

  it("ignores chat topics — they move only the unread badge, which this line never draws", async () => {
    await listedWorker();
    await emit("chat");
    await emit("chat_read");
    expect(listMembers).toHaveBeenCalledTimes(1);
  });

  it("a failed list keeps the last known row — a failed read is not evidence the task is gone", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = await listedWorker();
    listMembers.mockRejectedValueOnce(new Error("offline"));
    await emit("task");
    expect(result.current.get("ow-abc")?.taskTitle).toBe("舊標題");
    warn.mockRestore();
  });

  it("a worker released while on several cards is read by id once, and stops being on the job before that read answers", async () => {
    const { result } = await listedWorker();
    const byId = deferred<unknown>();
    getOutsourceWorker.mockReturnValueOnce(byId.promise);
    await emit("member");

    await waitFor(() => expect(getOutsourceWorker.mock.calls).toEqual([["ow-abc"]]));
    expect(result.current.get("ow-abc")).toEqual(onTask("舊標題", { status: "" }));

    const released = onTask("舊標題", { status: "released" });
    await act(async () => byId.resolve(released));
    expect(result.current.get("ow-abc")).toEqual(released);

    await emit("member");
    await emit("task");
    expect(getOutsourceWorker).toHaveBeenCalledTimes(1);
  });

  it("a release read that fails leaves the worker off the job and is tried again after the next list", async () => {
    const { result } = await listedWorker();
    getOutsourceWorker.mockRejectedValueOnce(new Error("offline"));
    await emit("member");
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));
    expect(result.current.get("ow-abc")?.status).toBe("");

    getOutsourceWorker.mockResolvedValueOnce(onTask("舊標題", { status: "released" }));
    await emit("member");
    await waitFor(() => expect(result.current.get("ow-abc")?.status).toBe("released"), {
      timeout: 3_000,
    });
    expect(getOutsourceWorker).toHaveBeenCalledTimes(2);
  });

  it("a read by id sent before the release does not bring the task back", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // The first list fails, so the worker is read by id while still on the job.
    listMembers.mockRejectedValueOnce(new Error("offline"));
    const beforeRelease = deferred<unknown>();
    getOutsourceWorker.mockReturnValueOnce(beforeRelease.promise);
    const { result } = renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));

    listMembers.mockResolvedValueOnce([outsourceRow(onTask("舊標題"))]);
    await emit("member");
    await waitFor(() => expect(result.current.get("ow-abc")?.status).toBe("active"));

    const released = onTask("舊標題", { status: "released" });
    const afterRelease = deferred<unknown>();
    getOutsourceWorker.mockReturnValueOnce(afterRelease.promise);
    await emit("member");
    await waitFor(() => expect(result.current.get("ow-abc")?.status).toBe(""), { timeout: 3_000 });
    await act(async () => beforeRelease.resolve(onTask("舊標題")));
    expect(result.current.get("ow-abc")?.status).toBe("");
    await act(async () => afterRelease.resolve(released));

    await waitFor(() => expect(result.current.get("ow-abc")).toEqual(released));
    expect(getOutsourceWorker).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("a worker read by id as still on the job is read again once a list says they are not there", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    listMembers.mockRejectedValueOnce(new Error("offline"));
    getOutsourceWorker.mockResolvedValueOnce(onTask("舊標題"));
    const { result } = renderHook(() => useWorkerCurrentTasks(["ow-abc"]));
    await waitFor(() => expect(result.current.get("ow-abc")?.status).toBe("active"));

    getOutsourceWorker.mockResolvedValueOnce(onTask("舊標題", { status: "released" }));
    await emit("member");
    await waitFor(() => expect(result.current.get("ow-abc")?.status).toBe("released"));
    expect(getOutsourceWorker).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("several cards and hooks asking for one released worker share one read; an unresolvable one is not asked again", async () => {
    getOutsourceWorker.mockRejectedValue(new Error("404"));
    renderHook(() => useWorkerCurrentTasks(["ow-gone", "ow-gone"]));
    renderHook(() => useWorkerCodenames(["ow-gone"]));
    renderHook(() => useWorkerAvatarUrls(["ow-gone"]));
    await waitFor(() => expect(getOutsourceWorker).toHaveBeenCalledTimes(1));
    await emit("member");
    await emit("task");
    expect(getOutsourceWorker.mock.calls).toEqual([["ow-gone"]]);
  });
});
