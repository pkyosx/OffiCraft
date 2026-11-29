// api/mock.boot-doc.test.ts — the three boot-context document streams in the
// mock adapter (T-791e).
//
// The mock is the adapter every frontend test runs against, so the rules pinned
// here are the ones a UI test would otherwise be measuring against a server
// that does not exist. Three of them are rulings rather than mechanics and are
// the reason this file exists at all:
//
//   * TEN retained revisions, not the three every other document keeps;
//   * counted in WRITES — a save that changes nothing must not burn a slot;
//   * the three streams are INDEPENDENT, and in particular claude and codex are
//     different documents that share no storage.

import { describe, it, expect, beforeEach } from "vitest";
import {
  mockApi,
  __resetMock,
  __injectMockTask,
  __injectMockOutsourceWorker,
  __injectMockMember,
  __setBootDocReadOnly,
  __injectMockDocumentRevision,
} from "./mock";
import { ApiError } from "./errors";
import type { BootDocKind } from "../types";
import { BOOT_DOC_HISTORY_KEPT, BOOT_DOC_CAP_CHARS_DEFAULTS } from "./docCap";
import {
  SEED_SYSTEM_INTERACTION_MD,
  SEED_BOOT_SEQUENCE_MD,
  SEED_BOOT_SEQUENCE_CODEX_MD,
} from "./seeds";
import { documentRevisions } from "../test/documentHistory";
import { docJoinHeadBody, docSplitHeadBody } from "./docSplit";

/** What the mock STORES when `body` is saved into a document whose seed carries
 * a read-only head (T-3201): the shipped head, then the body. The wire carries
 * only the body — the head is the server's to put back — so every expectation
 * about stored text or a retained revision has to say so out loud. */
function storedFor(seed: string, body: string): string {
  const { head, split } = docSplitHeadBody(seed.trim());
  return split ? docJoinHeadBody(head, body) : body;
}

/** The editable half of a seed — what a caller would send back unchanged. */
function bodyOf(seed: string): string {
  const { body, split } = docSplitHeadBody(seed.trim());
  return split ? body : seed.trim();
}

beforeEach(async () => {
  __resetMock();
  await mockApi.patchServerSettings({ developerMode: true });
});

