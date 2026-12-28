// 設定 › 參數調整 (moved here from the profile dropdown, owner 2026-07-12):
// the /api/settings knobs — 登入有效期 dropdown + 自動換手門檻 number — live in
// their own settings-page view behind a landing entry below 角色誌. Same api
// seam as before (mock adapter here; validation parity with the server); the
// PATCH echo is adopted, an invalid % snaps back to the server-confirmed value.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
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
  "外部請示卡的頁面外觀",
  "快到期提醒",
];
const SECURITY_ROWS = ["你的登入有效期", "成員登入有效期", "機器登入有效期"];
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
  "紀錄檔保留天數",
  "監控刷新間隔",
  "職責字數上限",
  "判準字數上限",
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
  "自動備份頻率",
  "開發者模式",
];

const PAGE_ENTRY = {
  general: ["settings-params-entry", s.dueSoonLead],
  advanced: ["settings-advanced-entry", s.handover],
  security: ["settings-security-entry", s.sessionTtl],
} as const;

/** Render Settings and open 一般設定, 進階設定 or 安全性設定 (async settings load). */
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

afterEach(() => vi.restoreAllMocks());

describe("SettingsPage · 參數調整", () => {
  it("lists the system settings groups in their intended order", () => {
    const utils = render(
      <I18nProvider>
        <SettingsPage />
      </I18nProvider>
    );
    const text = utils.container.textContent ?? "";
    expect(text.indexOf(s.security)).toBeGreaterThan(text.indexOf(s.software));
    expect(text.indexOf(s.params)).toBeGreaterThan(text.indexOf(s.security));
    expect(text.indexOf(s.advanced)).toBeGreaterThan(text.indexOf(s.params));
  });

  it("shows the current settings once the view opens", async () => {
    const security = await openParams("security");
    expect((security.getByLabelText(s.sessionTtl) as HTMLSelectElement).value).toBe("86400");
    expect((security.getByLabelText(s.agentTokenTtl) as HTMLSelectElement).value).toBe("604800");
    const wardenLifetime = security.getByLabelText(s.wardenCredentialLifetime) as HTMLInputElement;
    expect(wardenLifetime.value).toBe("30");
    expect((security.getByLabelText(`${s.wardenCredentialLifetime} · ${s.durationUnit}`) as HTMLSelectElement).value).toBe("day");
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
    const logKeep = utils.getByLabelText(s.logKeepDays) as HTMLInputElement;
    expect(logKeep.value).toBe("30");
    expect(rows.indexOf(logKeep)).toBe(rows.indexOf(diskUsage) + 1);
    expect(logKeep.parentElement?.textContent).toBe("天");
    utils.unmount();

    window.localStorage.setItem("oc.language", "en");
    try {
      const english = render(
        <I18nProvider>
          <SettingsPage />
        </I18nProvider>
      );
      fireEvent.click(english.getByTestId("settings-security-entry"));
      const wardenLifetime = await english.findByLabelText("Machine login lifetime");
      const wardenLifetimeUnit = english.getByLabelText("Machine login lifetime · unit") as HTMLSelectElement;
      expect(wardenLifetimeUnit.value).toBe("day");
      fireEvent.change(wardenLifetime, { target: { value: "1" } });
      expect(wardenLifetimeUnit.selectedOptions[0].textContent).toBe("day");
      fireEvent.change(wardenLifetimeUnit, { target: { value: "second" } });
      expect(wardenLifetimeUnit.selectedOptions[0].textContent).toBe("second");
      fireEvent.change(wardenLifetime, { target: { value: "2" } });
      expect(wardenLifetimeUnit.selectedOptions[0].textContent).toBe("seconds");
      english.unmount();
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("keeps each setting in its intended group", async () => {
    const general = await openParams("general");
    expect(general.getByRole("heading", { level: 1 }).textContent).toBe("一般設定");
    expect(rowNames(general.container)).toEqual(GENERAL_ROWS);
    expect((general.getByLabelText(s.dueSoonLead) as HTMLInputElement).value).toBe("1");
    const leadUnit = general.getByLabelText(zh.tasks.dueLeadUnitLabel) as HTMLSelectElement;
    expect(leadUnit.value).toBe("day");
    expect(leadUnit.nextElementSibling!.textContent).toBe("前");
    general.unmount();

    const security = await openParams("security");
    expect(security.getByRole("heading", { level: 1 }).textContent).toBe("安全性設定");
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

  it("under an in-range log retention it persists, and outside 1..365 days it snaps back without a write", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    const utils = await openParams();
    const days = utils.getByLabelText(s.logKeepDays) as HTMLInputElement;
    for (const edge of [365, 1]) {
      fireEvent.change(days, { target: { value: String(edge) } });
      fireEvent.blur(days);
      await waitFor(async () => expect((await api.getServerSettings()).logKeepDays).toBe(edge));
      expect(patch).toHaveBeenLastCalledWith({ logKeepDays: edge });
    }
    for (const outside of ["0", "366", "7.5"]) {
      fireEvent.change(days, { target: { value: outside } });
      fireEvent.blur(days);
      await utils.findByText(s.paramsSaveError);
      expect(days.value).toBe("1");
    }
    expect((await api.getServerSettings()).logKeepDays).toBe(1);
    expect(patch).toHaveBeenCalledTimes(2);
    patch.mockRestore();
  });

  it("preserves exact seconds, skips unchanged saves, and rejects out-of-range machine lifetime values", async () => {
    const patch = vi.spyOn(api, "patchServerSettings");
    await api.patchServerSettings({ wardenCredentialLifetimeSecs: 100000 });
    patch.mockClear();
    const utils = await openParams("security");
    const amount = utils.getByLabelText(s.wardenCredentialLifetime) as HTMLInputElement;
    const unit = utils.getByLabelText(`${s.wardenCredentialLifetime} · ${s.durationUnit}`) as HTMLSelectElement;
    expect(amount.value).toBe("100000");
    expect(unit.value).toBe("second");

    fireEvent.blur(amount);
    expect(patch).not.toHaveBeenCalled();
    fireEvent.change(unit, { target: { value: "day" } });
    fireEvent.change(unit, { target: { value: "second" } });
    fireEvent.blur(unit);
    expect(patch).not.toHaveBeenCalled();

    fireEvent.change(amount, { target: { value: "2" } });
    fireEvent.change(unit, { target: { value: "day" } });
    fireEvent.blur(amount);
    await waitFor(async () =>
      expect((await api.getServerSettings()).wardenCredentialLifetimeSecs).toBe(172800),
    );
    expect(patch).toHaveBeenLastCalledWith({ wardenCredentialLifetimeSecs: 172800 });

    fireEvent.change(amount, { target: { value: "100000" } });
    fireEvent.change(unit, { target: { value: "second" } });
    fireEvent.blur(amount);
    await waitFor(async () =>
      expect((await api.getServerSettings()).wardenCredentialLifetimeSecs).toBe(100000),
    );
    expect(patch).toHaveBeenLastCalledWith({ wardenCredentialLifetimeSecs: 100000 });

    fireEvent.change(amount, { target: { value: "7" } });
    fireEvent.change(unit, { target: { value: "day" } });
    fireEvent.blur(amount);
    await waitFor(async () =>
      expect((await api.getServerSettings()).wardenCredentialLifetimeSecs).toBe(604800),
    );
    expect(patch).toHaveBeenLastCalledWith({ wardenCredentialLifetimeSecs: 604800 });

    fireEvent.change(amount, { target: { value: "54" } });
    fireEvent.change(unit, { target: { value: "hour" } });
    fireEvent.blur(amount);
    await waitFor(async () =>
      expect((await api.getServerSettings()).wardenCredentialLifetimeSecs).toBe(194400),
    );
    expect(patch).toHaveBeenLastCalledWith({ wardenCredentialLifetimeSecs: 194400 });

    for (const [value, secs] of [["1", 86400], ["400", 34560000]] as const) {
      fireEvent.change(amount, { target: { value } });
      fireEvent.change(unit, { target: { value: "day" } });
      fireEvent.blur(amount);
      await waitFor(async () =>
        expect((await api.getServerSettings()).wardenCredentialLifetimeSecs).toBe(secs),
      );
      expect(patch).toHaveBeenLastCalledWith({ wardenCredentialLifetimeSecs: secs });
    }

    for (const [outside, outsideUnit] of [
      ["0", "day"], ["0.995", "day"], ["400.0001", "day"], ["401", "day"], ["23", "hour"],
      ["86399", "second"], ["34560001", "second"],
    ] as const) {
      fireEvent.change(amount, { target: { value: outside } });
      fireEvent.change(unit, { target: { value: outsideUnit } });
      fireEvent.blur(amount);
      await utils.findByText(s.paramsSaveError);
      expect(amount.value).toBe("400");
      expect(unit.value).toBe("day");
    }
    expect((await api.getServerSettings()).wardenCredentialLifetimeSecs).toBe(34560000);
    expect(patch).toHaveBeenCalledTimes(6);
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
    [s.reassignHandoverTimeout, "任務轉派後，原本的外包成員多久沒更新任務就會被停下；每次更新都重新計時，正職成員不受影響。（60–86400 秒）"],
    [s.sessionTtl, "你在瀏覽器登入後多久要重新登入；修改後從下一次登入開始適用。"],
    [s.agentTokenTtl, "新啟動的成員與外包登入憑證會有效多久。"],
    [s.wardenCredentialLifetime, "設定機器登入憑證的有效時間（1–400 天）。在線機器會自動續期，並在下一次檢查時取得新設定（最多約 15 分鐘）；已簽發憑證維持原到期時間。錯過續期的機器要重新安裝。"],
    [s.secretCardUnretrievedTtl, "你提供內容後，成員要在這段時間內取得（1 分鐘到 30 天）；時間到還沒取得，內容就會刪除，這張卡失效。只影響之後提供的內容。"],
    [s.secretCardRetention, "成員第一次取得後，內容再保留多久，這段時間內可以再取得（0 秒到 1 天）。時間一到就刪除；填 0 是第一次取得當下就刪除。"],
    [s.loreCapRole, "每位成員開機時最多讀多少字的成員傳承。放不下的整筆不會被讀到，也不會有錯誤訊息。"],
    [s.loreCapTitle, "一筆傳承的標題最多幾個字。超過的話整筆存不進去；已經存好的不受影響。"],
    [s.loreCapBody, "一筆傳承的內容最多幾個字。超過的話整筆存不進去；已經存好的不受影響。"],
  ])("「%s」's ⓘ says what the setting means and what happens because of it", async (label, hint) => {
    const securityLabel =
      label === s.sessionTtl || label === s.agentTokenTtl || label === s.wardenCredentialLifetime;
    const utils = await openParams(securityLabel ? "security" : "advanced");
    const row = utils.getByLabelText(label).closest(".param-row") as HTMLElement;
    expect(infoHintText(row)).toBe(hint);
  });

  it("外部請示卡的頁面外觀 follows the theme until pastel is picked, and saves the pick", async () => {
    const utils = await openParams("general");
    const look = utils.getByLabelText("外部請示卡的頁面外觀") as HTMLSelectElement;
    expect(look.value).toBe("theme");
    expect([...look.options].map((o) => o.textContent)).toEqual(["跟著系統主題", "固定粉彩"]);
    expect(infoHintText(look.closest(".param-row") as HTMLElement)).toBe("對方打開連結時看到的背景和配色");
    fireEvent.change(look, { target: { value: "pastel" } });
    await waitFor(async () => expect((await api.getServerSettings()).externalCardLook).toBe("pastel"));
    await waitFor(() => expect(look.value).toBe("pastel"));
  });

  it("ends the 進階設定 card with 開發者模式, carrying its label and help text, off by default", async () => {
    const utils = await openParams();
    const toggle = utils.getByRole("switch", { name: s.developerMode });
    expect(toggle).toBe(utils.getByTestId("settings-developer-mode"));
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    const row = toggle.closest(".param-row") as HTMLElement;
    expect(row.querySelector(".param-row__name")?.textContent).toBe("開發者模式");
    expect(infoHintText(row)).toBe(
      "打開後可以修改全域情境裡的開機文件，成員詳情也會顯示初始 prompt 與 Resume summary。"
    );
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
