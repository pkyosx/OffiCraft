// chatDraftStore.test.ts — the store that OUTLIVES a room (T-48, R13-4).
//
// 🔴 WHY THIS FILE EXISTS. `ChatArea` is mounted under `key={peerId}`, so every
// piece of per-conversation state dies with the room. This module is the ONE
// deliberate exception: a draft and its staged files have to survive leaving the
// room, because that is what a draft IS.
//
// So the rule this file keeps is narrow and mechanical: NOTHING IN THIS MODULE
// MAY BE MUTABLE STATE THAT IS NOT KEYED BY PEER. A `let lastError` here is one
// room's sentence shown in another room, and no component test would go red.
//
// 🔴 WHAT THIS FILE CANNOT KEEP, AND WHO KEEPS IT (T-48, R14-3.1). The store's
// header claims everything surviving a room switch now lives here. This test
// cannot check that claim: it reads THIS file, the one file already obeying it.
// The instance that actually happened was `liveComposers` — a second
// module-level, peer-keyed table grown in `ChatArea.tsx` — and a one-file
// census is blind to it by construction. `lint:async-landing`'s MODULE_STATE
// register is the census over the whole chat import graph; this one is the
// narrow rule for the file that is the exception.

import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  clearChatDraft,
  getChatDraft,
  openDraftAttachErrorScope,
  moveChatDraft,
  replyCardAdditionDraftKey,
  replyCardAnswerDraftKey,
  restoreChatDraft,
  getChatDraftAttachments,
  getChatAttachError,
  hasAnyChatDraft,
  resetChatDrafts,
  saveChatDraftPicks,
  saveChatDraftQuote,
  saveChatDraftText,
  setChatAttachError,
  openChatAttachErrorScope,
  subscribeChatDraft,
  updateChatDraftAttachments,
} from "./chatDraftStore";

const SOURCE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "chatDraftStore.ts"),
  "utf8",
);

const A = "m-aaa";
const B = "m-bbb";

beforeEach(() => resetChatDrafts());

