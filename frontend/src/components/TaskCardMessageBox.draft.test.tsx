import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { TasksPage } from "./TasksPage";
import { __resetMock, __injectMockTask } from "../api/mock";
import { api } from "../api";
import type { TaskView } from "../api/adapter";
import {
  getChatAttachError,
  saveChatDraftText,
  setChatAttachError,
  taskMessageDraftKey,
} from "../lib/chatDraftStore";
import { resetOutgoing } from "../lib/outbox";

function mkTask(over: Partial<TaskView>): TaskView {
  return {
    id: "task-draft-1",
    taskNo: "T-3001",
    title: "留草稿的",
    typeKey: "",
    description: "",
    status: "in_progress",
    priority: "mid",
    executorKind: "staff",
    executorId: "mira",
    creatorId: "",
    dedupeKey: "",
    deps: [],
    waitingReason: "",
    duplicateOf: "",
    createdTs: Date.now() / 1000 - 3600,
    updatedTs: Date.now() / 1000 - 60,
    closedTs: null,
    progressDone: 0,
    progressTotal: 0,
    steps: [],
    ...over,
  };
}

function renderPage() {
  return render(
    <I18nProvider>
      <TasksPage />
    </I18nProvider>,
  );
}

function stagedFileNames(container: HTMLElement): string[] {
  return [...container.querySelectorAll(".chat__preview-file")].map(
    (e) => e.textContent ?? "",
  );
}

