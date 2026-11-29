// 設定 › 參數調整 (moved here from the profile dropdown, owner 2026-07-12):
// the /api/settings knobs — 登入有效期 dropdown + 自動換手門檻 number — live in
// their own settings-page view behind a landing entry below 角色誌. Same api
// seam as before (mock adapter here; validation parity with the server); the
// PATCH echo is adopted, an invalid % snaps back to the server-confirmed value.

import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { SettingsPage } from "./SettingsPage";
import { __resetMock } from "../api/mock";
import { api } from "../api";
import { infoHintText } from "../test/infoHint";

const s = zh.settings;

const GENERAL_ROWS = [
  "請示卡建議回覆",
  "任務訊息建議回覆",
  "傳承訊息建議回覆",
  "聊天室建議回覆",
  "快到期提醒",
];
const SECURITY_ROWS = ["登入有效期", "成員登入有效期", "機器憑證壽命"];
const ADVANCED_ROWS = [
  "Claude 第一次通知",
  "Claude 最後通牒",
  "Codex 第一次通知",
  "Codex 最後通牒回合",
  "加速停止秒數",
  "轉派交接逾時秒數",
  "登入檢查間隔",
  "未登入時重查間隔",
  "磁碟用量量測間隔",
  "監控刷新間隔",
  "職責字數上限",
  "Insight 字數上限",
  "任務手冊 SOP 字數上限",
  "任務步驟備註字數上限",
  "Secret 請示卡的等待取得時間",
  "Secret 請示卡的取得後保留時間",
  "喚醒聊天字數預算",
  "成員傳承字數上限",
  "任務傳承字數上限",
  "傳承標題字數上限",
  "傳承內容字數上限",
  "備份保留份數",
  "開發者模式",
];

const PAGE_ENTRY = {
  general: ["settings-params-entry", s.dueSoonLead],
  advanced: ["settings-advanced-entry", s.handover],
  security: ["settings-security-entry", s.sessionTtl],
} as const;

/** Render Settings and open 一般設定, 進階設定 or 安全性 (async settings load). */
async function openParams(page: keyof typeof PAGE_ENTRY = "advanced") {
  const utils = render(
    <I18nProvider>
      <SettingsPage />
    </I18nProvider>
  );
  fireEvent.click(utils.getByTestId(PAGE_ENTRY[page][0]));
  await utils.findByLabelText(PAGE_ENTRY[page][1]);
  return utils;
}

function rowNames(container: HTMLElement): string[] {
  return Array.from(container.querySelectorAll(".param-card .param-row__name")).map(
    (el) => el.textContent ?? ""
  );
}

beforeEach(() => {
  __resetMock();
});

