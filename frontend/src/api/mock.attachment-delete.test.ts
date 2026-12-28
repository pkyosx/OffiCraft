// Mock twin of POST /api/attachments/uses, /delete and /restore: the server's
// refusals in its words, all or nothing, and seven days to restore.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __injectMockArtifactVersions,
  __injectMockChat,
  __injectMockReplyCard,
  __injectMockTask,
  __resetMock,
  mockApi,
} from "./mock";
import type { ReplyCard, TaskArtifactView, TaskView } from "./adapter";
import { ApiError } from "./errors";

const NOW = 1_790_000_000;
const DAY = 24 * 60 * 60;

const att = (id: string, filename = `${id}.md`, mime = "text/markdown") => ({
  id,
  url: `/api/chat/attachment/${id}`,
  filename,
  mime,
  isImage: mime.startsWith("image/"),
});

function chat(id: string, attachments: ReturnType<typeof att>[], over: object = {}) {
  __injectMockChat({
    id,
    from: "mira",
    to: "owner",
    body: "x",
    ts: NOW - 60,
    attachments,
    replyCardId: null,
    ...over,
  });
}

async function refusal(run: Promise<unknown>): Promise<[number, string]> {
  try {
    await run;
  } catch (e) {
    if (e instanceof ApiError) return [e.status, e.serverMessage];
    throw e;
  }
  throw new Error("expected a refusal");
}

const deletedOf = async (id: string) =>
  (await mockApi.listChatAttachments("mira")).find((a) => a.id === id)?.deleted;

beforeEach(() => {
  __resetMock();
  vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 });
});
afterEach(() => vi.useRealTimers());

