import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import type { TaskCountView, TaskPageCountView, TaskPageQuery } from "../api/adapter";

const h = vi.hoisted(() => ({
  getTaskCount: vi.fn<() => Promise<TaskCountView>>(),
  getTaskPageCount: vi.fn<(q: TaskPageQuery) => Promise<TaskPageCountView>>(),
  listeners: [] as ((topic: string, delta?: unknown) => void)[],
}));
vi.mock("../api", () => ({
  api: {
    getTaskCount: h.getTaskCount,
    getTaskPageCount: h.getTaskPageCount,
    subscribeEvents: (fn: (topic: string, delta?: unknown) => void) => {
      h.listeners.push(fn);
      return () => {
        h.listeners = h.listeners.filter((l) => l !== fn);
      };
    },
  },
}));

import { useOpenTaskCountsByExecutor, useTaskCount } from "./useTaskCount";
import { AUTH_LOGIN_EVENT } from "../api/auth";
import { OPEN_TASK_STATUS_FILTER } from "../lib/taskStatus";

const NOW = 1792807200;

function counts(over: Partial<TaskCountView> = {}): TaskCountView {
  return {
    open: 3,
    total: 5,
    overdue: 1,
    dueSoon: 1,
    dueNextChangeTs: null,
    ...over,
  };
}

async function flush() {
  await act(async () => {});
}

async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW * 1000 });
  h.getTaskCount.mockReset();
  h.getTaskPageCount.mockReset();
  h.listeners = [];
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useTaskCount", () => {
  it("returns the server's open, overdue and due-soon counts", async () => {
    h.getTaskCount.mockResolvedValue(counts({ overdue: 2, dueSoon: 4 }));
    const { result } = renderHook(() => useTaskCount());
    await flush();
    expect(result.current).toEqual({
      open: 3,
      total: 5,
      overdue: 2,
      dueSoon: 4,
      dueNextChangeTs: null,
    });
  });

  it("refetches at dueNextChangeTs without any task event", async () => {
    h.getTaskCount
      .mockResolvedValueOnce(counts({ dueSoon: 1, dueNextChangeTs: NOW + 60 }))
      .mockResolvedValue(counts({ overdue: 2, dueSoon: 0 }));
    const { result } = renderHook(() => useTaskCount());
    await flush();
    await advance(59_000);
    expect(h.getTaskCount).toHaveBeenCalledTimes(1);
    await advance(1_000);
    expect(h.getTaskCount).toHaveBeenCalledTimes(2);
    expect(result.current.overdue).toBe(2);
  });

  it("never refetches on a timer when nothing is due", async () => {
    h.getTaskCount.mockResolvedValue(counts({ dueNextChangeTs: null }));
    renderHook(() => useTaskCount());
    await flush();
    await advance(10 * 86_400_000);
    expect(h.getTaskCount).toHaveBeenCalledTimes(1);
  });

  it("clamps a change moment beyond setTimeout's range instead of firing at once", async () => {
    h.getTaskCount.mockResolvedValue(
      counts({ dueNextChangeTs: NOW + 40 * 86_400 })
    );
    renderHook(() => useTaskCount());
    await flush();
    await advance(1_000);
    expect(h.getTaskCount).toHaveBeenCalledTimes(1);
    await advance(2_147_483_647);
    expect(h.getTaskCount).toHaveBeenCalledTimes(2);
  });

  it("a burst of task events costs one read, and events during a read one more read after it, which shows the last answer", async () => {
    let release: (v: TaskCountView) => void = () => {};
    h.getTaskCount
      .mockResolvedValueOnce(counts({ open: 3 }))
      .mockImplementationOnce(() => new Promise((r) => (release = r)))
      .mockResolvedValueOnce(counts({ open: 6 }));
    const { result } = renderHook(() => useTaskCount());
    await flush();
    expect(h.getTaskCount).toHaveBeenCalledTimes(1);

    act(() => {
      for (let i = 0; i < 5; i++) for (const l of h.listeners) l("task");
    });
    await flush();
    expect(h.getTaskCount).toHaveBeenCalledTimes(2);

    for (let i = 0; i < 3; i++) {
      act(() => {
        for (const l of h.listeners) l("task");
      });
      await flush();
    }
    expect(h.getTaskCount).toHaveBeenCalledTimes(2);

    await act(async () => release(counts({ open: 4 })));
    await flush();
    expect(h.getTaskCount).toHaveBeenCalledTimes(3);
    expect(result.current.open).toBe(6);
  });

  it("a resync while a read is unanswered sends a read at once: the stream that read went out on may be gone", async () => {
    h.getTaskCount
      .mockResolvedValueOnce(counts({ open: 3 }))
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(counts({ open: 8 }));
    const { result } = renderHook(() => useTaskCount());
    await flush();
    act(() => {
      for (const l of h.listeners) l("task");
    });
    await flush();
    expect(h.getTaskCount).toHaveBeenCalledTimes(2);

    act(() => {
      for (const l of h.listeners) l("task", { topic: "task", names: {}, ids: [], resync: true });
    });
    await flush();
    expect(h.getTaskCount).toHaveBeenCalledTimes(3);
    expect(result.current.open).toBe(8);
  });

  it("stops the timer on unmount", async () => {
    h.getTaskCount.mockResolvedValue(counts({ dueNextChangeTs: NOW + 60 }));
    const { unmount } = renderHook(() => useTaskCount());
    await flush();
    unmount();
    await advance(120_000);
    expect(h.getTaskCount).toHaveBeenCalledTimes(1);
  });
});

