// T-8 — the cockpit half: N (how many backups are kept) is an adjustable
// setting, and the copy beside it tells the truth about what N is.
//
// Three things here fail silently without a test:
//
//  1. THE ROW EXISTS AND READS THE LIVE VALUE. N was a Go constant, so "the
//     settings page can move it" is half the ticket; a row that renders the
//     shipped 5 no matter what the server says looks identical on a fresh
//     install and only diverges once somebody changes it.
//  2. THE SAVE CARRIES backup_retain AND NOTHING ELSE. This is the one row on
//     the page whose value DELETES files, so a row wired to a neighbouring
//     field would quietly destroy backups while looking correct.
//  3. THE COPY SAYS THE TWO THINGS THE INTEGER CANNOT. "N is versions, not
//     days" and "N is per pool, not per directory" are the two readings that
//     have already been got wrong, and they are only ever wrong in the
//     direction of someone believing they bought more coverage than they did.
//     A label that omits them is not a smaller label, it is a misleading one —
//     so the assertions below are on the RENDERED text, not on a constant.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { en } from "../i18n/locales/en";
import { SettingsPage } from "./SettingsPage";
import { infoHintText } from "../test/infoHint";
import { __resetMock, mockApi } from "../api/mock";
import {
  BACKUP_RETAIN_DEFAULT,
  BACKUP_RETAIN_MAX,
  BACKUP_RETAIN_MIN,
} from "../api/backupRetain";

const s = zh.settings;

/** The language preference lives in localStorage and I18nProvider reads it when
 *  it mounts (see i18n/index.tsx), so setting it before render is how a test
 *  gets the OTHER locale onto the screen. */
const LS_LANGUAGE = "oc.language";

beforeEach(() => {
  __resetMock();
});
afterEach(() => {
  window.localStorage.removeItem(LS_LANGUAGE);
});

async function openParamsPage() {
  const utils = render(
    <I18nProvider>
      <SettingsPage />
    </I18nProvider>
  );
  fireEvent.click(utils.getByTestId("settings-advanced-entry"));
  await utils.findByLabelText(s.backupRetain);
  return utils;
}

/** The RENDERED copy of the retention row, in one locale: the explanation
 * behind its ⓘ and the unit beside the field.
 *
 * 🔴 WHY THIS EXISTS. The English half of these assertions used to read
 * `en.settings.backupRetainSub` — the CONSTANT. That checks the dictionary
 * against itself and never touches the screen: point the component at a
 * different key (as a mutant did) and every English assertion stays green while
 * the English cockpit shows the wrong paragraph entirely. The Chinese half was
 * always on `textContent`; this puts English on the same footing, by mounting
 * the provider in `en` and reading the node it actually painted. */
async function retainCopyIn(
  locale: "zh" | "en",
): Promise<{ info: string; unit: string }> {
  window.localStorage.setItem(LS_LANGUAGE, locale);
  const dict = locale === "zh" ? zh : en;
  const utils = render(
    <I18nProvider>
      <SettingsPage />
    </I18nProvider>
  );
  fireEvent.click(utils.getByTestId("settings-advanced-entry"));
  const row = (await utils.findByLabelText(dict.settings.backupRetain)).closest<HTMLElement>(
    ".param-row",
  )!;
  const copy = {
    info: infoHintText(row),
    unit: row.querySelector(".param-pct__sign")?.textContent ?? "",
  };
  utils.unmount();
  return copy;
}

describe("T-8 — backup retention N is an adjustable setting", () => {
  it("the row shows the LIVE value, not the shipped default", async () => {
    // Set it to something nobody ships first: a row hardcoded to the default is
    // indistinguishable from a correct one on a fresh install.
    await mockApi.patchServerSettings({ backupRetain: 9 });
    expect(BACKUP_RETAIN_DEFAULT).not.toBe(9);
    const utils = await openParamsPage();
    expect(
      (utils.getByLabelText(s.backupRetain) as HTMLInputElement).value
    ).toBe("9");
  });

  it("editing the row moves ONLY the retention count", async () => {
    const utils = await openParamsPage();
    const before = await mockApi.getServerSettings();

    const input = utils.getByLabelText(s.backupRetain);
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.blur(input);

    const after = await mockApi.getServerSettings();
    expect(after.backupRetain).toBe(3);
    // Everything else on the settings object is untouched. Named as a whole
    // object comparison so a row wired to the wrong field says WHICH field
    // moved instead of merely "3 !== 5".
    expect({ ...after, backupRetain: before.backupRetain }).toEqual(before);
  });

  it("refuses a value outside 1..20 without saving anything", async () => {
    const utils = await openParamsPage();
    const before = await mockApi.getServerSettings();

    for (const bad of [
      String(BACKUP_RETAIN_MIN - 1),
      String(BACKUP_RETAIN_MAX + 1),
    ]) {
      const input = utils.getByLabelText(s.backupRetain);
      fireEvent.change(input, { target: { value: bad } });
      fireEvent.blur(input);
      const after = await mockApi.getServerSettings();
      expect(after.backupRetain).toBe(before.backupRetain);
    }
    // 0 is refused deliberately: it would mean "keep nothing", i.e. delete the
    // snapshot that was just taken.
    expect(BACKUP_RETAIN_MIN).toBe(1);
  });

  it("the ⓘ explains the backup count, pools, and deletion rule in both locales", async () => {
    // The failures: a reader sets 5 and believes they bought 5 days of history,
    // or 5 files on disk (routine and pre-upgrade backups keep separate quotas),
    // or that lowering it merely hides backups — it deletes them.
    expect(await retainCopyIn("zh")).toEqual({
      info: "要保留幾份資料備份（1–20，算的是份數不是天數）。備份不含附件。定時與手動備份共用一組；升級前備份是另一組。每組最多保留這個份數；超過上限的備份會在下一份備份完成時永久刪除。",
      unit: "份",
    });
    expect(await retainCopyIn("en")).toEqual({
      info: "How many data backups to keep (1–20, counted in backups, not days). Backups do not include attachments. Scheduled and manual backups share one pool; pre-upgrade backups use the other. Each pool keeps up to this number, and backups over the limit are permanently deleted when the next backup finishes.",
      unit: "backups",
    });
  });
});

