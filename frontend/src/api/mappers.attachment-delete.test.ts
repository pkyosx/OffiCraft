import { describe, it, expect } from "vitest";
import {
  toAttachmentUses,
  toChatMessage,
  toGalleryAttachment,
  toReplyCard,
  toTaskArtifact,
  toTaskArtifactVersion,
} from "./mappers";

const DELETED = { ts: 100, by: "owner", restorable_until: 604900 };
const wireAtt = {
  id: "att-1",
  url: "/api/chat/attachment/att-1",
  filename: "a.md",
  mime: "text/markdown",
  is_image: false,
  deleted: DELETED,
};
const viewAtt = {
  id: "att-1",
  url: "/api/chat/attachment/att-1",
  filename: "a.md",
  mime: "text/markdown",
  isImage: false,
  deleted: { restorableUntil: 604900 },
};

describe("the deleted mark", () => {
  it("reaches chat attachments, gallery rows, both sides of a reply card, artifacts and versions", () => {
    const as = <T,>(w: unknown) => w as T;
    expect(
      toChatMessage(as({ id: "c-1", from: "m", to: "owner", body: "", ts: 1, attachments: [wireAtt] })).attachments,
    ).toEqual([viewAtt]);
    expect(
      toGalleryAttachment(as({ ...wireAtt, message_id: "c-1", from: "m", to: "owner", ts: 1 })),
    ).toEqual({ ...viewAtt, messageId: "c-1", from: "m", fromName: "", to: "owner", ts: 1 });
    const card = toReplyCard(
      as({ id: "rc-1", from: "m", attachments: [wireAtt], answer: { option_idxs: null, attachments: [wireAtt] } }),
    );
    expect(card.attachments).toEqual([viewAtt]);
    expect(card.answer?.attachments).toEqual([viewAtt]);
    expect(
      toTaskArtifact(as({ id: "ta-1", kind: "file", url: "", attachment_id: "att-1", deleted: DELETED })),
    ).toMatchObject({ url: "", attachmentId: "att-1", deleted: { restorableUntil: 604900 } });
    expect(
      toTaskArtifactVersion(as({ id: 1, kind: "file", url: "", attachment_id: "att-1", deleted: DELETED })),
    ).toMatchObject({ url: "", attachmentId: "att-1", deleted: { restorableUntil: 604900 } });
  });

  it("keeps null for a file that is gone for good, and is absent for one that is not deleted", () => {
    const row = { ...wireAtt, message_id: "c-1", from: "m", from_name: "", to: "owner", ts: 1 };
    expect(toGalleryAttachment({ ...row, deleted: { ...DELETED, restorable_until: null } }).deleted).toEqual({
      restorableUntil: null,
    });
    const { deleted: _, ...live } = row;
    expect("deleted" in toGalleryAttachment(live)).toBe(false);
  });
});

describe("toAttachmentUses", () => {
  it("maps every place and the reason", () => {
    expect(
      toAttachmentUses({
        id: "att-1",
        filename: "a.md",
        mime: "text/markdown",
        deletable: false,
        reason: "collection",
        reason_text: "attachment 'att-1' is in Collection: the owner must delete it there first, then it can be deleted here",
        deleted: DELETED,
        chats: [
          { message_id: "c-1", from: "m1", from_name: "Mira", to: "owner", to_name: "", ts: 5, message_deleted: true },
        ],
        reply_cards: [{ card_id: "rc-1", summary: "可以嗎？", side: "answer" }],
        tasks: [{ task_id: "T-4", title: "關卡", artifact_id: "ta-1", version: "earlier" }],
        collection: [{ doc_id: "sd-1", name: "規則", version: "current" }],
      }),
    ).toEqual({
      id: "att-1",
      filename: "a.md",
      deletable: false,
      reason: "collection",
      reasonText: "attachment 'att-1' is in Collection: the owner must delete it there first, then it can be deleted here",
      deleted: { restorableUntil: 604900 },
      chats: [
        { messageId: "c-1", from: "m1", fromName: "Mira", to: "owner", toName: "", ts: 5, messageDeleted: true },
      ],
      replyCards: [{ cardId: "rc-1", summary: "可以嗎？", side: "answer" }],
      tasks: [{ taskId: "T-4", title: "關卡", artifactId: "ta-1", version: "earlier" }],
    });
  });
});
