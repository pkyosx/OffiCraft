import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import type { McpConnection } from "../api/adapter";
import { SettingsPage } from "./SettingsPage";

const tool: McpConnection = {
  id: "mc-1",
  clientName: "Claude",
  canRead: false,
  canWrite: true,
  allMembers: true,
  allOutsource: false,
  members: [{ id: "mira", name: "Mira" }],
  createdTs: 1,
  lastUsedTs: 0,
};

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(api, "listMcpConnections").mockResolvedValue([tool]);
});

async function openPage() {
  render(
    <I18nProvider>
      <SettingsPage />
    </I18nProvider>,
  );
  fireEvent.click(screen.getByTestId("settings-mcp-entry"));
  return within(await screen.findByTestId("ai-tool-mc-1"));
}

const checked = (box: HTMLElement) => (box as HTMLInputElement).checked;

it("shows what the tool may do and with whom", async () => {
  const row = await openPage();
  const groups = row.getAllByRole("group").map((g) => g.textContent);
  expect(groups).toEqual([
    "權限讀取你和成員的對話、等你回答的請示卡、成員負責的任務與進度寫入送訊息給成員、替你回答請示卡",
    "成員全部包含外包和之後新加入的成員自己挑",
  ]);
  expect(checked(row.getByRole("checkbox", { name: /^讀取/ }))).toBe(false);
  expect(checked(row.getByRole("checkbox", { name: /^寫入/ }))).toBe(true);
  expect(checked(row.getByRole("radio", { name: /^全部/ }))).toBe(true);
  expect(row.getByText("改完馬上生效，不用重新連接。")).toBeTruthy();
});

it.each([
  [/^讀取/, { canRead: true }],
  [/^寫入/, { canWrite: false }],
])("the permission %s is saved on its own", async (name, change) => {
  const update = vi.spyOn(api, "updateMcpConnection").mockResolvedValue({ ...tool, ...change });
  const row = await openPage();
  const box = row.getByRole("checkbox", { name });
  const before = checked(box);
  fireEvent.click(box);
  await waitFor(() => expect(checked(box)).toBe(!before));
  expect(update.mock.calls).toEqual([["mc-1", change]]);
});

it("自己挑 shows the staff with the earlier picks, and one box for all outsource members", async () => {
  const update = vi.spyOn(api, "updateMcpConnection").mockResolvedValueOnce({ ...tool, allMembers: false });
  const roster = await api.listMembers();
  vi.spyOn(api, "listMembers").mockResolvedValue([
    ...roster,
    { ...roster.find((m) => m.id === "mira")!, id: "ow-1", name: "O-7", kind: "outsource" },
  ]);
  const row = await openPage();
  fireEvent.click(row.getByRole("radio", { name: "自己挑" }));
  const mira = await row.findByRole("checkbox", { name: "Mira" });
  expect(checked(mira)).toBe(true);
  expect(row.queryByRole("checkbox", { name: /O-7/ })).toBeNull();
  const outsource = row.getByRole("checkbox", { name: /^所有外包/ });
  expect(checked(outsource)).toBe(false);

  update.mockResolvedValueOnce({ ...tool, allMembers: false, allOutsource: true });
  fireEvent.click(outsource);
  await waitFor(() => expect(checked(outsource)).toBe(true));

  update.mockResolvedValueOnce({ ...tool, allMembers: false, allOutsource: true, members: [] });
  fireEvent.click(mira);
  await waitFor(() => expect(checked(mira)).toBe(false));

  update.mockResolvedValueOnce(tool);
  fireEvent.click(row.getByRole("radio", { name: /^全部/ }));
  await waitFor(() => expect(row.queryByRole("checkbox", { name: "Mira" })).toBeNull());
  expect(update.mock.calls).toEqual([
    ["mc-1", { allMembers: false }],
    ["mc-1", { allOutsource: true }],
    ["mc-1", { memberIds: [] }],
    ["mc-1", { allMembers: true }],
  ]);
});

it("a change that was not saved says so and stays as it was", async () => {
  vi.spyOn(api, "updateMcpConnection").mockRejectedValue(new Error("x"));
  const row = await openPage();
  fireEvent.click(row.getByRole("checkbox", { name: /^讀取/ }));
  expect(await screen.findByText("沒有存好，請再試一次。")).toBeTruthy();
  expect(checked(row.getByRole("checkbox", { name: /^讀取/ }))).toBe(false);
});

it("disconnects a tool", async () => {
  const off = vi.spyOn(api, "disconnectMcpTool").mockResolvedValue([]);
  const row = await openPage();
  fireEvent.click(row.getByRole("button", { name: "中斷連接" }));
  expect(await screen.findByText("還沒有連接的工具。")).toBeTruthy();
  expect(off.mock.calls).toEqual([["mc-1"]]);
});
