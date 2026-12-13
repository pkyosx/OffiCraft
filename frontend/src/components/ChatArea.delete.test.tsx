// ChatArea 「刪除」 — the owner deletes one of their own ordinary messages sent
// less than 24 hours ago. The entry sits in the bubble's toolbar, asks first,
// and the row then reads 「此訊息已刪除」, which opens the original in the
// 看原訊息 overlay.
// A quote of a deleted message says 「已刪除的訊息」 and carries no text.
//
// The thread comes from a mocked useChat (as in the other ChatArea tests); the
// delete call goes through the real api seam, spied.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor, within, act, screen } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ChatArea } from "./ChatArea";
import { api } from "../api";
import { ApiError } from "../api/errors";
import { codeForStatus } from "../api/errorCodes";
import { apiErrorFromResponse } from "../api/client";
import type { Member } from "../types";
import type { ChatMessage } from "../api/adapter";
import { resetChatDrafts } from "../lib/chatDraftStore";

let messages: ChatMessage[] = [];

vi.mock("../hooks/useWorkerCodenames", () => ({
  useWorkerCodenames: () => new Map(),
}));
vi.mock("../hooks/useChat", () => ({
  useChat: () => ({
    messages,
    peerLastReadTs: 0,
    send: vi.fn(() => Promise.resolve()),
    markRead: vi.fn(() => Promise.resolve()),
  }),
}));

const member: Member = {
  id: "m1",
  name: "Mira",
  role: "assistant",
  status: "online",
  lifecycle: "online",
  model: "opus",
  effort: "medium",
  kind: "staff",
  desiredMachineId: "",
  machine: null,
  account: null,
  contextPct: null,
  estimatedCost: null,
  bankedCost: null,
  terminalAttachCommand: "tmux -L officraft attach -t member-m1",
  refocusSince: null,
  lastOp: "",
  lastOpOk: null,
  lastOpLog: "",
  lastOpAt: null,
  unreadCount: 0,
};

const NOW = Date.now() / 1000;
const HOUR = 60 * 60;

function mkMsg(over: Partial<ChatMessage> & { id: string }): ChatMessage {
  return {
    from: "owner",
    to: "m1",
    body: "",
    ts: NOW - 60,
    attachments: [],
    replyCardId: null,
    replyCardStatus: null,
    replyTo: null,
    replyToChat: null,
    deletedTs: 0,
    taskId: null,
    ...over,
  };
}

function renderChat() {
  return render(
    <I18nProvider>
      <ChatArea key={member.id} member={member} />
    </I18nProvider>,
  );
}

const rowOf = (c: HTMLElement, id: string) =>
  c.querySelector(`[data-msg-id="${id}"]`) as HTMLElement;
const deleteButtonIn = (row: HTMLElement) =>
  within(row).queryByRole("button", { name: "刪除" });
const deletedOpenIn = (row: HTMLElement) =>
  row.querySelector(".chat__msg-deleted__open") as HTMLButtonElement | null;

