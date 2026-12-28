import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import type { UseReminders } from "../hooks/useReminders";
import type { ReminderView } from "../types";
import { RemindersProvider } from "../hooks/useReminders";
import { defaultReminderTs, ReminderList } from "./ReminderList";
import { TaskReminders } from "./TaskReminders";

const local = (day: number, h: number, m: number, s = 0) => new Date(2026, 11, day, h, m, s).getTime() / 1000;

const reminder = (over: Partial<ReminderView>): ReminderView => ({
  id: "rm-1",
  memberId: "mira",
  taskId: null,
  taskTitle: null,
  recipientId: over.memberId ?? "mira",
  body: "Send the report",
  remindTs: local(26, 16, 0),
  createdBy: "mira",
  createdTs: local(26, 9, 0),
  ...over,
});

const sourceOf = (reminders: ReminderView[]): UseReminders => ({
  reminders,
  create: vi.fn(async () => {}),
  update: vi.fn(async () => {}),
  remove: vi.fn(async () => {}),
});

const show = (source: UseReminders, showTask = true) =>
  render(
    <I18nProvider>
      <ReminderList target={{ memberId: "mira" }} showTask={showTask} source={source} onClose={() => {}} />
    </I18nProvider>,
  );

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 11, 26, 15, 20));
});
afterEach(() => {
  vi.useRealTimers();
  window.location.hash = "";
});