beforeEach(() => {
  __resetMock();
  resetOutgoing();
  window.location.hash = "";
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("TaskCard message box", () => {
  it("restores the typed text and staged file after leaving the task page and coming back", async () => {
    __injectMockTask(mkTask({}));
    const first = renderPage();
    const input = await first.findByTestId("task-msg-input");
    fireEvent.change(input, { target: { value: "還沒寫完" } });
    fireEvent.change(
      first.container.querySelector(".chat__file-input") as HTMLInputElement,
      { target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] } },
    );
    await waitFor(() => expect(stagedFileNames(first.container)).toHaveLength(1));
    first.unmount();

    const second = renderPage();
    const restored = (await second.findByTestId("task-msg-input")) as HTMLTextAreaElement;
    expect(restored.value).toBe("還沒寫完");
    expect(stagedFileNames(second.container)).toEqual(["notes.txt5 B×"]);
  });

  it("drops a staging refusal after leaving the task page", async () => {
    __injectMockTask(mkTask({}));
    const page = renderPage();
    await page.findByTestId("task-msg-input");
    setChatAttachError(taskMessageDraftKey("task-draft-1"), "檔案太大");
    page.unmount();
    await Promise.resolve();

    expect(getChatAttachError(taskMessageDraftKey("task-draft-1"))).toBeNull();
  });

  it("keeps each task's draft to itself", async () => {
    __injectMockTask(mkTask({ id: "task-a", taskNo: "T-3002", title: "甲" }));
    __injectMockTask(mkTask({ id: "task-b", taskNo: "T-3003", title: "乙" }));
    const first = renderPage();
    await waitFor(() => expect(first.getAllByTestId("task-msg-input")).toHaveLength(2));
    const card = (title: string) =>
      first.getByText(title).closest("[data-task-id]") as HTMLElement;
    const inputOf = (title: string) =>
      card(title).querySelector("[data-testid='task-msg-input']") as HTMLTextAreaElement;
    fireEvent.change(inputOf("甲"), { target: { value: "只給甲" } });
    first.unmount();

    const second = renderPage();
    await waitFor(() => expect(second.getAllByTestId("task-msg-input")).toHaveLength(2));
    const valueOf = (title: string) =>
      (
        (second.getByText(title).closest("[data-task-id]") as HTMLElement).querySelector(
          "[data-testid='task-msg-input']",
        ) as HTMLTextAreaElement
      ).value;
    expect(valueOf("甲")).toBe("只給甲");
    expect(valueOf("乙")).toBe("");
  });

  it("starts empty after a send that succeeds once the page is already gone", async () => {
    __injectMockTask(mkTask({}));
    let settle: () => void = () => {};
    vi.spyOn(api, "postTaskMessage").mockImplementation(
      () => new Promise<void>((resolve) => (settle = resolve)),
    );
    const first = renderPage();
    fireEvent.change(await first.findByTestId("task-msg-input"), {
      target: { value: "送出途中離開" },
    });
    fireEvent.click(await first.findByTestId("task-msg-send"));
    first.unmount();
    settle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    vi.restoreAllMocks();

    const second = renderPage();
    const input = (await second.findByTestId("task-msg-input")) as HTMLTextAreaElement;
    expect(input.value).toBe("");
  });

  it("shows the sending message above an empty box after coming back while it is in flight, marks it not sent on failure, and resends it once without uploading the file again", async () => {
    __injectMockTask(mkTask({}));
    const upload = vi.spyOn(api, "uploadAttachment").mockResolvedValue("att-000000000009");
    let fail: () => void = () => {};
    const post = vi
      .spyOn(api, "postTaskMessage")
      .mockImplementationOnce(
        () => new Promise<void>((_, reject) => (fail = () => reject(new Error("offline")))),
      )
      .mockResolvedValue(undefined);
    const first = renderPage();
    fireEvent.change(await first.findByTestId("task-msg-input"), {
      target: { value: "送出途中切頁" },
    });
    fireEvent.change(
      first.container.querySelector(".chat__file-input") as HTMLInputElement,
      { target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] } },
    );
    await waitFor(() => expect(stagedFileNames(first.container)).toHaveLength(1));
    fireEvent.click(await first.findByTestId("task-msg-send"));
    first.unmount();

    const second = renderPage();
    const input = (await second.findByTestId("task-msg-input")) as HTMLTextAreaElement;
    expect(input.value).toBe("");
    const row = second.getByTestId("outgoing-message");
    expect(row.dataset.state).toBe("sending");

    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    fail();
    await waitFor(() => expect(row.dataset.state).toBe("failed"));
    expect(row.textContent).toBe("送出途中切頁notes.txt未送出 · 5 B");
    expect(input.value).toBe("");
    fireEvent.click(second.getByLabelText("重新傳送"));
    await waitFor(() => expect(second.queryByTestId("outgoing-message")).toBeNull());
    const sent = { body: "送出途中切頁", attachments: [{ id: "att-000000000009" }] };
    expect(post.mock.calls.map(([id, msg]) => [id, msg])).toEqual([
      ["task-draft-1", sent],
      ["task-draft-1", sent],
    ]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("a resend of a message that landed while its reply was lost finds it in the executor's chat and sends nothing more", async () => {
    __injectMockTask(mkTask({}));
    const upload = vi.spyOn(api, "uploadAttachment");
    const realPost = api.postTaskMessage.bind(api);
    const post = vi.spyOn(api, "postTaskMessage").mockImplementationOnce(async (id, msg) => {
      await realPost(id, msg);
      throw new Error("timeout");
    });
    const page = renderPage();
    fireEvent.change(await page.findByTestId("task-msg-input"), {
      target: { value: "其實送到了" },
    });
    fireEvent.change(
      page.container.querySelector(".chat__file-input") as HTMLInputElement,
      { target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] } },
    );
    await waitFor(() => expect(stagedFileNames(page.container)).toHaveLength(1));
    fireEvent.click(await page.findByTestId("task-msg-send"));
    await waitFor(() =>
      expect(page.getByTestId("outgoing-message").dataset.state).toBe("failed"),
    );

    fireEvent.click(page.getByLabelText("重新傳送"));
    await waitFor(() => expect(page.queryByTestId("outgoing-message")).toBeNull());
    expect(post).toHaveBeenCalledTimes(1);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("does not show a chat room's draft whose peer id equals the task id", async () => {
    __injectMockTask(mkTask({}));
    saveChatDraftText("task-draft-1", "聊天室的草稿");
    const page = renderPage();
    const input = (await page.findByTestId("task-msg-input")) as HTMLTextAreaElement;
    expect(input.value).toBe("");
  });

  it("starts empty after a successful send, and a failed one stays above the box as not sent, a click on it does not fold or unfold the card, until it is deleted", async () => {
    __injectMockTask(mkTask({}));
    const first = renderPage();
    const input = (await first.findByTestId("task-msg-input")) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "送出去了" } });
    fireEvent.click(await first.findByTestId("task-msg-send"));
    await waitFor(() => expect(input.value).toBe(""));
    await waitFor(() => expect(first.queryByTestId("outgoing-message")).toBeNull());
    first.unmount();

    const second = renderPage();
    const empty = (await second.findByTestId("task-msg-input")) as HTMLTextAreaElement;
    expect(empty.value).toBe("");

    vi.spyOn(api, "postTaskMessage").mockRejectedValue(new Error("offline"));
    fireEvent.change(empty, { target: { value: "送不出去" } });
    fireEvent.click(await second.findByTestId("task-msg-send"));
    await waitFor(() =>
      expect(second.getByTestId("outgoing-message").dataset.state).toBe("failed"),
    );
    second.unmount();

    const third = renderPage();
    const kept = (await third.findByTestId("task-msg-input")) as HTMLTextAreaElement;
    expect(kept.value).toBe("");
    expect(third.getByTestId("outgoing-message").textContent).toBe("未送出送不出去");
    const card = third.getByTestId("task-card");
    const expandedBefore = card.getAttribute("aria-expanded");
    fireEvent.click(third.getByText("送不出去"));
    expect(card.getAttribute("aria-expanded")).toBe(expandedBefore);
    fireEvent.click(third.getByLabelText("刪除"));
    expect(third.queryByTestId("outgoing-message")).toBeNull();
  });
});
