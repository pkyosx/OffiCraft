import {
  __injectMockChat,
  __injectMockReplyCard,
  __injectMockTask,
  mockApi,
} from "../../src/api/mock";
import type { ChatAttachmentView, ReplyCard, TaskView } from "../../src/api/adapter";

export const LONG_NAME =
  "2026-Q4-客戶交付清單與驗收紀錄-final-v12-an_extraordinarily_long_filename_without_a_single_space.md";
export const SOON = { restorableUntil: Date.now() / 1000 + 5 * 86400 };
export const IMAGE_DATA_URL =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='600' height='400'%3E%3Crect width='600' height='400' fill='teal'/%3E%3C/svg%3E";

const file = (id: string, over: Partial<ChatAttachmentView> = {}): ChatAttachmentView => ({
  id,
  url: IMAGE_DATA_URL,
  filename: LONG_NAME,
  mime: "text/markdown",
  isImage: false,
  ...over,
});
const image = (id: string) => file(id, { mime: "image/svg+xml", isImage: true, filename: `${LONG_NAME}.svg` });

/** Two deleted files (one gone for good) between two that are not. */
export const FILES: ChatAttachmentView[] = [
  file("att-a"),
  { ...file("att-b"), deleted: SOON },
  { ...image("att-c"), deleted: { restorableUntil: null } },
  { ...file("att-d", { filename: "a.md" }), deleted: SOON },
];

const now = Date.now() / 1000;
const chat = (n: number, attachments: ChatAttachmentView[]) =>
  __injectMockChat({
    id: `c-${n}`,
    from: "mira",
    to: "owner",
    body: "",
    ts: now - n * 3600,
    attachments,
    replyCardId: null,
  });

const many = file("att-many");
for (let n = 0; n < 40; n += 1) chat(n, [many]);
for (let n = 100; n < 120; n += 1) chat(n, [image(`att-img-${n}`)]);
__injectMockReplyCard({
  id: "rc-1",
  from: "mira",
  kind: "decision",
  summary: `${LONG_NAME}，可以收下嗎？`,
  body: "",
  options: [],
  selectMode: "single",
  status: "waiting",
  attachments: [many],
  createdTs: now,
  answeredTs: null,
  answer: null,
  chatMessageId: null,
} as unknown as ReplyCard);
__injectMockTask({
  id: "T-400",
  title: LONG_NAME,
  steps: [],
  artifacts: [{ id: "ta-1", kind: "file", name: "x", filename: "x.md", mime: "text/markdown", url: "x", attachmentId: "att-many" }],
} as unknown as TaskView);
void mockApi.deleteAttachments(["att-img-101"]);
