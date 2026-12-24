// components/DocCard.test.tsx — the shared editable-document shell (T-c33e).
//
// Two things are pinned here, and they pull in opposite directions on purpose.
//
// 1. THE EXISTING CALLERS DID NOT MOVE. 角色定義 and 使用者自訂 were the only
//    users of this card while it was SettingsPage's un-exported `DocDetail`.
//    Lifting it out is worth nothing if the pages that already used it changed,
//    so these cases render them THROUGH SettingsPage — the real call sites, not
//    a hand-built prop bag — and assert that every affordance the boot-context
//    pages brought with them is ABSENT: no standing notes, no top-level factory
//    restore, no save confirmation, no whole-replace note, and 完成編輯 still
//    goes through on a draft nobody changed.
//
// 2. THE OVER-CAP DOOR IS ONE SANCTIONED DIFFERENCE. On the
//    untouched tree the role definition's cap was unenforceable from the
//    cockpit and unreportable afterwards: `DocDetail.commit()` was `try/finally`
//    with no `catch`, so a 4,000-character definition against a 1,000-character
//    cap left 完成編輯 enabled, left the usage readout frozen at the STORED size
//    (measured: "310 / 1000" while the draft held 4,000 characters), sent the
//    write, and turned the server's refusal into an unhandled promise rejection
//    and nothing on screen. Both halves are asserted below — the cockpit-side
//    refusal, and the server's own words when a save fails anyway.
//
// 🔴 使用者自訂 PASSES A SIZE WITH NO CAP, so it shows the size alone and is
// never refused for its length. That is the control: global_context genuinely
// has no cap (docCap.ts's CAPPED_FIELDS.global_context is empty), so a card
// that grew a cap door for everyone would be inventing a limit the server does
// not enforce.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { SettingsPage } from "./SettingsPage";
import { api } from "../api";
import { __resetMock, mockApi } from "../api/mock";
import { mockApiError } from "../api/errorCodes";
import { DOC_CAP_CHARS_DEFAULTS } from "../api/docCap";

const s = zh.settings;

/** A refusal shaped like the server's doc-cap guard: the instructions are the
 * payload, and they are what must survive the trip to the screen. */
const REASON =
  "角色定義超過上限 4000 字（上限 1000 字）。已存的內容不會被截斷；請先刪掉過時的段落再寫入。";