describe("SettingsPage · 參數調整", () => {
  it("the landing lists the params entry after 角色誌", () => {
    const utils = render(
      <I18nProvider>
        <SettingsPage />
      </I18nProvider>
    );
    const text = utils.container.textContent ?? "";
    expect(text.indexOf(s.params)).toBeGreaterThan(text.indexOf(s.roles));
    expect(text.indexOf(s.advanced)).toBeGreaterThan(text.indexOf(s.params));
  });

  it("shows the current settings once the view opens", async () => {
    const security = await openParams("security");
    expect((security.getByLabelText(s.sessionTtl) as HTMLSelectElement).value).toBe("86400");
    expect((security.getByLabelText(s.agentTokenTtl) as HTMLSelectElement).value).toBe("604800");
    // 機器憑證壽命 (T-fc53). The shipped 30 days must be readable HERE: a fleet
    // renews on this number whether or not anyone ever
    // opened the API, and since 第二段 the same number is the credential's expiry,
    // so the page has to show what the machines are actually running on.
    expect((security.getByLabelText(s.wardenCredentialLifetime) as HTMLInputElement).value).toBe("2592000");
    security.unmount();

    const utils = await openParams();
    const pct = utils.getByLabelText(s.handover) as HTMLInputElement;
    expect(pct.value).toBe("50");
    expect((utils.getByLabelText(s.monitoringRefresh) as HTMLInputElement).value).toBe("5");
    // 加速停止 的秒數 (T-ed79). The whole premise of that button is that the
    // number is the owner's, and docs/guide/members.md sends him HERE to change
    // it — until this row existed the only way to move it was the API.
    expect((utils.getByLabelText(s.acceleratedGrace) as HTMLInputElement).value).toBe("120");
    const handover = utils.getByLabelText(s.reassignHandoverTimeout) as HTMLInputElement;
    expect(handover.value).toBe("1800");
    const rows = Array.from(utils.container.querySelectorAll("input.param-input"));
    expect(rows.indexOf(handover)).toBe(rows.indexOf(utils.getByLabelText(s.acceleratedGrace)) + 1);
    const loginCheck = utils.getByLabelText(s.runtimeLoginCheckInterval) as HTMLInputElement;
    expect(loginCheck.value).toBe("300");
    const loginRecheck = utils.getByLabelText(s.runtimeLoginRecheckInterval) as HTMLInputElement;
    expect(loginRecheck.value).toBe("30");
    expect(rows.indexOf(loginRecheck)).toBe(rows.indexOf(loginCheck) + 1);
    const diskUsage = utils.getByLabelText(s.diskUsageInterval) as HTMLInputElement;
    expect(diskUsage.value).toBe("3600");
    expect(rows.indexOf(diskUsage)).toBe(rows.indexOf(loginRecheck) + 1);
  });

  it("一般設定 holds only the suggested replies and the due-soon reminder, 安全性 the login and machine credential lifetimes, and 進階設定 every other knob", async () => {
    const general = await openParams("general");
    expect(general.getByRole("heading", { level: 1 }).textContent).toBe("一般設定");
    expect(rowNames(general.container)).toEqual(GENERAL_ROWS);
    expect((general.getByLabelText(s.dueSoonLead) as HTMLInputElement).value).toBe("1");
    const leadUnit = general.getByLabelText(zh.tasks.dueLeadUnitLabel) as HTMLSelectElement;
    expect(leadUnit.value).toBe("day");
    expect(leadUnit.nextElementSibling!.textContent).toBe("前");
    general.unmount();

    const security = await openParams("security");
    expect(security.getByRole("heading", { level: 1 }).textContent).toBe("安全性");
    expect(rowNames(security.container)).toEqual(SECURITY_ROWS);
    security.unmount();

    const advanced = await openParams("advanced");
    expect(advanced.getByRole("heading", { level: 1 }).textContent).toBe("進階設定");
    expect(rowNames(advanced.container)).toEqual(ADVANCED_ROWS);
  });

  it("changing the login TTL patches the server immediately", async () => {
    const utils = await openParams("security");
    fireEvent.change(utils.getByLabelText(s.sessionTtl), {
      target: { value: "604800" },
    });
    await waitFor(async () => {
      const settings = await api.getServerSettings();
      expect(settings.ownerTokenTtl).toBe(604800);
      expect(settings.agentTokenTtl).toBe(604800);
    });
  });

  it("changing the agent TTL leaves the login TTL unchanged", async () => {
    const utils = await openParams("security");
    fireEvent.change(utils.getByLabelText(s.agentTokenTtl), { target: { value: "2592000" } });
    await waitFor(async () => {
      const settings = await api.getServerSettings();
      expect(settings.agentTokenTtl).toBe(2592000);
      expect(settings.ownerTokenTtl).toBe(86400);
    });
  });

  it("commits a valid handover threshold and snaps back an invalid one", async () => {
    const utils = await openParams();
    const pct = utils.getByLabelText(s.handover) as HTMLInputElement;

    fireEvent.change(pct, { target: { value: "70" } });
    fireEvent.blur(pct);
    await waitFor(async () => {
      expect((await api.getServerSettings()).handoverPct).toBe(70);
    });

    // Below the warn band (40) — local guard snaps back, nothing written.
    fireEvent.change(pct, { target: { value: "20" } });
    fireEvent.blur(pct);
    await utils.findByText(s.paramsSaveError);
    expect(pct.value).toBe("70");
    expect((await api.getServerSettings()).handoverPct).toBe(70);
  });

  it("persists the 加速停止 grace and refuses a value the server would 422", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams();
    const secs = utils.getByLabelText(s.acceleratedGrace) as HTMLInputElement;
    fireEvent.change(secs, { target: { value: "300" } });
    fireEvent.blur(secs);
    await waitFor(async () =>
      expect((await api.getServerSettings()).acceleratedGraceSecs).toBe(300),
    );
    expect(patch).toHaveBeenCalledWith({ acceleratedGraceSecs: 300 });
    // The local guard mirrors settings.go's 10..3600 exactly: a value the server
    // would reject must never leave the page, or the owner reads a 422 for a
    // number the UI offered him.
    fireEvent.change(secs, { target: { value: "5" } });
    fireEvent.blur(secs);
    await utils.findByText(s.paramsSaveError);
    expect((await api.getServerSettings()).acceleratedGraceSecs).toBe(300);
    expect(patch).toHaveBeenCalledTimes(1);
    patch.mockRestore();
  });

  it("persists the reassign handover timeout and refuses a value the server would 422", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams();
    const secs = utils.getByLabelText(s.reassignHandoverTimeout) as HTMLInputElement;
    fireEvent.change(secs, { target: { value: "600" } });
    fireEvent.blur(secs);
    await waitFor(async () =>
      expect((await api.getServerSettings()).reassignHandoverTimeoutSecs).toBe(600),
    );
    expect(patch).toHaveBeenCalledWith({ reassignHandoverTimeoutSecs: 600 });
    for (const edge of [60, 86400]) {
      fireEvent.change(secs, { target: { value: String(edge) } });
      fireEvent.blur(secs);
      await waitFor(async () =>
        expect((await api.getServerSettings()).reassignHandoverTimeoutSecs).toBe(edge),
      );
      expect(patch).toHaveBeenLastCalledWith({ reassignHandoverTimeoutSecs: edge });
    }
    expect(patch).toHaveBeenCalledTimes(3);
    for (const outside of ["59", "86401"]) {
      fireEvent.change(secs, { target: { value: outside } });
      fireEvent.blur(secs);
      await utils.findByText(s.paramsSaveError);
      expect(secs.value).toBe("86400");
    }
    expect((await api.getServerSettings()).reassignHandoverTimeoutSecs).toBe(86400);
    expect(patch).toHaveBeenCalledTimes(3);
    patch.mockRestore();
  });

  it.each([
    ["login check", "runtimeLoginCheckInterval", "runtimeLoginCheckIntervalSecs"],
    ["logged-out recheck", "runtimeLoginRecheckInterval", "runtimeLoginRecheckIntervalSecs"],
  ] as const)("under an in-range %s interval it persists, and outside 30..3600 it snaps back without a write", async (_name, label, field) => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams();
    const secs = utils.getByLabelText(s[label]) as HTMLInputElement;
    for (const edge of [3600, 30]) {
      fireEvent.change(secs, { target: { value: String(edge) } });
      fireEvent.blur(secs);
      await waitFor(async () => expect((await api.getServerSettings())[field]).toBe(edge));
      expect(patch).toHaveBeenLastCalledWith({ [field]: edge });
    }
    for (const outside of ["29", "3601"]) {
      fireEvent.change(secs, { target: { value: outside } });
      fireEvent.blur(secs);
      await utils.findByText(s.paramsSaveError);
      expect(secs.value).toBe("30");
    }
    expect((await api.getServerSettings())[field]).toBe(30);
    expect(patch).toHaveBeenCalledTimes(2);
    patch.mockRestore();
  });

  it("under an in-range disk usage interval it persists, and outside 600..86400 it snaps back without a write", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams();
    const secs = utils.getByLabelText(s.diskUsageInterval) as HTMLInputElement;
    for (const edge of [86400, 600]) {
      fireEvent.change(secs, { target: { value: String(edge) } });
      fireEvent.blur(secs);
      await waitFor(async () => expect((await api.getServerSettings()).diskUsageIntervalSecs).toBe(edge));
      expect(patch).toHaveBeenLastCalledWith({ diskUsageIntervalSecs: edge });
    }
    for (const outside of ["599", "86401", "1800.5"]) {
      fireEvent.change(secs, { target: { value: outside } });
      fireEvent.blur(secs);
      await utils.findByText(s.paramsSaveError);
      expect(secs.value).toBe("600");
    }
    expect((await api.getServerSettings()).diskUsageIntervalSecs).toBe(600);
    expect(patch).toHaveBeenCalledTimes(2);
    patch.mockRestore();
  });

  it("persists the 機器憑證壽命 and refuses a value the server would 422", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams("security");
    const secs = utils.getByLabelText(s.wardenCredentialLifetime) as HTMLInputElement;
    fireEvent.change(secs, { target: { value: "604800" } });
    fireEvent.blur(secs);
    await waitFor(async () =>
      expect((await api.getServerSettings()).wardenCredentialLifetimeSecs).toBe(604800),
    );
    expect(patch).toHaveBeenCalledWith({ wardenCredentialLifetimeSecs: 604800 });
    // Below the one-day floor: the local guard mirrors the server's 422 range
    // exactly, so a number the server would reject never leaves the page.
    fireEvent.change(secs, { target: { value: "3600" } });
    fireEvent.blur(secs);
    await utils.findByText(s.paramsSaveError);
    expect((await api.getServerSettings()).wardenCredentialLifetimeSecs).toBe(604800);
    expect(patch).toHaveBeenCalledTimes(1);
    patch.mockRestore();
  });

  it("persists the monitoring refresh interval and rejects zero", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams();
    const seconds = utils.getByLabelText(s.monitoringRefresh) as HTMLInputElement;
    fireEvent.change(seconds, { target: { value: "12" } });
    fireEvent.blur(seconds);
    await waitFor(async () => expect((await api.getServerSettings()).monitoringRefreshSeconds).toBe(12));
    expect(patch).toHaveBeenCalledWith({ monitoringRefreshSeconds: 12 });
    fireEvent.change(seconds, { target: { value: "0" } });
    fireEvent.blur(seconds);
    await utils.findByText(s.paramsSaveError);
    expect((await api.getServerSettings()).monitoringRefreshSeconds).toBe(12);
    expect(patch).toHaveBeenCalledTimes(1);
    patch.mockRestore();
  });

  it("persists the 快到期提醒 as minutes through its unit and shows it back in the largest exact unit", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams("general");
    const amount = utils.getByLabelText(s.dueSoonLead) as HTMLInputElement;
    const unit = utils.getByLabelText(zh.tasks.dueLeadUnitLabel) as HTMLSelectElement;
    const saved = async (minutes: number) => {
      await waitFor(async () => expect((await api.getServerSettings()).taskDueSoonLeadMinutes).toBe(minutes));
      expect(patch).toHaveBeenLastCalledWith({ taskDueSoonLeadMinutes: minutes });
    };

    fireEvent.change(amount, { target: { value: "30" } });
    fireEvent.keyDown(amount, { key: "Enter" });
    await saved(43200);

    fireEvent.change(unit, { target: { value: "hour" } });
    fireEvent.change(amount, { target: { value: "2" } });
    fireEvent.keyDown(amount, { key: "Enter" });
    await saved(120);
    expect([amount.value, unit.value]).toEqual(["2", "hour"]);

    fireEvent.change(amount, { target: { value: "90" } });
    fireEvent.blur(amount, { relatedTarget: unit });
    fireEvent.change(unit, { target: { value: "minute" } });
    expect(patch).toHaveBeenCalledTimes(2);
    fireEvent.blur(unit);
    await saved(90);

    fireEvent.change(amount, { target: { value: "24" } });
    fireEvent.change(unit, { target: { value: "hour" } });
    fireEvent.blur(unit);
    await saved(1440);
    expect([amount.value, unit.value]).toEqual(["1", "day"]);
    expect(patch).toHaveBeenCalledTimes(4);
    patch.mockRestore();
  });

  it("snaps the 快到期提醒 back without a write outside 1 minute..30 days or when not a whole number", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams("general");
    const amount = utils.getByLabelText(s.dueSoonLead) as HTMLInputElement;
    const unit = utils.getByLabelText(zh.tasks.dueLeadUnitLabel) as HTMLSelectElement;
    for (const [value, unitValue] of [["0", "minute"], ["43201", "minute"], ["31", "day"], ["2.5", "hour"], ["", "day"]]) {
      fireEvent.change(unit, { target: { value: unitValue } });
      fireEvent.change(amount, { target: { value } });
      fireEvent.blur(amount);
      await utils.findByText(s.paramsSaveError);
      expect([amount.value, unit.value]).toEqual(["1", "day"]);
    }
    expect(patch).not.toHaveBeenCalled();
    expect((await api.getServerSettings()).taskDueSoonLeadMinutes).toBe(1440);
    patch.mockRestore();
  });

  it.each([
    [s.reassignHandoverTimeout, "會被回收", "每次更新任務都會重新計時"],
    [s.wardenCredentialLifetime, "要重新安裝", "會在到期前自動換新"],
    [s.secretCardUnretrievedTtl, "內容就會刪除，這張卡失效", "等成員取得的時間"],
    [s.secretCardRetention, "填 0 是第一次取得當下就刪除", "這段時間內成員可以再取得"],
    [s.loreCapRole, "不會被讀到", "開機時最多讀多少字"],
    [s.loreCapTitle, "超過的寫入會被拒絕", "調低只擋接下來的寫入"],
    [s.loreCapBody, "超過的寫入會被拒絕", "已經存好的條目不受影響"],
  ])("「%s」keeps its consequence under the title and only the explanation behind ⓘ", async (label, consequence, explanation) => {
    const utils = await openParams(label === s.wardenCredentialLifetime ? "security" : "advanced");
    const row = utils.getByLabelText(label).closest(".param-row") as HTMLElement;
    expect(row.querySelector(".param-row__sub")?.textContent).toContain(consequence);
    const info = infoHintText(row);
    expect(info).toContain(explanation);
    expect(info).not.toContain(consequence);
  });

  it("ends the 進階設定 card with 開發者模式, carrying its label and help text, off by default", async () => {
    const utils = await openParams();
    const toggle = utils.getByRole("switch", { name: s.developerMode });
    expect(toggle).toBe(utils.getByTestId("settings-developer-mode"));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    const row = toggle.closest(".param-row") as HTMLElement;
    expect(row.querySelector(".param-row__name")?.textContent).toBe("開發者模式");
    expect(infoHintText(row)).toBe(
      "打開後可以修改全域情境裡的開機文件。使用者語言與使用者自訂隨時都能修改。"
    );
    expect(row.querySelector(".param-row__sub")).toBeNull();
    const card = utils.getByLabelText(s.handover).closest(".param-card") as HTMLElement;
    const rows = card.querySelectorAll(":scope > .param-row");
    expect(rows[rows.length - 1]).toBe(row);
  });

  it("clicking 開發者模式 writes the flipped value and the switch follows the server, on and back off", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams();
    const toggle = utils.getByTestId("settings-developer-mode");
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
    expect(patch).toHaveBeenLastCalledWith({ developerMode: true });
    expect((await api.getServerSettings()).developerMode).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("false"));
    expect(patch).toHaveBeenLastCalledWith({ developerMode: false });
    expect((await api.getServerSettings()).developerMode).toBe(false);
    patch.mockRestore();
  });
});