describe("ReminderList", () => {
  it("shows a member's reminders with day, time left and the task they belong to", () => {
    show(
      sourceOf([
        reminder({}),
        reminder({ id: "rm-2", remindTs: local(27, 9, 30), body: "Check the quote" }),
        reminder({ id: "rm-3", remindTs: local(30, 9, 30) }),
        reminder({ id: "rm-5", memberId: null, taskId: "T-1", taskTitle: "Ship it", remindTs: local(31, 9, 30) }),
      ]),
    );
    expect(screen.getAllByTestId("reminder-row").map((c) => c.textContent)).toEqual([
      "12/26 16:0040mSend the report",
      "12/27 09:3018hCheck the quote",
      "12/30 09:304dSend the report",
      "12/31 09:305d#T-1Ship itSend the report",
    ]);
    expect(screen.getAllByTestId("reminder-left").map((c) => c.getAttribute("data-hint"))).toEqual([
      "40 分鐘後", "18 小時後", "4 天後", "5 天後",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "查看任務" }));
    expect(window.location.hash).toBe("#tasks/T-1");
  });

  it("leaves the task out when told to", () => {
    show(sourceOf([reminder({ memberId: null, taskId: "T-1", taskTitle: "Ship it" })]), false);
    expect(screen.getByTestId("reminder-row").textContent).toBe("12/26 16:0040mSend the report");
  });

  it("adds a reminder at the offered time unless another is picked", async () => {
    const source = sourceOf([]);
    show(source);
    expect(screen.getByText("還沒有提醒")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "+ 新增提醒" }));
    expect(screen.getByRole("button", { name: "新增" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("內容"), { target: { value: " Ask Leo " } });
    fireEvent.change(screen.getByLabelText(/^日期/), { target: { value: "2026-12-28" } });
    fireEvent.change(screen.getByLabelText("時"), { target: { value: "18" } });
    fireEvent.change(screen.getByLabelText("分"), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: "新增" }));
    await waitFor(() => expect(screen.queryByTestId("reminder-form")).toBeNull());
    expect(source.create).toHaveBeenCalledWith({ memberId: "mira", body: "Ask Leo", remindTs: local(28, 18, 30) });
  });

  it("edits the text without moving a time that carries seconds", async () => {
    const source = sourceOf([reminder({ remindTs: local(26, 16, 0, 25) })]);
    show(source);
    fireEvent.click(screen.getByRole("button", { name: "修改提醒" }));
    fireEvent.change(screen.getByLabelText("內容"), { target: { value: "Changed" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.queryByTestId("reminder-form")).toBeNull());
    expect(source.update).toHaveBeenCalledWith("rm-1", { body: "Changed", remindTs: local(26, 16, 0, 25) });
  });

  it("deletes a reminder only once confirmed, and says so when that fails", async () => {
    const source = sourceOf([reminder({})]);
    source.remove = vi.fn().mockRejectedValueOnce(new Error("refused")).mockResolvedValue(undefined);
    show(source);
    fireEvent.click(screen.getByRole("button", { name: "刪除" }));
    const confirm = within(screen.getByTestId("reminder-delete-confirm"));
    expect(source.remove).not.toHaveBeenCalled();
    fireEvent.click(confirm.getByRole("button", { name: "刪除" }));
    await waitFor(() => expect(confirm.getByText("沒有刪除成功，請稍後再試")).toBeTruthy());
    fireEvent.click(confirm.getByRole("button", { name: "刪除" }));
    await waitFor(() => expect(screen.queryByTestId("reminder-delete-confirm")).toBeNull());
    expect(source.remove).toHaveBeenLastCalledWith("rm-1");
  });

  it("refuses a time that has passed and keeps the form when a save fails", async () => {
    const source = sourceOf([reminder({})]);
    source.update = vi.fn(async () => Promise.reject(new Error("refused")));
    show(source);
    fireEvent.click(screen.getByRole("button", { name: "修改提醒" }));
    fireEvent.change(screen.getByLabelText("時"), { target: { value: "15" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    expect(screen.getByRole("alert").textContent).toBe("請選一個還沒到的時間");
    expect(source.update).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("時"), { target: { value: "17" } });
    fireEvent.click(screen.getByRole("button", { name: "儲存" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("沒有存成功，請稍後再試"));
    expect(screen.getByRole("button", { name: "儲存" })).toHaveProperty("disabled", false);
  });

  it("counts the time left down by the minute", () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    vi.setSystemTime(new Date(2026, 11, 26, 15, 20));
    show(sourceOf([reminder({ remindTs: local(26, 15, 50) })]));
    expect(screen.getByTestId("reminder-left").textContent).toBe("30m");
    act(() => void vi.advanceTimersByTime(2 * 60_000));
    expect(screen.getByTestId("reminder-left").textContent).toBe("28m");
  });
});

describe("defaultReminderTs", () => {
  it.each([
    ["15:20", local(26, 15, 20), local(26, 16, 0)],
    ["15:30", local(26, 15, 30), local(26, 16, 0)],
    ["15:31", local(26, 15, 31), local(26, 17, 0)],
    ["23:45", local(26, 23, 45), local(27, 1, 0)],
  ])("at %s offers the next full hour at least half an hour away", (_at, now, want) => {
    expect(defaultReminderTs(now)).toBe(want);
  });
});

describe("TaskReminders", () => {
  const button = (source: UseReminders) =>
    render(
      <I18nProvider>
        <RemindersProvider value={source}>
          <TaskReminders taskId="T-1" />
        </RemindersProvider>
      </I18nProvider>,
    );

  it("counts this task's reminders and opens its list, which a press outside closes", () => {
    button(
      sourceOf([
        reminder({ memberId: null, taskId: "T-2" }),
        reminder({ id: "rm-2", memberId: null, taskId: "T-1", remindTs: local(26, 18, 0), body: "Ask design" }),
        reminder({ id: "rm-3", memberId: null, taskId: "T-1", remindTs: local(29, 10, 0) }),
      ]),
    );
    const alarm = screen.getByRole("button", { name: "查看這個任務的提醒 · 共 2 個" });
    expect(alarm.textContent).toBe("2");
    fireEvent.click(alarm);
    expect(within(screen.getByRole("dialog")).getAllByTestId("reminder-row").map((c) => c.textContent)).toEqual([
      "12/26 18:002hAsk design",
      "12/29 10:003dSend the report",
    ]);
    act(() => void fireEvent.mouseDown(document.body));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows no number on a task that has none, and adds one to the task", async () => {
    const source = sourceOf([]);
    button(source);
    const alarm = screen.getByRole("button", { name: "查看這個任務的提醒" });
    expect(alarm.textContent).toBe("");
    fireEvent.click(alarm);
    fireEvent.click(screen.getByRole("button", { name: "+ 新增提醒" }));
    fireEvent.change(screen.getByLabelText("內容"), { target: { value: "Ask design" } });
    fireEvent.click(screen.getByRole("button", { name: "新增" }));
    await waitFor(() =>
      expect(source.create).toHaveBeenCalledWith({ taskId: "T-1", body: "Ask design", remindTs: local(26, 16, 0) }),
    );
  });
});