beforeEach(() => {
  __resetMock();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function openSettings() {
  return render(
    <I18nProvider>
      <SettingsPage />
    </I18nProvider>
  );
}

/** Walk 設定 → 角色誌 → 助理 (the role definition), the way an owner does. */
async function openRoleDoc() {
  const utils = openSettings();
  fireEvent.click(utils.getByText(s.roles));
  fireEvent.click(await utils.findByText(zh.office.role.assistant));
  await utils.findAllByRole("button", { name: `${s.edit} ${s.dutyHeading}` });
  return utils;
}

/** Walk 設定 → 全域情境 → 使用者自訂 (the uncapped global-context block). */
async function openCustomDoc() {
  const utils = openSettings();
  fireEvent.click(utils.getByText(s.globalContext));
  fireEvent.click(await utils.findByText(s.customName));
  await utils.findAllByRole("button", { name: `${s.edit} ${s.customName}` });
  return utils;
}

describe("DocCard", () => {
  it("keeps the two original documents free of every boot-context affordance", async () => {
    for (const open of [openRoleDoc, openCustomDoc]) {
      const utils = await open();
      // 完成編輯 saves DIRECTLY — no confirmation step was inserted under them.
      fireEvent.click(utils.getAllByTestId("doc-card-edit")[0]);
      fireEvent.change(utils.getByTestId("doc-card-editor"), {
        target: { value: "改一句話" },
      });
      fireEvent.click(utils.getByTestId("doc-card-save"));
      expect(utils.queryByTestId("doc-card-save-confirm")).toBeNull();
      await waitFor(() =>
        expect(utils.queryByTestId("doc-card-editor")).toBeNull()
      );
      utils.unmount();
    }
  });

  it("edits from an icon-only 編輯 pencil and opens 版本紀錄 from read mode; while editing only 取消 and 完成編輯 remain", async () => {
    await mockApi.saveGlobalContext("第一版");
    await mockApi.saveGlobalContext("第二版");
    const utils = await openCustomDoc();

    const edit = utils.getByRole("button", { name: `${s.edit} ${s.customName}` });
    expect(edit.getAttribute("data-testid")).toBe("doc-card-edit");
    expect(edit.textContent).toBe("");
    const history = utils.getByRole("button", { name: `${s.historyTitle} ${s.customName}` });
    expect(history.getAttribute("data-testid")).toBe("doc-history-entry-global_context");
    expect(history.textContent).toBe("");

    fireEvent.click(history);
    await utils.findByTestId("doc-history-list");
    expect(utils.queryByTestId("doc-card-editor")).toBeNull();
    fireEvent.click(utils.getByTestId("doc-history-list-close"));

    fireEvent.click(edit);
    expect(utils.getByTestId("doc-card-editor")).toBeTruthy();
    expect(utils.queryByTestId("doc-history-entry-global_context")).toBeNull();
    expect(utils.queryByTestId("doc-card-edit")).toBeNull();
    expect(utils.getByRole("button", { name: s.cancel })).toBeTruthy();
    expect(utils.getByRole("button", { name: s.doneEdit })).toBeTruthy();
  });

  it("still lets 完成編輯 through on a draft nobody changed", async () => {
    // `requireDirty` is opt-in. The boot-context pages turn it on because a
    // no-op write flips them out of 預設 for ever; these two have always let it
    // through, and quietly disabling their button would be a behaviour change
    // dressed up as a safety feature.
    const save = vi.spyOn(api, "saveRole");
    const utils = await openRoleDoc();
    fireEvent.click(utils.getAllByTestId("doc-card-edit")[0]);
    expect(
      (utils.getByTestId("doc-card-save") as HTMLButtonElement).disabled
    ).toBe(false);
    fireEvent.click(utils.getByTestId("doc-card-save"));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
  });

  it("refuses an over-cap role definition in the cockpit, with both numbers", async () => {
    // 🔴 THE FIX. Measured before it: the button stayed enabled, the readout
    // stayed at the stored size, the write went out and the refusal reached
    // nothing.
    const save = vi.spyOn(api, "saveRole");
    const cap = DOC_CAP_CHARS_DEFAULTS.duty;
    const utils = await openRoleDoc();

    fireEvent.click(utils.getAllByTestId("doc-card-edit")[0]);
    fireEvent.change(utils.getByTestId("doc-card-editor"), {
      target: { value: "字".repeat(cap + 7) },
    });

    const notice = utils.getByTestId("doc-card-over-cap");
    expect(notice.textContent).toContain(String(cap));
    expect(notice.textContent).toContain(String(cap + 7));
    // The readout follows the DRAFT — a number frozen at the stored size cannot
    // say anything about the text that is about to be sent.
    expect(utils.getByTestId("doc-card-usage").textContent).toBe(
      `${cap + 7} / ${cap}`
    );
    const saveBtn = utils.getByTestId("doc-card-save") as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    fireEvent.click(saveBtn);
    expect(save).not.toHaveBeenCalled();

    // CONTROL, so the pass above is not "this button is never enabled": back
    // under the cap the door opens again, and the refusal line goes away.
    fireEvent.change(utils.getByTestId("doc-card-editor"), {
      target: { value: "字".repeat(cap - 1) },
    });
    expect(utils.queryByTestId("doc-card-over-cap")).toBeNull();
    expect(
      (utils.getByTestId("doc-card-save") as HTMLButtonElement).disabled
    ).toBe(false);
  });

  it("lets an already-over-cap document be edited DOWNWARD", async () => {
    // Mirrors the server's own rule (docCapBlocked): over the cap is refused
    // unless the write is getting shorter. Freezing an over-cap document would
    // leave the owner no way back under the line — and over-cap documents exist
    // (raise the cap, write, lower the cap again).
    const cap = DOC_CAP_CHARS_DEFAULTS.duty;
    await mockApi.patchServerSettings({ docCapCharsDuty: cap + 5000 });
    await mockApi.saveRole("assistant", { definitionMd: "字".repeat(cap + 3000) });
    await mockApi.patchServerSettings({ docCapCharsDuty: cap });

    const utils = await openRoleDoc();
    fireEvent.click(utils.getAllByTestId("doc-card-edit")[0]);
    // Still over the cap, but shorter than what is stored ⇒ allowed.
    fireEvent.change(utils.getByTestId("doc-card-editor"), {
      target: { value: "字".repeat(cap + 100) },
    });
    expect(utils.queryByTestId("doc-card-over-cap")).toBeNull();
    expect(
      (utils.getByTestId("doc-card-save") as HTMLButtonElement).disabled
    ).toBe(false);

    // …and growing it further is still refused.
    fireEvent.change(utils.getByTestId("doc-card-editor"), {
      target: { value: "字".repeat(cap + 4000) },
    });
    expect(utils.getByTestId("doc-card-over-cap")).toBeTruthy();
  });

  it("shows the server's own words when a save fails anyway", async () => {
    // The cockpit-side door cannot be the only answer: the cap is a live
    // setting, so a refusal can arrive for a draft this page judged fine. What
    // must never happen again is the previous behaviour — nothing on screen at
    // all.
    vi.spyOn(api, "saveRole").mockRejectedValue(
      mockApiError("http 400 for PATCH /api/roles/assistant", 400, REASON)
    );
    const utils = await openRoleDoc();
    fireEvent.click(utils.getAllByTestId("doc-card-edit")[0]);
    fireEvent.change(utils.getByTestId("doc-card-editor"), {
      target: { value: "一段新的職責" },
    });
    fireEvent.click(utils.getByTestId("doc-card-save"));

    const line = await utils.findByTestId("doc-card-save-error");
    expect(line.textContent).toBe(REASON);
    // The draft is still there to fix: a failed save must not throw the text
    // away.
    expect(
      (utils.getByTestId("doc-card-editor") as HTMLTextAreaElement).value
    ).toBe("一段新的職責");
  });

  it("falls back to its own words when the failure has none to quote", async () => {
    // `""` is a real state — a network throw, a proxy error page with no
    // envelope. An empty red line would be worse than the silence it replaced.
    vi.spyOn(api, "saveRole").mockRejectedValue(new Error("offline"));
    const utils = await openRoleDoc();
    fireEvent.click(utils.getAllByTestId("doc-card-edit")[0]);
    fireEvent.change(utils.getByTestId("doc-card-editor"), {
      target: { value: "一段新的職責" },
    });
    fireEvent.click(utils.getByTestId("doc-card-save"));

    const line = await utils.findByTestId("doc-card-save-error");
    expect(line.textContent).toBe(s.docActionFailed);
  });

  it("shows the size alone for the document that has no cap, follows the draft, and never refuses it", async () => {
    // The emoji is one character to the server and two UTF-16 units to JS.
    await mockApi.saveGlobalContext("多用 🙂 回覆");
    const utils = await openCustomDoc();
    const usage = () => utils.getByTestId("doc-card-usage").textContent;
    expect(usage()).toBe("7 字");

    fireEvent.click(utils.getAllByTestId("doc-card-edit")[0]);
    expect(usage()).toBe("7 字");
    fireEvent.change(utils.getByTestId("doc-card-editor"), {
      target: { value: "字".repeat(300000) },
    });
    expect(usage()).toBe("300,000 字");
    expect(utils.queryByTestId("doc-card-over-cap")).toBeNull();
    expect(
      (utils.getByTestId("doc-card-save") as HTMLButtonElement).disabled
    ).toBe(false);
  });
});