describe("mockApi · boot-context blocks", () => {
  it("folds each of the three streams onto its OWN seed", async () => {
    const cases = [
      ["system_interaction", "global", SEED_SYSTEM_INTERACTION_MD],
      ["boot_sequence", "claude", SEED_BOOT_SEQUENCE_MD],
      ["boot_sequence", "codex", SEED_BOOT_SEQUENCE_CODEX_MD],
    ] as const;
    for (const [kind, key, seed] of cases) {
      const doc = await mockApi.getBootDoc(kind, key);
      expect(doc).toMatchObject({
        kind,
        key,
        text: seed.trim(),
        isDefault: true,
        hasSeed: true,
        capChars: BOOT_DOC_CAP_CHARS_DEFAULTS[kind],
      });
      expect(doc.sizeChars).toBe([...seed.trim()].length);
    }
  });

  it("refuses every write to a read-only document with 405, and still serves its text", async () => {
    // Drives the refusal with SYNTHETIC read-only documents, so the gate is
    // measured independently of which shipped documents are read-only (those
    // are pinned by mock.boot-doc-registry.test.ts). 405, not 403: no principal
    // may edit them, so an authz answer would send an owner looking for a role
    // to grant.
    __setBootDocReadOnly(["task_closeout/global", "task_unblocked/global"]);
    for (const kind of ["task_closeout", "task_unblocked"] as const) {
      const doc = await mockApi.getBootDoc(kind, "global");
      expect(doc.readOnly).toBe(true);
      expect(doc.text).not.toBe("");

      await expect(
        mockApi.saveBootDoc(kind, "global", "owner 想改的內容")
      ).rejects.toMatchObject({ status: 405 });
      await expect(mockApi.resetBootDoc(kind, "global")).rejects.toMatchObject({
        status: 405,
      });

      // …and the refusal wrote NOTHING: the document is still the shipped one.
      expect(await mockApi.getBootDoc(kind, "global")).toMatchObject({
        text: doc.text,
        isDefault: true,
      });
    }
  });

  it("lets the editable documents through the same faces the read-only ones bounce off", async () => {
    // The paired control: without it, a mock that refused EVERY write would
    // pass the assertions above while making the whole surface read-only.
    for (const kind of [
      "accelerated_stop",
      "task_closeout",
      "task_reassign_predecessor",
      "task_takeover_with_predecessor",
    ] as const) {
      expect((await mockApi.getBootDoc(kind, "global")).readOnly).toBe(false);
      // T-91: both writes answer a receipt, so the document is READ BACK.
      await mockApi.saveBootDoc(kind, "global", `${kind} 改過
`);
      const saved = await mockApi.getBootDoc(kind, "global");
      expect(saved).toMatchObject({ isDefault: false });
      expect(saved.text).toContain("改過");
      await mockApi.resetBootDoc(kind, "global");
      expect(await mockApi.getBootDoc(kind, "global")).toMatchObject({
        isDefault: true,
      });
    }
  });

  it("while developer mode is off every boot-document write face answers 409 and changes nothing, and 使用者自訂 still saves", async () => {
    await mockApi.saveBootDoc("task_closeout", "global", "v1");
    await mockApi.saveBootDoc("task_closeout", "global", "v2");
    const [version] = await mockApi.listDocumentHistory("task_closeout", "global");
    await mockApi.patchServerSettings({ developerMode: false });
    const before = await mockApi.getBootDoc("task_closeout", "global");
    expect(before.developerModeRequired).toBe(true);

    const locked = {
      status: 409,
      serverMessage:
        "the task close-out procedure is locked while developer mode is off — " +
        "turn on developer mode in system settings first; nothing was written",
    };
    await expect(
      mockApi.saveBootDoc("task_closeout", "global", "v3")
    ).rejects.toMatchObject(locked);
    await expect(
      mockApi.resetBootDoc("task_closeout", "global")
    ).rejects.toMatchObject(locked);
    await expect(
      mockApi.restoreDocumentHistory("task_closeout", "global", version.id)
    ).rejects.toMatchObject(locked);
    expect(await mockApi.getBootDoc("task_closeout", "global")).toEqual(before);

    await mockApi.saveGlobalContext("多用 emoji 回覆 owner");
    expect((await mockApi.getGlobalContext()).text).toBe("多用 emoji 回覆 owner");

    await mockApi.patchServerSettings({ developerMode: true });
    expect(
      (await mockApi.getBootDoc("task_closeout", "global")).developerModeRequired
    ).toBe(false);
  });

  it("404s a kind nobody registered, the same way an unknown key is a 404", async () => {
    // Not a 400: the pair addresses A DOCUMENT, and a document this server does
    // not have is not found.
    await expect(
      mockApi.getBootDoc("task_started" as BootDocKind, "global")
    ).rejects.toMatchObject({ status: 404 });
  });

  it("404s a key that names no document instead of inventing a fourth stream", async () => {
    // A save on an unrecognised runtime key would otherwise create a document
    // the server has no route for — a page that looks like it is working and is
    // writing into nothing.
    await expect(
      mockApi.getBootDoc("boot_sequence", "gemini")
    ).rejects.toBeInstanceOf(ApiError);
    await expect(
      mockApi.saveBootDoc("boot_sequence", "gemini", "x")
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      mockApi.getBootDoc("system_interaction", "claude")
    ).rejects.toMatchObject({ status: 404 });
  });

  it("keeps claude and codex completely apart", async () => {
    await mockApi.saveBootDoc("boot_sequence", "claude", "只有 claude");
    expect(await mockApi.getBootDoc("boot_sequence", "codex")).toMatchObject({
      text: SEED_BOOT_SEQUENCE_CODEX_MD.trim(),
      isDefault: true,
    });
    // …and their histories do not bleed either.
    await mockApi.saveBootDoc("boot_sequence", "claude", "claude 第二版");
    expect(
      await documentRevisions(mockApi, "boot_sequence", "codex")
    ).toEqual([]);
    expect(
      (await documentRevisions(mockApi, "boot_sequence", "claude")).length
    ).toBe(1);
  });

  it("retains TEN revisions, counted in saves", async () => {
    // The first write to a never-customised document replaces nothing and
    // retains nothing (server parity), so N writes leave N-1 revisions.
    for (let i = 0; i < BOOT_DOC_HISTORY_KEPT + 5; i++) {
      await mockApi.saveBootDoc("boot_sequence", "claude", `版本 ${i}\n`);
    }
    const kept = await documentRevisions(mockApi, "boot_sequence", "claude");
    expect(kept.length).toBe(BOOT_DOC_HISTORY_KEPT);
    // Newest first, and the oldest ones really were pushed out — which is the
    // half of the ruling the cockpit has to warn about.
    expect(kept[0].content.text).toContain(`版本 ${BOOT_DOC_HISTORY_KEPT + 3}`);
    expect(
      kept.some((v) => (v.content.text ?? "").includes("版本 0"))
    ).toBe(false);
  });

  it("keeps only three for every OTHER document, so the ten is this kind's own", async () => {
    // The control. Without it, a mock that quietly raised the cap for
    // everything would satisfy the assertion above.
    for (let i = 0; i < 8; i++) {
      await mockApi.saveGlobalContext(`版本 ${i}`);
    }
    expect(
      (await documentRevisions(mockApi, "global_context", "global")).length
    ).toBe(3);
  });

  it("restores the factory version without writing the seed text back as an edit", async () => {
    await mockApi.saveBootDoc("boot_sequence", "claude", "壞掉的內容");
    // T-91: the reset answers a receipt, so the restored document is READ BACK.
    await mockApi.resetBootDoc("boot_sequence", "claude");
    const back = await mockApi.getBootDoc("boot_sequence", "claude");
    // 🔴 `isDefault` true is the load-bearing half. A "reset" implemented as a
    // replace carrying the seed text renders identically and leaves the
    // document owner-edited forever — and on a server whose seed file later
    // changes, pins it to the OLD text.
    expect(back).toMatchObject({
      text: SEED_BOOT_SEQUENCE_MD.trim(),
      isDefault: true,
    });
    // The discarded content survives as a revision — a destructive write with
    // no way back would be the one write the history does not cover.
    const kept = await documentRevisions(mockApi, "boot_sequence", "claude");
    expect(kept[0].content.text).toBe(
      storedFor(SEED_BOOT_SEQUENCE_MD, "壞掉的內容")
    );
  });

  it("refuses an over-cap save that is not getting shorter, and allows one that is", async () => {
    const cap = BOOT_DOC_CAP_CHARS_DEFAULTS.boot_sequence;
    await expect(
      mockApi.saveBootDoc("boot_sequence", "claude", "超".repeat(cap + 1))
    ).rejects.toMatchObject({ status: 400 });
    expect(await mockApi.getBootDoc("boot_sequence", "claude")).toMatchObject({
      isDefault: true,
    });

    // Equal length over the cap is refused too — the boundary case, and the one
    // an "over the limit means longer than before" reading gets wrong.
    await expect(
      mockApi.saveBootDoc("boot_sequence", "claude", "y".repeat(cap + 1))
    ).rejects.toMatchObject({ status: 400 });
    // (The converging-downward escape hatch — an already over-cap document may
    // still be edited, as long as it is getting shorter — is the predicate's
    // own rule and is pinned against bin/tests/fixtures/doc-cap-cases.tsv via
    // api/docCap.test.ts. There is no
    // cockpit path that can put a document over the line, so there is nothing
    // to reproduce here.)
  });

  it("refuses a save that empties a document, and retains no version for it", async () => {
    // The real server has refused this since T-2d99; the mock did not, so demo
    // mode would blank a boot document the server would have kept. An empty
    // boot sequence is not a small document, it is an agent with no
    // instructions.
    const before = await mockApi.getBootDoc("boot_sequence", "claude");
    for (const wipe of ["", "   ", "\n\t "]) {
      await expect(
        mockApi.saveBootDoc("boot_sequence", "claude", wipe)
      ).rejects.toMatchObject({ status: 400 });
    }
    expect(await mockApi.getBootDoc("boot_sequence", "claude")).toMatchObject({
      text: before.text,
      isDefault: true,
    });
    expect(await documentRevisions(mockApi, "boot_sequence", "claude")).toHaveLength(0);
  });

  it("retains no version when a save changes nothing", async () => {
    // Ten slots stop meaning much if a no-op save spends one. Owner ruling, and
    // it matters precisely on the surface where someone pastes, looks, and
    // pastes again.
    await mockApi.saveBootDoc("boot_sequence", "claude", "第一版");
    await mockApi.saveBootDoc("boot_sequence", "claude", "第二版");
    const before = await documentRevisions(mockApi, "boot_sequence", "claude");
    await mockApi.saveBootDoc("boot_sequence", "claude", "第二版");
    expect(await documentRevisions(mockApi, "boot_sequence", "claude")).toEqual(
      before
    );

    // …including the case that would otherwise be a silent lie: re-saving the
    // factory text unchanged must not flip the document to owner-edited.
    await mockApi.resetBootDoc("boot_sequence", "codex");
    await mockApi.saveBootDoc(
      "boot_sequence",
      "codex",
      bodyOf(SEED_BOOT_SEQUENCE_CODEX_MD)
    );
    expect(await mockApi.getBootDoc("boot_sequence", "codex")).toMatchObject({
      isDefault: true,
    });
  });

  it("serves the shipped default through the document-seed route", async () => {
    // What makes 預設內容 readable and diffable before anyone goes back to it.
    expect(
      await mockApi.getDocumentSeed("boot_sequence", "codex")
    ).toMatchObject({
      kind: "boot_sequence",
      key: "codex",
      content: { text: SEED_BOOT_SEQUENCE_CODEX_MD.trim(), tombstoned: "true" },
    });
    await expect(
      mockApi.getDocumentSeed("boot_sequence", "gemini")
    ).rejects.toMatchObject({ status: 404 });
  });

  it("restoring a retained revision writes its text back and the block shows as modified", async () => {
    await mockApi.saveBootDoc("boot_sequence", "claude", "第一版");
    await mockApi.saveBootDoc("boot_sequence", "claude", "第二版");
    const [older] = await documentRevisions(mockApi, "boot_sequence", "claude");
    await mockApi.restoreDocumentHistory("boot_sequence", "claude", older.id);
    expect(await mockApi.getBootDoc("boot_sequence", "claude")).toMatchObject({
      text: storedFor(SEED_BOOT_SEQUENCE_MD, "第一版"),
      body: "第一版",
      isDefault: false,
    });
  });

  it("restoring the revision a reset retained writes that text back as an edit", async () => {
    await mockApi.saveBootDoc("boot_sequence", "claude", "重置前的版本");
    await mockApi.resetBootDoc("boot_sequence", "claude");
    const [kept] = await documentRevisions(mockApi, "boot_sequence", "claude");
    await mockApi.restoreDocumentHistory("boot_sequence", "claude", kept.id);
    expect(await mockApi.getBootDoc("boot_sequence", "claude")).toMatchObject({
      text: storedFor(SEED_BOOT_SEQUENCE_MD, "重置前的版本"),
      body: "重置前的版本",
      isDefault: false,
    });
  });
});

