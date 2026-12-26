import { describe, it, expect, beforeEach } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { SettingsPage } from "./SettingsPage";
import { api } from "../api";
import { __resetMock } from "../api/mock";
import { infoHintText } from "../test/infoHint";

async function openMcpContext() {
  const utils = render(
    <I18nProvider>
      <SettingsPage />
    </I18nProvider>
  );
  fireEvent.click(utils.getByTestId("settings-mcp-context-entry"));
  await utils.findByTestId("boot-doc-entry-mcp_user_additions");
  return utils;
}

type Utils = Awaited<ReturnType<typeof openMcpContext>>;

/** Each row's name, explanation and state tag, in order. */
const rows = (utils: Utils) =>
  Array.from(utils.container.querySelectorAll<HTMLElement>(".set-entry")).map((row) => [
    row.querySelector(".set-entry__name > span")?.textContent,
    infoHintText(row),
    row.querySelector('[data-testid="set-entry-tag"]')?.textContent ?? null,
  ]);

const crumbs = (utils: Utils) =>
  Array.from(utils.container.querySelectorAll("nav.crumbs .crumbs__seg")).map((el) =>
    (el.textContent ?? "").replace(/^›/, "")
  );

function saveText(utils: Utils, text: string) {
  fireEvent.click(utils.getByTestId("doc-card-edit"));
  fireEvent.change(utils.getByTestId("doc-card-editor"), { target: { value: text } });
  fireEvent.click(utils.getByTestId("doc-card-save"));
}

beforeEach(() => {
  __resetMock();
});

describe("SettingsPage · MCP agent 情境", () => {
  it("lists 使用者自訂 and 系統說明, and tags only 系統說明 as editable once developer mode is on", async () => {
    const additions = [
      "使用者自訂",
      "你希望 AI 工具遵守的習慣，例如「回答簡短一點」。所有 MCP 連接共用這一份，工具下次連上時讀到。",
      null,
    ];
    const system = "AI 工具怎麼替你傳話、怎麼處理請示卡。工具下次連上時讀到。";
    const off = await openMcpContext();
    expect(rows(off)).toEqual([additions, ["系統說明", system, null]]);
    expect(crumbs(off)).toEqual(["設定", "MCP agent 情境"]);
    off.unmount();

    await api.patchServerSettings({ developerMode: true });
    const on = await openMcpContext();
    await waitFor(() => expect(rows(on)).toEqual([additions, ["系統說明", system, "可編輯"]]));
  });

  it("is in English when the display language is English", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = await openMcpContext();
      expect(rows(utils)).toEqual([
        [
          "User additions",
          'Habits you want AI tools to follow, for example "keep answers short". All MCP connections share this text; a tool reads it the next time it connects.',
          null,
        ],
        [
          "System instructions",
          "How an AI tool relays your messages and handles reply cards. A tool reads it the next time it connects.",
          null,
        ],
      ]);
      fireEvent.click(utils.getByTestId("boot-doc-entry-mcp_user_additions"));
      expect((await utils.findByTestId("doc-card-note")).textContent).toBe(
        "What you write here is sent to the AI tools you connect. Do not include passwords or internal data."
      );
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("使用者自訂 warns where the text goes, saves with developer mode off, and saving it empty brings the default back", async () => {
    const utils = await openMcpContext();
    fireEvent.click(utils.getByTestId("boot-doc-entry-mcp_user_additions"));
    await utils.findByTestId("doc-card-usage");
    expect(crumbs(utils)).toEqual(["設定", "MCP agent 情境", "使用者自訂"]);
    expect(utils.getByTestId("doc-card-note").textContent).toBe(
      "這裡寫的內容會送給你連接的 AI 工具，請不要寫密碼或內部資料。"
    );

    saveText(utils, "回答簡短一點");
    fireEvent.click(await utils.findByTestId("doc-card-save-confirm-btn"));
    await utils.findByText("回答簡短一點");
    expect(await api.getBootDoc("mcp_user_additions", "global")).toMatchObject({
      body: "回答簡短一點",
      isDefault: false,
    });

    saveText(utils, "");
    fireEvent.click(await utils.findByTestId("doc-card-save-confirm-btn"));
    await waitFor(() => expect(utils.queryByTestId("doc-card-editor")).toBeNull());
    expect(await api.getBootDoc("mcp_user_additions", "global")).toMatchObject({
      body: "",
      isDefault: true,
    });
  });

  it("系統說明 can be read but not edited while developer mode is off", async () => {
    const utils = await openMcpContext();
    fireEvent.click(utils.getByTestId("boot-doc-entry-mcp_system_instructions"));
    await utils.findByText(/^OffiCraft is the user's office of AI members\./);
    expect(utils.queryByTestId("doc-card-edit")).toBeNull();
    expect(utils.queryByTestId("doc-card-note")).toBeNull();
  });

  it("系統說明 is edited once developer mode is on", async () => {
    await api.patchServerSettings({ developerMode: true });
    const utils = await openMcpContext();
    fireEvent.click(utils.getByTestId("boot-doc-entry-mcp_system_instructions"));
    await utils.findByTestId("doc-card-edit");
    saveText(utils, "照原話轉達。");
    fireEvent.click(await utils.findByTestId("doc-card-save-confirm-btn"));
    await utils.findByText("照原話轉達。");
  });
});
