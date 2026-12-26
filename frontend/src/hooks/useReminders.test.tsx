import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { mockApi, __injectMockTask, __resetMock } from "../api/mock";
import type { ReminderFilter, TaskView } from "../api/adapter";
import { useReminders } from "./useReminders";

const task = (id: string, executorId: string) => ({ id, executorId, status: "in_progress" }) as TaskView;

describe("useReminders", () => {
  beforeEach(async () => {
    __resetMock();
    __injectMockTask(task("T-1", "mira"));
    __injectMockTask(task("T-2", "kip"));
    await mockApi.createReminder({ memberId: "mira", body: "own", remindTs: 4102444801 });
    await mockApi.createReminder({ taskId: "T-1", body: "one", remindTs: 4102444802 });
    await mockApi.createReminder({ taskId: "T-2", body: "two", remindTs: 4102444803 });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  const show = (filter: ReminderFilter) =>
    renderHook((f: ReminderFilter) => useReminders(f), { initialProps: filter });
  const bodies = (hook: ReturnType<typeof show>) => hook.result.current.reminders?.map((r) => r.body);

  it("reads what goes to one member, and again on a reminder event only", async () => {
    const list = vi.spyOn(mockApi, "listReminders");
    const hook = show({ recipientId: "mira" });
    await waitFor(() => expect(bodies(hook)).toEqual(["own", "one"]));
    await act(async () => __injectMockTask(task("T-4", "kip")));
    expect(list.mock.calls).toEqual([[{ recipientId: "mira" }]]);
    await act(() => mockApi.createReminder({ memberId: "mira", body: "new", remindTs: 4102444800 }).then(() => {}));
    await waitFor(() => expect(bodies(hook)).toEqual(["new", "own", "one"]));
  });

  it("reads several tasks' reminders in one request, and others when the tasks change", async () => {
    const list = vi.spyOn(mockApi, "listReminders");
    const hook = show({ taskIds: ["T-1", "T-2"] });
    await waitFor(() => expect(bodies(hook)).toEqual(["one", "two"]));
    expect(list.mock.calls).toEqual([[{ taskIds: ["T-1", "T-2"] }]]);
    await act(() => hook.result.current.create({ taskId: "T-2", body: "new", remindTs: 4102444800 }));
    await waitFor(() => expect(bodies(hook)).toEqual(["new", "one", "two"]));
    hook.rerender({ taskIds: ["T-1"] });
    await waitFor(() => expect(bodies(hook)).toEqual(["one"]));
  });

  it("asks the server nothing for a page without tasks", async () => {
    const list = vi.spyOn(mockApi, "listReminders");
    const hook = show({ taskIds: [] });
    await waitFor(() => expect(bodies(hook)).toEqual([]));
    expect(list).not.toHaveBeenCalled();
  });
});