// ── 開機脈絡預覽 ────────────────────────────────────────────────────────
//
// The preview is the ONLY consumer of these documents that a person reads with
// their own eyes, so 系統互動 and 啟動步驟 must FOLD (overlay wins) here exactly
// as they do on a real start.
describe("mockApi · 開機脈絡預覽", () => {
  it("shows the owner's edit rather than the factory text", async () => {
    const before = await mockApi.getMemberBootContext("mira");
    expect(before).toContain(SEED_SYSTEM_INTERACTION_MD.trim());
    expect(before).toContain(SEED_BOOT_SEQUENCE_MD.trim());

    await mockApi.saveBootDoc(
      "system_interaction",
      "global",
      "系統互動：owner 改過的版本\n"
    );
    await mockApi.saveBootDoc(
      "boot_sequence",
      "claude",
      "啟動步驟：owner 改過的版本\n"
    );

    const after = await mockApi.getMemberBootContext("mira");
    expect(after).toContain("系統互動：owner 改過的版本");
    expect(after).toContain("啟動步驟：owner 改過的版本");
    // Whole-document comparison, not a keyword probe: an overlay REPLACES the
    // document, so not one byte of the seed may survive.
    expect(after).not.toContain(SEED_SYSTEM_INTERACTION_MD.trim());
    expect(after).not.toContain(SEED_BOOT_SEQUENCE_MD.trim());
  });

  it("folds the OUTSOURCE preview too, with the worker's own runtime", async () => {
    // The worker preview assembles the same folded documents as the staff
    // preview, so it must fold too, and it resolves the worker's own runtime.
    __injectMockTask({
      id: "t-30e4",
      taskNo: "T-30e4",
      title: "外包任務",
      typeKey: "",
      description: "",
      status: "in_progress",
      priority: "mid",
      executorKind: "outsource",
      executorId: "ow-30e4",
      creatorId: "",
      dedupeKey: "",
      deps: [],
      waitingReason: "",
      duplicateOf: "",
      createdTs: 0,
      updatedTs: 0,
      closedTs: null,
      progressDone: 0,
      progressTotal: 0,
      steps: [],
    });
    __injectMockOutsourceWorker({
      id: "ow-30e4",
      codename: "O-1",
      model: "Opus",
      effort: "high",
      runtime: "codex",
      taskId: "t-30e4",
    });

    await mockApi.saveBootDoc(
      "system_interaction",
      "global",
      "系統互動：owner 改過的版本\n"
    );
    await mockApi.saveBootDoc("boot_sequence", "codex", "codex 版\n");
    await mockApi.saveBootDoc("boot_sequence", "claude", "claude 版\n");

    const ctx = await mockApi.getWorkerBootContext("ow-30e4");
    expect(ctx).toContain("系統互動：owner 改過的版本");
    expect(ctx).not.toContain(SEED_SYSTEM_INTERACTION_MD.trim());
    // Runtime-resolved, and folded — both halves, or the assertion passes on a
    // mock that folds the WRONG document.
    expect(ctx).toContain("codex 版");
    expect(ctx).not.toContain("claude 版");
    expect(ctx).not.toContain(SEED_BOOT_SEQUENCE_CODEX_MD.trim());
  });

  it("puts the owner's global context under the server's # User additions heading, staff and outsource alike", async () => {
    __injectMockTask({
      id: "t-oa",
      taskNo: "T-oa",
      title: "外包任務",
      typeKey: "",
      description: "",
      status: "in_progress",
      priority: "mid",
      executorKind: "outsource",
      executorId: "ow-oa",
      creatorId: "",
      dedupeKey: "",
      deps: [],
      waitingReason: "",
      duplicateOf: "",
      createdTs: 0,
      updatedTs: 0,
      closedTs: null,
      progressDone: 0,
      progressTotal: 0,
      steps: [],
    });
    __injectMockOutsourceWorker({
      id: "ow-oa",
      codename: "O-2",
      model: "Opus",
      effort: "high",
      runtime: "claude",
      taskId: "t-oa",
    });
    await mockApi.saveGlobalContext("owner 寫的全域脈絡\n");

    for (const ctx of [
      await mockApi.getMemberBootContext("mira"),
      await mockApi.getWorkerBootContext("ow-oa"),
    ]) {
      expect(ctx).toContain("\n\n# User additions\n\nowner 寫的全域脈絡\n\n");
    }
  });
});