describe("mock attachments", () => {
  it("lists every place of a file, and a card's own message as the card alone", async () => {
    const file = att("att-1", "計畫.md");
    chat("c-1", [file]);
    chat("c-2", [file], { ts: NOW - 30, deletedTs: NOW - 10 });
    chat("c-card", [file], { replyCardId: "rc-1" });
    __injectMockReplyCard({
      id: "rc-1",
      from: "mira",
      kind: "decision",
      summary: "可以收下嗎？",
      body: "",
      options: [],
      selectMode: "single",
      status: "answered",
      attachments: [file],
      createdTs: NOW,
      answeredTs: NOW,
      answer: { optionIdxs: null, text: "", attachments: [file] },
      chatMessageId: "c-card",
    } as unknown as ReplyCard);
    const artifact = {
      id: "ta-1",
      kind: "file",
      name: "計畫",
      filename: "計畫.md",
      mime: "text/markdown",
      url: "/api/chat/attachment/att-1",
      attachmentId: "att-1",
      versionCount: 2,
    } as TaskArtifactView;
    __injectMockTask({ id: "T-4", title: "關卡", steps: [], artifacts: [artifact] } as unknown as TaskView);
    __injectMockArtifactVersions("ta-1", [
      { ...artifact, id: 1, isImage: false, attachmentId: "att-1" } as never,
    ]);

    const mira = (await mockApi.getMember("mira")).name;
    const place = { from: "mira", fromName: mira, to: "owner", toName: "" };
    expect(await mockApi.listAttachmentUses(["att-1", "att-none"])).toEqual([
      {
        id: "att-1",
        filename: "計畫.md",
        deletable: true,
        reason: "",
        reasonText: "",
        chats: [
          { messageId: "c-2", ...place, ts: NOW - 30, messageDeleted: true },
          { messageId: "c-1", ...place, ts: NOW - 60, messageDeleted: false },
        ],
        replyCards: [
          { cardId: "rc-1", summary: "可以收下嗎？", side: "question" },
          { cardId: "rc-1", summary: "可以收下嗎？", side: "answer" },
        ],
        tasks: [
          { taskId: "T-4", title: "關卡", artifactId: "ta-1", version: "current" },
          { taskId: "T-4", title: "關卡", artifactId: "ta-1", version: "earlier" },
        ],
      },
      {
        id: "att-none",
        filename: "",
        deletable: false,
        reason: "not_found",
        reasonText: "attachment 'att-none' not found",
        chats: [],
        replyCards: [],
        tasks: [],
      },
    ]);

    await mockApi.deleteAttachments(["att-1"]);
    const mark = { restorableUntil: NOW + 7 * DAY };
    expect((await mockApi.listChat("mira")).find((m) => m.id === "c-1")!.attachments).toEqual([
      { ...file, deleted: mark },
    ]);
    const card = await mockApi.getReplyCard("rc-1");
    expect(card.attachments).toEqual([{ ...file, deleted: mark }]);
    expect(card.answer?.attachments).toEqual([{ ...file, deleted: mark }]);
    expect(await mockApi.listTaskArtifacts("T-4")).toEqual([{ ...artifact, url: "", deleted: mark }]);
    expect(await mockApi.listTaskArtifactVersions("T-4", "ta-1")).toMatchObject([{ url: "", deleted: mark }]);
  });

  it("deletes all or nothing, naming every file it cannot delete", async () => {
    chat("c-1", [att("att-1")]);
    expect(
      await refusal(mockApi.deleteAttachments(["att-1", "att-5d0c11a2b3c4", "att-5d0c11a2b3b0", "ava-1", "att-none"])),
    ).toEqual([
      409,
      "nothing was deleted: " +
        "attachment 'att-5d0c11a2b3c4' is in Collection: the owner must delete it there first, then it can be deleted here; " +
        "attachment 'att-5d0c11a2b3b0' is in Collection: the owner must delete it there first, then it can be deleted here; " +
        "attachment 'ava-1' is an avatar: it is changed in the avatar settings; " +
        "attachment 'att-none' not found",
    ]);
    expect(await deletedOf("att-1")).toBeUndefined();
    expect(await refusal(mockApi.deleteAttachments(["att-none"]))).toEqual([
      404,
      "nothing was deleted: attachment 'att-none' not found",
    ]);
  });

  it("keeps the first deletion of a file that is deleted again", async () => {
    chat("c-1", [att("att-1")]);
    await mockApi.deleteAttachments(["att-1"]);
    vi.setSystemTime((NOW + DAY) * 1000);
    await mockApi.deleteAttachments(["att-1"]);
    expect(await deletedOf("att-1")).toEqual({ restorableUntil: NOW + 7 * DAY });
  });

  it("restores until the seven days are over, all or nothing", async () => {
    chat("c-1", [att("att-1"), att("att-2")]);
    await mockApi.deleteAttachments(["att-1"]);
    vi.setSystemTime((NOW + 7 * DAY - 1) * 1000);
    await mockApi.deleteAttachments(["att-2"]);
    await mockApi.restoreAttachments(["att-1"]);
    expect(await deletedOf("att-1")).toBeUndefined();

    await mockApi.deleteAttachments(["att-1"]);
    const over = NOW + 7 * DAY - 1 + 7 * DAY;
    vi.setSystemTime(over * 1000);
    expect(await deletedOf("att-1")).toEqual({ restorableUntil: null });
    expect(await refusal(mockApi.restoreAttachments(["att-1", "att-none"]))).toEqual([
      409,
      "nothing was restored: " +
        "attachment 'att-1' was deleted more than 7 days ago and is gone for good; " +
        "attachment 'att-none' not found",
    ]);
  });

  it("takes 1 to 100 ids, a repeated one once", async () => {
    expect(await refusal(mockApi.listAttachmentUses([]))).toEqual([422, "ids must name at least one attachment"]);
    const many = Array.from({ length: 101 }, (_, i) => `att-${i}`);
    expect(await refusal(mockApi.deleteAttachments(many))).toEqual([
      422,
      "ids may name at most 100 attachments, got 101",
    ]);
    expect(await mockApi.listAttachmentUses([...many.slice(1), "att-1"])).toHaveLength(100);
  });

  it("refuses a deleted file in a new message, a new Collection file and a share link", async () => {
    const id = await mockApi.uploadAttachment(new Blob(["x"]), "a.md");
    await mockApi.postChat({ to: "mira", body: "x", attachments: [{ id }] });
    await mockApi.deleteAttachments([id]);
    const said = `attachment '${id}' was deleted`;
    expect(await refusal(mockApi.postChat({ to: "mira", body: "x", attachments: [{ id }] }))).toEqual([400, said]);
    expect(
      await refusal(mockApi.createSharedDoc({ kind: "file", name: "a", description: "", attachmentId: id })),
    ).toEqual([400, said]);
    expect(await refusal(mockApi.getChatAttachmentShareLink(id))).toEqual([404, said]);
    // Its bytes are withheld too: the served address replaces the data: URI.
    expect((await mockApi.listChatAttachments("mira"))[0]!.url).toBe(`/api/chat/attachment/${id}`);
  });

  it("tells open screens once per conversation which messages changed", async () => {
    chat("c-1", [att("att-1")]);
    chat("c-2", [att("att-1")]);
    const told: unknown[] = [];
    const stop = mockApi.subscribeEvents((topic, delta) => told.push([topic, delta?.filesChangedIn]));
    await mockApi.deleteAttachments(["att-1"]);
    await mockApi.restoreAttachments(["att-1"]);
    stop();
    expect(told).toEqual([
      ["chat", ["c-1", "c-2"]],
      ["chat", ["c-1", "c-2"]],
    ]);
  });
});