describe("chatDraftStore", () => {
  it("keeps every room's draft, attachments and error to itself", () => {
    saveChatDraftText(A, "for A", "c-1");
    saveChatDraftText(B, "for B");
    updateChatDraftAttachments(A, () => [
      { id: "att-a", name: "a.png" } as never,
    ]);
    setChatAttachError(B, "太大了");

    expect(getChatDraft(A)).toMatchObject({ text: "for A", replyTo: "c-1" });
    expect(getChatDraft(B)).toMatchObject({ text: "for B" });
    expect(getChatDraft(B)?.replyTo).toBeUndefined();
    expect(getChatDraftAttachments(A)).toHaveLength(1);
    expect(getChatDraftAttachments(B)).toHaveLength(0);
    expect(getChatAttachError(A)).toBeNull();
    expect(getChatAttachError(B)).toBe("太大了");
  });

  it("keeps a quoted passage as a draft on its own and across text and attachment writes", () => {
    expect(hasAnyChatDraft()).toBe(false);
    saveChatDraftQuote(A, "引用的段落");
    expect(hasAnyChatDraft()).toBe(true);
    expect(getChatDraft(A)).toEqual({
      text: "",
      attachments: [],
      replyTo: undefined,
      replyExcerpt: undefined,
      quote: "引用的段落",
    });

    saveChatDraftText(A, "回覆");
    updateChatDraftAttachments(A, () => [{ key: "pa-1" } as never]);
    expect(getChatDraft(A)).toEqual({
      text: "回覆",
      attachments: [{ key: "pa-1" }],
      replyTo: undefined,
      replyExcerpt: undefined,
      quote: "引用的段落",
    });

    saveChatDraftText(A, "");
    updateChatDraftAttachments(A, () => []);
    saveChatDraftQuote(A, "");
    expect(getChatDraft(A)).toBeUndefined();
    expect(hasAnyChatDraft()).toBe(false);
  });

  it("keeps the picked options across text, attachment and quote writes; none picked is a draft, untouched is not", () => {
    saveChatDraftPicks(A, [1]);
    saveChatDraftText(A, "回覆");
    updateChatDraftAttachments(A, () => [{ key: "pa-1" } as never]);
    saveChatDraftQuote(A, "引用");
    expect(getChatDraft(A)).toEqual({ text: "回覆", attachments: [{ key: "pa-1" }], quote: "引用", optionIdxs: [1] });

    saveChatDraftPicks(A, []);
    saveChatDraftText(A, "");
    updateChatDraftAttachments(A, () => []);
    saveChatDraftQuote(A, "");
    expect(getChatDraft(A)).toEqual({ text: "", attachments: [], optionIdxs: [] });
    expect(hasAnyChatDraft()).toBe(true);

    saveChatDraftPicks(A, undefined);
    expect(hasAnyChatDraft()).toBe(false);
  });

  it("drops the whole draft on clear and notifies only that room", () => {
    saveChatDraftText(A, "for A");
    updateChatDraftAttachments(A, () => [{ key: "pa-1" } as never]);
    saveChatDraftQuote(A, "引用");
    saveChatDraftText(B, "for B");
    let seenA = 0;
    let seenB = 0;
    subscribeChatDraft(A, () => (seenA += 1));
    subscribeChatDraft(B, () => (seenB += 1));

    clearChatDraft(A);

    expect(getChatDraft(A)).toBeUndefined();
    expect(getChatDraft(B)).toEqual({
      text: "for B",
      attachments: [],
      replyTo: undefined,
      replyExcerpt: undefined,
      quote: undefined,
    });
    expect([seenA, seenB]).toEqual([1, 0]);
  });

  it("restores a failed send's draft under whatever was written meanwhile", () => {
    restoreChatDraft(A, {
      text: "原本的字",
      attachments: [{ key: "pa-1" } as never],
      quote: "原本的引用",
    });
    expect(getChatDraft(A)).toEqual({
      text: "原本的字",
      attachments: [{ key: "pa-1" }],
      replyTo: undefined,
      replyExcerpt: undefined,
      quote: "原本的引用",
    });

    clearChatDraft(A);
    saveChatDraftText(A, "新打的字");
    updateChatDraftAttachments(A, () => [{ key: "pa-2" } as never]);
    restoreChatDraft(A, {
      text: "原本的字",
      attachments: [{ key: "pa-1" } as never],
      quote: "原本的引用",
    });
    expect(getChatDraft(A)).toEqual({
      text: "新打的字",
      attachments: [{ key: "pa-1" }, { key: "pa-2" }],
      replyTo: undefined,
      replyExcerpt: undefined,
      quote: "原本的引用",
    });
  });

  it("moves a draft to another key without its picks, behind what that one already holds", () => {
    const from = replyCardAdditionDraftKey("rc-1");
    const to = replyCardAnswerDraftKey("rc-1");
    const file = (key: string) => ({ key, file: new Blob(), previewUri: "", filename: key, size: 1, isImage: false });
    restoreChatDraft(from, { text: "不要", attachments: [file("a")], quote: "段落", optionIdxs: [1] });
    moveChatDraft(from, to);
    expect(getChatDraft(from)).toBeUndefined();
    expect(getChatDraft(to)).toEqual({ text: "不要", attachments: [file("a")], quote: "段落" });
    restoreChatDraft(from, { text: "用白室", attachments: [file("b")] });
    moveChatDraft(from, to);
    expect(getChatDraft(to)).toEqual({ text: "不要\n用白室", attachments: [file("a"), file("b")], quote: "段落" });
    moveChatDraft(from, to);
    expect(getChatDraft(to)?.text, "nothing to move").toBe("不要\n用白室");
  });

  it("drops a draft key's notice when its last composer closes, and leaves a chat room's notice to the chat page", async () => {
    const K = replyCardAnswerDraftKey("rc-1");
    const closeChat = openChatAttachErrorScope();
    const closeDraft = openDraftAttachErrorScope(K);
    setChatAttachError(A, "聊天的圖片太大");
    setChatAttachError(K, "回覆框的檔案太大");

    closeChat();
    await Promise.resolve();
    expect(getChatAttachError(A)).toBeNull();
    expect(getChatAttachError(K)).toBe("回覆框的檔案太大");

    const reopenChat = openChatAttachErrorScope();
    setChatAttachError(A, "聊天的圖片太大");
    closeDraft();
    await Promise.resolve();
    expect(getChatAttachError(K)).toBeNull();
    expect(getChatAttachError(A)).toBe("聊天的圖片太大");
    reopenChat();
  });

  it("keeps a draft key's notice when a composer for the same key reopens in the same tick", async () => {
    const K = replyCardAnswerDraftKey("rc-1");
    const close = openDraftAttachErrorScope(K);
    setChatAttachError(K, "檔案太大");
    close();
    const closeAgain = openDraftAttachErrorScope(K);
    await Promise.resolve();
    expect(getChatAttachError(K)).toBe("檔案太大");
    closeAgain();
  });

  it("keeps a draft key's notice while another composer for that key is still open", async () => {
    const K = replyCardAnswerDraftKey("rc-1");
    const closeFirst = openDraftAttachErrorScope(K);
    const closeSecond = openDraftAttachErrorScope(K);
    setChatAttachError(K, "檔案太大");
    closeFirst();
    await Promise.resolve();
    expect(getChatAttachError(K)).toBe("檔案太大");
    closeSecond();
    await Promise.resolve();
    expect(getChatAttachError(K)).toBeNull();
  });

  it("keeps a refusal raised for a draft key after its last composer closed", async () => {
    const K = replyCardAnswerDraftKey("rc-1");
    const close = openDraftAttachErrorScope(K);
    setChatAttachError(K, "舊的拒絕");
    close();
    setChatAttachError(K, "關閉後才讀完的檔案太大");
    await Promise.resolve();
    expect(getChatAttachError(K)).toBe("關閉後才讀完的檔案太大");
  });

  it("notifies only the room that changed", () => {
    let seenA = 0;
    let seenB = 0;
    subscribeChatDraft(A, () => seenA++);
    subscribeChatDraft(B, () => seenB++);

    saveChatDraftText(A, "typing");
    setChatAttachError(A, "太大了");

    expect(seenA).toBe(2);
    expect(seenB).toBe(0);
  });

  it("hands back one frozen empty list, so a subscriber does not re-render forever", () => {
    // useSyncExternalStore re-renders whenever the snapshot's identity changes;
    // a fresh [] per read is an infinite loop rather than a wrong pixel.
    expect(getChatDraftAttachments(A)).toBe(getChatDraftAttachments(B));
  });

  it("keeps a refusal alive while any chat surface still holds the scope open", () => {
    // The scope is a COUNT, not a flag: closing one surface while another is
    // still up must not drop the notices the second one is showing. Nothing
    // mounts two office pages today, so no component test reaches this — it is
    // the half of `openChatAttachErrorScope` React cannot exercise.
    setChatAttachError(A, "圖片太大");
    const closeFirst = openChatAttachErrorScope();
    const closeSecond = openChatAttachErrorScope();

    closeFirst();
    return Promise.resolve().then(() => {
      expect(getChatAttachError(A)).toBe("圖片太大");
      closeSecond();
      return Promise.resolve().then(() => {
        expect(getChatAttachError(A)).toBeNull();
      });
    });
  });

  it("does not drop a refusal raised after the last surface closed", () => {
    // The close is deferred, so a `FileReader` landing in that gap would be
    // swept up by a decision taken before it existed. The doomed list is
    // captured at close time for exactly this.
    const close = openChatAttachErrorScope();
    close();
    setChatAttachError(A, "圖片太大");
    return Promise.resolve().then(() => {
      expect(getChatAttachError(A)).toBe("圖片太大");
    });
  });

  it("declares no module-level mutable state that is not keyed by peer", () => {
    // The census, reduced to the one rule that matters here. A top-level `let`
    // or `var` in this module is state shared by every room — the exact shape
    // `key={peerId}` was introduced to delete, reappearing where no component
    // test can see it. Keyed containers (Map/Set) and frozen constants are the
    // permitted forms.
    //
    // 🔴 THE ONE EXCEPTION, NAMED RATHER THAN INFERRED (R16 D-2). The chat
    // page's notice SCOPE needs two plain counters (how many surfaces are open,
    // and which close a deferred sweep belongs to). A number cannot hold a
    // peer's value, so it is not the shape this rule bans — but "it's only a
    // number" is a judgement, so each one is listed here by name and pinned to
    // a numeric initializer. A `let` holding anything else, or a name not on
    // this list, is still the banned shape.
    const COUNTERS = ["attachErrorScopes", "scopeEpoch"];
    const topLevelMutable = [
      ...SOURCE.matchAll(/^(?:let|var)\s+(\w+)\s*(?::[^=]+)?=\s*(.*)$/gm),
    ];
    const bare = SOURCE.split("\n").filter(
      (line) => /^(let|var)\s/.test(line) && !/=/.test(line),
    );
    expect(bare, "a top-level `let` with no initializer holds anything at all").toEqual([]);
    expect(topLevelMutable.map(([, name]) => name).sort()).toEqual([...COUNTERS].sort());
    for (const [, name, init] of topLevelMutable) {
      expect(
        /^-?\d+;?$/.test(init.trim()),
        `${name} is a top-level \`let\` that is not a plain counter: ${init}`,
      ).toBe(true);
    }

    const topLevelConsts = [...SOURCE.matchAll(/^const\s+(\w+)\s*(?::[^=]+)?=\s*(.*)$/gm)];
    expect(topLevelConsts.length).toBeGreaterThan(0);
    for (const [, name, init] of topLevelConsts) {
      expect(
        /^new (Map|Set)[(<]/.test(init) || /^Object\.freeze\(/.test(init),
        `${name} is module-level state that is neither keyed by peer (Map/Set) nor frozen: ${init}`,
      ).toBe(true);
    }
  });
});