describe("mockApi · User Language block", () => {
  const GLOSSARY =
    "If the user writes one of the Chinese screen names in this table, it means the English term in the same row.\n\n" +
    "| English (this document) | Chinese on screen |\n" +
    "| --- | --- |\n" +
    "| Office | 辦公室 |\n" +
    "| Reply card／Ask | 請示卡／請示 |\n" +
    "| Task | 任務 |\n" +
    "| Task type | 任務類型 |\n" +
    "| Step | 步驟 |\n" +
    "| Task manuals | 任務手冊 |\n" +
    "| Collection | 收藏 |\n" +
    "| Secret | 密鑰 |\n" +
    "| Lore | 傳承 |\n" +
    "| Member lore | 成員傳承 |\n" +
    "| Task lore | 任務傳承 |\n" +
    "| Instruction conflict | 指示衝突 |\n" +
    "| Instruction supplement | 指示補充 |\n" +
    "| Owner decision | Owner 決策 |\n" +
    "| Owner preference | Owner 偏好 |\n" +
    "| Monitor | 監控 |\n" +
    "| Settings | 設定 |\n" +
    "| Global context | 全域情境 |\n" +
    "| System interaction | 系統互動 |\n" +
    "| User additions | 使用者自訂 |\n" +
    "| Boot steps | 啟動步驟 |\n" +
    "| Roles | 角色 |\n" +
    "| Duty | 職責 |\n" +
    "| Insight | 判準 |\n" +
    "| General settings | 一般設定 |\n" +
    "| Advanced settings | 進階設定 |\n" +
    "| System update & backup | 系統更新與備份 |\n" +
    "| Security settings | 安全性設定 |\n" +
    "| Theme | 主題 |\n" +
    "| Preferences | 偏好設定 |\n" +
    "| Member | 成員 |\n" +
    "| Staff | 正職 |\n" +
    "| Outsource | 外包 |\n" +
    "| Assistant | 特助 |\n" +
    "| Wake | 喚醒 |\n" +
    "| Refocus | 重新聚焦 |\n" +
    "| Stop | 停止 |\n" +
    "| Accelerated stop | 加速停止 |\n" +
    "| Machines | 機器 |\n" +
    "| Webhook endpoints | 回呼端點 |\n" +
    "| Signing keys | 簽章金鑰 |\n" +
    "| User guide | 使用說明 |";
  const ZH_DEFAULT = "除非是技術專有名詞可以用英文，其餘預設（包含報告）用繁體中文 (台灣)。";
  const EN_DEFAULT = "Use English for everything you write to the user, including reports.";
  const ZH = `# User Language\n\n${ZH_DEFAULT}\n\n${GLOSSARY}`;
  const EN = `# User Language\n\n${EN_DEFAULT}\n\n${GLOSSARY}`;

  function injectWorker(): void {
    __injectMockTask({
      id: "t-ul",
      taskNo: "T-ul",
      title: "外包任務",
      typeKey: "",
      description: "",
      status: "in_progress",
      priority: "mid",
      executorKind: "outsource",
      executorId: "ow-ul",
      creatorId: "",
      dedupeKey: "",
      deps: [],
      waitingReason: "",
      duplicateOf: "",
      createdTs: 0,
      updatedTs: 0,
      closedTs: null,
      progressDone: 0,
      progressTotal: 0,
      steps: [],
    });
    __injectMockOutsourceWorker({
      id: "ow-ul",
      codename: "O-3",
      model: "Opus",
      effort: "high",
      runtime: "claude",
      taskId: "t-ul",
    });
  }

  async function heads(lengths: [number, number]): Promise<[string, string]> {
    const staff = await mockApi.getMemberBootContext("mira");
    const worker = await mockApi.getWorkerBootContext("ow-ul");
    return [staff.slice(0, lengths[0]), worker.slice(0, lengths[1])];
  }

  it("an unset display language gets the English block, right after the system interaction and before User additions, staff and outsource alike", async () => {
    injectWorker();
    await mockApi.saveBootDoc("system_interaction", "global", "系統互動本文\n");
    await mockApi.saveGlobalContext("owner 寫的全域脈絡\n");
    const staff = `系統互動本文\n\n${EN}\n\n# User additions\n\nowner 寫的全域脈絡\n\n# Role: Assistant\n\n`;
    const worker = `系統互動本文\n\n${EN}\n\n# User additions\n\nowner 寫的全域脈絡\n\n# Claude Code Runtime\n\n`;
    expect(await heads([staff.length, worker.length])).toEqual([staff, worker]);
  });

  it("display language zh gets the Traditional Chinese block", async () => {
    injectWorker();
    await mockApi.saveBootDoc("system_interaction", "global", "系統互動本文\n");
    await mockApi.patchServerSettings({ displayLanguage: "zh" });
    const staff = `系統互動本文\n\n${ZH}\n\n# Role: Assistant\n\n`;
    const worker = `系統互動本文\n\n${ZH}\n\n# Claude Code Runtime\n\n`;
    expect(await heads([staff.length, worker.length])).toEqual([staff, worker]);
  });

  it("display language en gets the English block, and with no owner text the next block follows it directly", async () => {
    injectWorker();
    await mockApi.saveBootDoc("system_interaction", "global", "系統互動本文\n");
    await mockApi.patchServerSettings({ displayLanguage: "en" });
    const staff = `系統互動本文\n\n${EN}\n\n# Role: Assistant\n\n`;
    const worker = `系統互動本文\n\n${EN}\n\n# Claude Code Runtime\n\n`;
    expect(await heads([staff.length, worker.length])).toEqual([staff, worker]);
  });

  it("an edited User Language document reaches the next preview under both languages", async () => {
    injectWorker();
    await mockApi.saveBootDoc("system_interaction", "global", "系統互動本文\n");
    await mockApi.patchServerSettings({ developerMode: false });
    await mockApi.saveBootDoc("user_language", "global", "請用克林貢語回報。\n");
    const block = `# User Language\n\n請用克林貢語回報。\n\n${GLOSSARY}`;
    for (const displayLanguage of ["en", "zh"]) {
      await mockApi.patchServerSettings({ displayLanguage });
      const staff = `系統互動本文\n\n${block}\n\n# Role: Assistant\n\n`;
      const worker = `系統互動本文\n\n${block}\n\n# Claude Code Runtime\n\n`;
      expect(await heads([staff.length, worker.length])).toEqual([staff, worker]);
    }
  });

  it("saving the Chinese default while the language is en gives the English block", async () => {
    injectWorker();
    await mockApi.saveBootDoc("system_interaction", "global", "系統互動本文\n");
    await mockApi.saveBootDoc("user_language", "global", "EDITED\n");
    await mockApi.patchServerSettings({ displayLanguage: "en" });
    await mockApi.saveBootDoc("user_language", "global", `${ZH_DEFAULT}\n\n`);
    const staff = `系統互動本文\n\n${EN}\n\n# Role: Assistant\n\n`;
    const worker = `系統互動本文\n\n${EN}\n\n# Claude Code Runtime\n\n`;
    expect(await heads([staff.length, worker.length])).toEqual([staff, worker]);
    expect((await mockApi.getBootDoc("user_language", "global")).isDefault).toBe(true);
  });

  it("under en, restoring a revision that holds the Chinese default gives the English default", async () => {
    await mockApi.patchServerSettings({ displayLanguage: "en" });
    await mockApi.saveBootDoc("user_language", "global", "EDITED\n");
    const id = __injectMockDocumentRevision("user_language", "global", {
      text: `${ZH_DEFAULT}\n`,
      tombstoned: "false",
    });
    await mockApi.restoreDocumentHistory("user_language", "global", id);
    expect(await mockApi.getBootDoc("user_language", "global")).toMatchObject({
      text: "Use English for everything you write to the user, including reports.",
      isDefault: true,
    });
  });

  it("an edited glossary reaches the next preview after the User Language text, and while developer mode is off a glossary write answers 409", async () => {
    injectWorker();
    await mockApi.saveBootDoc("system_interaction", "global", "系統互動本文\n");
    await mockApi.patchServerSettings({ displayLanguage: "en" });
    await mockApi.saveBootDoc("term_glossary", "global", "| a | b |\n");
    const block = `# User Language\n\n${EN_DEFAULT}\n\n| a | b |`;
    const staff = `系統互動本文\n\n${block}\n\n# Role: Assistant\n\n`;
    const worker = `系統互動本文\n\n${block}\n\n# Claude Code Runtime\n\n`;
    expect(await heads([staff.length, worker.length])).toEqual([staff, worker]);

    await mockApi.patchServerSettings({ developerMode: false });
    await expect(
      mockApi.saveBootDoc("term_glossary", "global", "| c | d |\n")
    ).rejects.toMatchObject({ status: 409 });
  });
});