describe("backup interval", () => {
  const unitOf = (utils: Awaited<ReturnType<typeof openParamsPage>>) =>
    utils.container.querySelector("#param-backup-interval-unit") as HTMLSelectElement;

  async function intervalInfoIn(locale: "zh" | "en"): Promise<string> {
    window.localStorage.setItem(LS_LANGUAGE, locale);
    const dict = locale === "zh" ? zh : en;
    const utils = render(
      <I18nProvider>
        <SettingsPage />
      </I18nProvider>
    );
    fireEvent.click(utils.getByTestId("settings-advanced-entry"));
    const row = (await utils.findByLabelText(dict.settings.backupInterval)).closest<HTMLElement>(".param-row")!;
    const info = infoHintText(row);
    utils.unmount();
    return info;
  }

  it("sits directly below the retention row and shows the shipped one day", async () => {
    const utils = await openParamsPage();
    const retainRow = utils.getByLabelText(s.backupRetain).closest(".param-row")!;
    expect(retainRow.nextElementSibling).toBe(utils.getByLabelText(s.backupInterval).closest(".param-row"));
    expect((utils.getByLabelText(s.backupInterval) as HTMLInputElement).value).toBe("1");
    expect(unitOf(utils).value).toBe("day");
  });

  it("saves 6 hours as 21600 seconds and moves nothing else", async () => {
    const utils = await openParamsPage();
    const before = await mockApi.getServerSettings();
    fireEvent.change(utils.getByLabelText(s.backupInterval), { target: { value: "6" } });
    fireEvent.change(unitOf(utils), { target: { value: "hour" } });
    fireEvent.blur(unitOf(utils));
    await waitFor(async () => expect((await mockApi.getServerSettings()).backupIntervalSecs).toBe(21600));
    expect({ ...(await mockApi.getServerSettings()), backupIntervalSecs: before.backupIntervalSecs }).toEqual(before);
  });

  it.each([
    ["below an hour", "59", "minute"],
    ["above seven days", "8", "day"],
  ])("refuses %s, states the range and saves nothing", async (_name, amount, unit) => {
    const before = await mockApi.getServerSettings();
    const utils = await openParamsPage();
    fireEvent.change(utils.getByLabelText(s.backupInterval), { target: { value: amount } });
    fireEvent.change(unitOf(utils), { target: { value: unit } });
    fireEvent.blur(unitOf(utils));
    expect(utils.getByTestId("duration-range-error").textContent).toBe("自動備份頻率請填 1 小時到 7 天之間的整數");
    expect(await mockApi.getServerSettings()).toEqual(before);
  });

  it("the ⓘ says the range, the trade-off, the health alarm and when a change applies, in both locales", async () => {
    expect(await intervalInfoIn("zh")).toBe(
      "多久自動備份一次資料庫（不含附件，1 小時–7 天）。間隔越短，磁碟寫入越多，保留的份數能回溯的時間也越短；超過間隔兩倍沒有新的定時備份，備份健康就會顯示異常。改了以後 15 分鐘內生效。",
    );
    expect(await intervalInfoIn("en")).toBe(
      "How often the database, without attachments, is backed up automatically (1 hour – 7 days). A shorter interval means more disk writes, and the backups kept reach less far back in time. If no scheduled backup lands for twice the interval, backup health shows a problem. Changes take effect within 15 minutes.",
    );
  });

  it("the mock refuses an interval outside 1 hour to 7 days in the server's own words", async () => {
    for (const secs of [3599, 604801]) {
      await expect(mockApi.patchServerSettings({ backupIntervalSecs: secs })).rejects.toMatchObject({
        message: "http 422 for PATCH /api/settings",
        status: 422,
        serverMessage: "backup_interval_secs must be between 3600 and 604800 seconds (1 hour to 7 days)",
      });
    }
    expect((await mockApi.getServerSettings()).backupIntervalSecs).toBe(86400);
  });

  it("the mock's backup health reports the saved interval and twice it as the alarm window", async () => {
    await mockApi.patchServerSettings({ backupIntervalSecs: 21600 });
    const health = await mockApi.getBackupHealth();
    expect({ interval: health.backupIntervalSecs, staleAfter: health.staleAfterSecs }).toEqual({
      interval: 21600,
      staleAfter: 43200,
    });
  });
});