function pageCount(executorCounts: Record<string, number>): TaskPageCountView {
  return {
    ...counts(),
    executorCounts,
    lanes: [],
    listTotal: 0,
    now: NOW,
    listDueNextChangeTs: null,
  };
}

function emit(topic: string) {
  act(() => {
    for (const l of h.listeners) l(topic);
  });
}

describe("useOpenTaskCountsByExecutor", () => {
  it("asks once for everyone with the 任務頁's open statuses and answers the executor counts", async () => {
    h.getTaskPageCount.mockResolvedValue(pageCount({ mira: 2, kyle: 1 }));
    const { result } = renderHook(() => useOpenTaskCountsByExecutor());
    await flush();
    expect(h.getTaskPageCount).toHaveBeenCalledTimes(1);
    expect(h.getTaskPageCount.mock.calls[0][0]).toEqual({ statuses: [...OPEN_TASK_STATUS_FILTER] });
    expect(result.current).toEqual({ mira: 2, kyle: 1 });
  });

  it("folds task events that land mid-read into one more read, and a failed read leaves no counts", async () => {
    let release: (v: TaskPageCountView) => void = () => {};
    h.getTaskPageCount
      .mockResolvedValueOnce(pageCount({ mira: 2 }))
      .mockImplementationOnce(() => new Promise((r) => (release = r)))
      .mockResolvedValueOnce(pageCount({ mira: 4 }))
      .mockRejectedValueOnce(new Error("offline"));
    const { result } = renderHook(() => useOpenTaskCountsByExecutor());
    await flush();
    emit("task");
    emit("task");
    emit("task");
    expect(h.getTaskPageCount).toHaveBeenCalledTimes(2);
    await act(async () => release(pageCount({ mira: 3 })));
    await flush();
    expect(h.getTaskPageCount).toHaveBeenCalledTimes(3);
    expect(result.current).toEqual({ mira: 4 });

    emit("task");
    await flush();
    expect(result.current).toEqual({});
  });

  it("another page's view shows the counts already read, unless a task changed while nobody showed them", async () => {
    h.getTaskPageCount.mockResolvedValueOnce(pageCount({ mira: 2 }));
    const first = renderHook(() => useOpenTaskCountsByExecutor());
    await flush();
    first.unmount();

    const second = renderHook(() => useOpenTaskCountsByExecutor());
    expect(second.result.current).toEqual({ mira: 2 });
    await flush();
    expect(h.getTaskPageCount).toHaveBeenCalledTimes(1);
    second.unmount();

    emit("task");
    await flush();
    expect(h.getTaskPageCount).toHaveBeenCalledTimes(1);
    h.getTaskPageCount.mockResolvedValueOnce(pageCount({ mira: 3 }));
    const third = renderHook(() => useOpenTaskCountsByExecutor());
    expect(third.result.current).toEqual({});
    await flush();
    expect(third.result.current).toEqual({ mira: 3 });
  });

  it("a view mounted after a failed read reads again", async () => {
    h.getTaskPageCount
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(pageCount({ mira: 2 }));
    const first = renderHook(() => useOpenTaskCountsByExecutor());
    await flush();
    first.unmount();
    const second = renderHook(() => useOpenTaskCountsByExecutor());
    await flush();
    expect(second.result.current).toEqual({ mira: 2 });
  });

  it("signing in drops the previous session's counts, an answer still on its way included", async () => {
    let releaseOld: (v: TaskPageCountView) => void = () => {};
    h.getTaskPageCount
      .mockResolvedValueOnce(pageCount({ mira: 2 }))
      .mockImplementationOnce(() => new Promise((r) => (releaseOld = r)))
      .mockResolvedValueOnce(pageCount({ nora: 7 }));
    const { result } = renderHook(() => useOpenTaskCountsByExecutor());
    await flush();
    emit("task");

    act(() => void window.dispatchEvent(new Event(AUTH_LOGIN_EVENT)));
    expect(result.current).toEqual({});
    await flush();
    await act(async () => releaseOld(pageCount({ mira: 9 })));
    expect(result.current).toEqual({ nora: 7 });
  });
});