describe("mockApi · getMemberBootContext", () => {
  it("a staff member's preview carries its pinned entry, then the newer everyone entry, then its own active one, then the Claude boot steps", async () => {
    await mockApi.saveBootDoc("boot_sequence", "codex", "codex 版\n");
    await mockApi.saveBootDoc("boot_sequence", "claude", "claude 版\n");

    const ctx = await mockApi.getMemberBootContext("mira");

    const lore = ctx.indexOf("\n\n# Lore\n\n");
    const everyone = ctx.indexOf("## L-7 回報前先讀一次自己寫的東西");
    const pinned = ctx.indexOf("## L-1 成功回應不代表資料完整 (pinned)");
    const active = ctx.indexOf("## L-2 零命中的預設解讀是查法寫錯了");
    expect(lore).toBeGreaterThan(ctx.indexOf("# Role: "));
    expect(pinned).toBeGreaterThan(lore);
    expect(everyone).toBeGreaterThan(pinned);
    expect(active).toBeGreaterThan(everyone);
    expect(ctx).not.toContain("退出碼要落檔再讀");
    expect(ctx).not.toContain("交接路徑要寫絕對路徑");
    expect(ctx.endsWith("\n\nclaude 版\n")).toBe(true);
    expect(ctx).not.toContain("codex 版");
  });

  it("a Codex staff member of the same role gets the Codex boot steps and only the everyone entry", async () => {
    __injectMockMember({
      id: "codex-staff",
      kind: "staff",
      role_key: "assistant",
      runtime: "codex",
      roster_status: "active",
    });
    await mockApi.saveBootDoc("boot_sequence", "codex", "codex 版\n");
    await mockApi.saveBootDoc("boot_sequence", "claude", "claude 版\n");

    const ctx = await mockApi.getMemberBootContext("codex-staff");

    expect(ctx).toContain("# Lore\n\n## L-7 回報前先讀一次自己寫的東西");
    expect(ctx).not.toContain("成功回應不代表資料完整");
    expect(ctx.endsWith("\n\ncodex 版\n")).toBe(true);
    expect(ctx).not.toContain("claude 版");
  });

  it("a staff member whose role has an insight seed gets the insight section before the lore section and the lore section before the boot steps", async () => {
    await mockApi.saveBootDoc("boot_sequence", "claude", "claude 版\n");

    const ctx = await mockApi.getMemberBootContext("mira");

    const role = ctx.indexOf("# Role: ");
    const insight = ctx.indexOf("\n\n# Insight (assistant)\n\n");
    const lore = ctx.indexOf("\n\n# Lore\n\n");
    const bootSteps = ctx.indexOf("\n\nclaude 版\n");
    expect(role).toBeGreaterThan(-1);
    expect(insight).toBeGreaterThan(role);
    expect(lore).toBeGreaterThan(insight);
    expect(bootSteps).toBeGreaterThan(lore);
    expect(bootSteps).toBe(ctx.length - "\n\nclaude 版\n".length);
  });

  it("a staff member whose second lore entry does not fit the role lore budget gets only the first entry, even when a later entry would fit", async () => {
    await mockApi.patchServerSettings({ loreCapCharsRole: 247 });
    await mockApi.saveBootDoc("boot_sequence", "claude", "claude 版\n");

    const ctx = await mockApi.getMemberBootContext("mira");

    expect(ctx).toContain("\n\n# Lore\n\n## L-1 成功回應不代表資料完整 (pinned)\n\n");
    expect(ctx).not.toContain("回報前先讀一次自己寫的東西");
    expect(ctx).not.toContain("零命中的預設解讀是查法寫錯了");
  });

  it("a staff member whose role definition does not exist rejects with a 404 naming the role", async () => {
    __injectMockMember({
      id: "ghost-staff",
      kind: "staff",
      role_key: "ghost-role",
      roster_status: "active",
    });

    const err = await mockApi.getMemberBootContext("ghost-staff").catch((e) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      name: "ApiError",
      message: "http 404 for GET /api/members/ghost-staff/boot-context",
      status: 404,
      code: "not_found",
      serverMessage: "role 'ghost-role' not found",
      retryAfter: null,
    });
  });

  it("an unknown, dismissed, outsource or machine id rejects with the server's 404 envelope", async () => {
    __injectMockMember({ id: "ow-preview", kind: "outsource" });
    await mockApi.dismissMember("mira");

    for (const id of ["nobody", "mira", "ow-preview", "warden-mbp5"]) {
      await expect(mockApi.getMemberBootContext(id)).rejects.toMatchObject({
        status: 404,
        code: "not_found",
        serverMessage: `member '${id}' not found`,
      });
    }
  });
});