describe("ChatArea 刪除", () => {
  beforeEach(() => {
    resetChatDrafts();
    Element.prototype.scrollIntoView = () => {};
    messages = [];
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("offers 刪除 only on the owner's own ordinary messages younger than 24 hours", () => {
    messages = [
      mkMsg({ id: "own-fresh", body: "剛送出的訊息" }),
      mkMsg({ id: "own-23h", body: "快一天前", ts: NOW - 23 * HOUR }),
      mkMsg({ id: "own-25h", body: "一天多前", ts: NOW - 25 * HOUR }),
      mkMsg({ id: "theirs", from: "m1", to: "owner", body: "對方的訊息" }),
      mkMsg({ id: "task", body: "[TaskID=T-1] 任務訊息", taskId: "T-1" }),
      mkMsg({ id: "card", body: "帶卡的訊息", replyCardId: "rc-1" }),
      mkMsg({ id: "done", body: "刪除過的", deletedTs: NOW - 30 }),
    ];
    const { container } = renderChat();
    const offered = messages
      .filter((m) => deleteButtonIn(rowOf(container, m.id)) !== null)
      .map((m) => m.id);
    expect(offered).toEqual(["own-fresh", "own-23h"]);
    expect(
      Array.from(
        rowOf(container, "own-fresh").querySelector(".chat__msg-actions")!.children,
      ).map((b) => b.getAttribute("aria-label")),
    ).toEqual(["回覆這則", "複製訊息", "刪除"]);
  });

  it("asks first, deletes by id on confirm, and the row turns into 「此訊息已刪除」", async () => {
    messages = [mkMsg({ id: "c-9", body: "打錯字的訊息" })];
    const chatDelete = vi
      .spyOn(api, "deleteChatMessage")
      .mockResolvedValue({ ...messages[0], deletedTs: NOW });
    const { container, getByTestId, queryByTestId } = renderChat();

    fireEvent.click(deleteButtonIn(rowOf(container, "c-9"))!);
    const dialog = getByTestId("chat-delete-confirm");
    expect(dialog.textContent).toBe("刪除這則訊息？無法復原。取消刪除");
    expect(screen.getByRole("dialog", { name: "刪除這則訊息？" })).toBe(dialog);
    expect(chatDelete).not.toHaveBeenCalled();

    fireEvent.click(getByTestId("chat-delete-confirm-btn"));
    await waitFor(() => expect(queryByTestId("chat-delete-confirm")).toBeNull());
    expect(chatDelete.mock.calls).toEqual([["c-9"]]);

    const row = rowOf(container, "c-9");
    expect(deletedOpenIn(row)!.textContent).toBe("此訊息已刪除");
    expect(deletedOpenIn(row)!.getAttribute("aria-haspopup")).toBe("dialog");
    expect(row.textContent).not.toContain("打錯字的訊息");
    expect(row.querySelector(".chat__msg-bubble")).toBeNull();
    expect(deleteButtonIn(row)).toBeNull();
  });

  it("cancel closes the dialog without calling the server", () => {
    messages = [mkMsg({ id: "c-9", body: "留著" })];
    const chatDelete = vi.spyOn(api, "deleteChatMessage");
    const { container, getByTestId, queryByTestId } = renderChat();
    fireEvent.click(deleteButtonIn(rowOf(container, "c-9"))!);
    fireEvent.click(within(getByTestId("chat-delete-confirm")).getByText("取消"));
    expect(queryByTestId("chat-delete-confirm")).toBeNull();
    expect(chatDelete).not.toHaveBeenCalled();
    expect(rowOf(container, "c-9").textContent).toContain("留著");
  });

  it("a deleted row keeps its send time, drops 已讀, shows none of the original, and opens it in the 看原訊息 overlay", async () => {
    messages = [
      mkMsg({
        id: "r-1",
        body: "原本的內容",
        deletedTs: NOW - 10,
        attachments: [
          { id: "a1", url: "/x", filename: "p.pdf", mime: "application/pdf", isImage: false },
        ],
      }),
      mkMsg({ id: "plain", body: "普通的一則" }),
    ];
    const get = vi
      .spyOn(api, "getChatMessage")
      .mockResolvedValue({ ...messages[0], body: "原本的內容，讀回來的完整版" });
    const { container } = renderChat();
    const row = rowOf(container, "r-1");
    const control = rowOf(container, "plain");

    expect(row.className).toBe("chat__msg chat__msg--me");
    expect(row.querySelector(".chat__msg-time")).not.toBeNull();
    expect(row.querySelector(".chat__msg-read")).toBeNull();
    expect(row.textContent).not.toContain("原本的內容");
    expect(row.textContent).not.toContain("p.pdf");
    expect(control.textContent).toContain("普通的一則");
    expect(document.querySelector(".md-preview")).toBeNull();

    await act(async () => {
      fireEvent.click(deletedOpenIn(row)!);
    });
    expect(get.mock.calls).toEqual([["r-1"]]);
    const overlay = document.querySelector(".md-preview")!;
    expect(overlay).toBeTruthy();
    expect(overlay.textContent).toContain("原本的內容，讀回來的完整版");
    // The thread row stays the placeholder while the overlay is open.
    expect(row.textContent).not.toContain("原本的內容");

    fireEvent.click(overlay.querySelector(".md-preview__close")!);
    expect(document.querySelector(".md-preview")).toBeNull();
    expect(deletedOpenIn(rowOf(container, "r-1"))!.textContent).toBe("此訊息已刪除");
    expect(rowOf(container, "r-1").textContent).not.toContain("原本的內容");
  });

  it("an attachment-only deleted message opens with its attachment and no text block", async () => {
    messages = [
      mkMsg({
        id: "r-2",
        deletedTs: NOW - 10,
        attachments: [
          { id: "att-img", url: "/api/chat/attachment/att-img", filename: "shot.png", mime: "image/png", isImage: true },
        ],
      }),
    ];
    vi.spyOn(api, "getChatMessage").mockResolvedValue(messages[0]);
    const { container } = renderChat();
    expect(rowOf(container, "r-2").querySelector("img")).toBeNull();

    await act(async () => {
      fireEvent.click(deletedOpenIn(rowOf(container, "r-2"))!);
    });
    const overlay = document.querySelector(".md-preview")!;
    expect(overlay.querySelectorAll(".chat__msg-attachments img.chat__msg-image")).toHaveLength(1);
    expect(overlay.querySelector(".md-preview__md")).toBeNull();
  });

  it("says the overlay's own failure sentence beside the deleted row when the read fails", async () => {
    messages = [mkMsg({ id: "r-1", body: "原本的內容", deletedTs: NOW - 10 })];
    vi.spyOn(api, "getChatMessage").mockRejectedValue(new Error("offline"));
    const { container } = renderChat();
    await act(async () => {
      fireEvent.click(deletedOpenIn(rowOf(container, "r-1"))!);
    });
    expect(document.querySelector(".md-preview")).toBeNull();
    expect(
      rowOf(container, "r-1").querySelector("[data-testid='msg-quote-error']"),
    ).not.toBeNull();
  });

  it("a delete made in another owner tab turns a held row deleted from its delta alone, with no request", async () => {
    const sinks: Array<(topic: string, delta?: unknown) => void> = [];
    vi.spyOn(api, "subscribeEvents").mockImplementation((fn) => {
      sinks.push(fn as (topic: string, delta?: unknown) => void);
      return () => {};
    });
    messages = [
      mkMsg({ id: "old-1", body: "很早送出的那則", ts: NOW - 3 * HOUR }),
      mkMsg({ id: "old-2", body: "另一則", ts: NOW - 2 * HOUR }),
    ];
    const get = vi.spyOn(api, "getChatMessage");
    const { container } = renderChat();

    const emit = (names: Record<string, string>, deletedTs?: number) =>
      act(async () => {
        for (const sink of sinks)
          sink("chat", { topic: "chat", names, ids: Object.values(names), ...(deletedTs ? { deletedTs } : {}) });
        await Promise.resolve();
      });
    await emit({ id: "old-2", from: "owner", to: "m1" });
    expect(rowOf(container, "old-2").textContent).toContain("另一則");

    await emit({ id: "old-1", from: "owner", to: "m1" }, NOW - 5);
    expect(deletedOpenIn(rowOf(container, "old-1"))).not.toBeNull();
    expect(rowOf(container, "old-1").textContent).not.toContain("很早送出的那則");
    expect(rowOf(container, "old-2").textContent).toContain("另一則");
    expect(get).not.toHaveBeenCalled();
  });

  it("a quote of a deleted message says 「已刪除的訊息」 and carries no text", () => {
    messages = [
      mkMsg({
        id: "q-deleted",
        from: "m1",
        to: "owner",
        body: "回你剛剛那句",
        replyTo: "gone-1",
        replyToChat: {
          id: "gone-1",
          from: "owner",
          fromName: "",
          to: "m1",
          toName: "",
          content: "",
          deleted: true,
        },
      }),
      mkMsg({
        id: "q-plain",
        from: "m1",
        to: "owner",
        body: "回另一句",
        replyTo: "kept-1",
        replyToChat: {
          id: "kept-1",
          from: "owner",
          fromName: "",
          to: "m1",
          toName: "",
          content: "還在的那句",
          deleted: false,
        },
      }),
    ];
    const { container } = renderChat();
    const bodyOf = (id: string) =>
      rowOf(container, id).querySelector(".chat__msg-quote__body")!.textContent;
    expect(bodyOf("q-deleted")).toBe("已刪除的訊息");
    expect(bodyOf("q-plain")).toBe("還在的那句");
  });

  it("says the server's reason in the dialog when the delete is refused, and leaves the message alone", async () => {
    messages = [mkMsg({ id: "c-9", body: "還在" })];
    const reason =
      "chat message 'c-9' was sent more than 24 hours ago — only messages younger than 24 hours can be deleted";
    const chatDelete = vi
      .spyOn(api, "deleteChatMessage")
      .mockRejectedValue(
        new ApiError("http 409 for DELETE /api/chat/c-9", 409, codeForStatus(409), reason),
      );
    const { container, getByTestId } = renderChat();
    fireEvent.click(deleteButtonIn(rowOf(container, "c-9"))!);
    fireEvent.click(getByTestId("chat-delete-confirm-btn"));
    await waitFor(() =>
      expect(
        getByTestId("chat-delete-confirm").querySelector(".confirm-modal__error")?.textContent,
      ).toBe(reason),
    );
    expect(chatDelete.mock.calls).toEqual([["c-9"]]);
    expect(rowOf(container, "c-9").textContent).toContain("還在");
    expect(deletedOpenIn(rowOf(container, "c-9"))).toBeNull();
  });

  it("a refusal by the encrypted channel itself is told in the console's words, the worker's as detail", async () => {
    messages = [mkMsg({ id: "c-9", body: "還在" })];
    vi.spyOn(api, "deleteChatMessage").mockRejectedValue(
      apiErrorFromResponse(502, "DELETE", "/api/chat/c-9", {
        error: { code: "channel_key_refused", message: "encrypted channel failed; nothing was sent unencrypted: the station refused this browser's key" },
      }),
    );
    const { container, getByTestId } = renderChat();
    fireEvent.click(deleteButtonIn(rowOf(container, "c-9"))!);
    fireEvent.click(getByTestId("chat-delete-confirm-btn"));
    await waitFor(() =>
      expect(getByTestId("chat-delete-confirm").querySelector(".confirm-modal__error")?.textContent).toBe(
        "站台不再接受這個瀏覽器的加密通道金鑰，這個請求沒有送出。 技術細節：encrypted channel failed; nothing was sent unencrypted: the station refused this browser's key",
      ),
    );
  });

  it("falls back to its own sentence when the failure carries no server reason", async () => {
    messages = [mkMsg({ id: "c-9", body: "還在" })];
    vi.spyOn(api, "deleteChatMessage").mockRejectedValue(new Error("offline"));
    const { container, getByTestId } = renderChat();
    fireEvent.click(deleteButtonIn(rowOf(container, "c-9"))!);
    fireEvent.click(getByTestId("chat-delete-confirm-btn"));
    await waitFor(() =>
      expect(
        getByTestId("chat-delete-confirm").querySelector(".confirm-modal__error")?.textContent,
      ).toBe("刪除失敗，請稍後重試"),
    );
  });
});
