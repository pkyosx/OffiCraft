import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import type { McpConnection, McpConnectionChange } from "../api/adapter";
import type { MfaStateView } from "../types";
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
  readable: ["chat", "tasks"],
  writable: ["chat", "reply_cards"],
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

const on = (el: HTMLElement) => (el as HTMLInputElement).checked;

it("gives the URL to copy, with how to use it behind the ⓘ", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  await openPage();
  const url = `${window.location.origin}/mcp`;
  expect(screen.getByText(url).closest(".param-card")?.textContent).toBe(`${url}複製網址`);
  fireEvent.click(screen.getByRole("img", { name: "關於 連接網址" }));
  expect(screen.getByRole("tooltip").textContent).toBe(
    "加到支援 MCP 的 AI 工具，登入方式選 OAuth，再到 OffiCraft 的頁面按「允許」。網址不含鑰匙。",
  );
  fireEvent.click(screen.getByRole("button", { name: "複製網址" }));
  expect(await screen.findByRole("button", { name: "已複製" })).toBeTruthy();
  expect(writeText.mock.calls).toEqual([[url]]);
  vi.unstubAllGlobals();
});

it.each<[string, () => Promise<MfaStateView>, string]>([
  ["on", async () => ({ offered: true, enrolled: true }), ""],
  ["off", async () => ({ offered: false, enrolled: false }), "公開前請先開啟兩步驟驗證。"],
  ["unknown", () => Promise.reject(new Error("offline")), "公開前請先開啟兩步驟驗證。"],
])("says under the URL that it has to be public, with two-factor %s", async (_state, read, reminder) => {
  vi.spyOn(api, "getMfaState").mockImplementation(read);
  await openPage();
  const card = screen.getByText(`${window.location.origin}/mcp`).closest(".param-card");
  await waitFor(() =>
    expect(card?.nextElementSibling?.textContent).toBe(
      `Claude 等雲端 AI 工具要用公開的網址才連得到。Tailscale Serve 不行，請改用 Tailscale Funnel 或 cloudflared。${reminder}`,
    ),
  );
});

it("says what reading and writing cover, in the same words, and whether each is on", async () => {
  const card = await openPage();
  const boxes = card.getAllByRole("checkbox");
  expect(boxes.map((b) => [b.closest("label")?.textContent, on(b)])).toEqual([
    ["讀取對話、任務進度", false],
    ["寫入對話、請示卡", true],
  ]);
});

it.each<[RegExp, McpConnectionChange]>([
  [/^讀取/, { canRead: true }],
  [/^寫入/, { canWrite: false }],
])("%s is saved on its own", async (name, change) => {
  const update = vi.spyOn(api, "updateMcpConnection").mockResolvedValue({ ...tool, ...change } as McpConnection);
  const card = await openPage();
  const box = card.getByRole("checkbox", { name });
  const before = on(box);
  fireEvent.click(box);
  await waitFor(() => expect(on(box)).toBe(!before));
  expect(update.mock.calls).toEqual([["mc-1", change]]);
});

it.each<[string, Partial<McpConnection>, string]>([
  ["everyone", {}, "全部成員，包含之後加入的"],
  ["picked members", { allMembers: false, allOutsource: true }, "Mira、所有外包"],
  ["nobody", { allMembers: false, members: [] }, "沒有選成員"],
])("names who it may talk to: %s", async (_name, access, who) => {
  vi.spyOn(api, "listMcpConnections").mockResolvedValue([{ ...tool, ...access }]);
  const card = await openPage();
  expect(card.getByTestId("mcp-members-mc-1").textContent).toBe(who);
});

it.each<[string, Partial<McpConnection>, string, McpConnectionChange]>([
  ["a member while all are on: only that one", {}, "Kip", { allMembers: false, allOutsource: false, memberIds: ["kip"] }],
  ["outsource while all are on: only those", {}, "所有外包", { allMembers: false, allOutsource: true, memberIds: [] }],
  ["all off: back to the earlier picks", {}, "全部成員，包含之後加入的", { allMembers: false }],
  ["all on", { allMembers: false }, "全部成員，包含之後加入的", { allMembers: true }],
  ["one more member", { allMembers: false }, "Kip", { allOutsource: false, memberIds: ["mira", "kip"] }],
  ["the last member off: nobody", { allMembers: false }, "Mira", { allOutsource: false, memberIds: [] }],
])("choosing members, %s", async (_name, access, option, change) => {
  const mira = (await api.listMembers()).find((m) => m.id === "mira")!;
  vi.spyOn(api, "listMembers").mockResolvedValue([
    mira,
    { ...mira, id: "kip", name: "Kip" },
    { ...mira, id: "ow-1", name: "O-7", kind: "outsource" },
  ]);
  vi.spyOn(api, "listMcpConnections").mockResolvedValue([{ ...tool, ...access }]);
  const update = vi.spyOn(api, "updateMcpConnection").mockResolvedValue(tool);
  const card = await openPage();
  fireEvent.click(await card.findByTestId("mcp-members-mc-1"));
  const list = within(await card.findByRole("group", { name: "可以跟誰說話" }));
  await list.findByText("Kip");
  expect(list.getAllByRole("checkbox").map((c) => c.closest("label")?.textContent)).toEqual([
    "全部成員，包含之後加入的", "Mira", "Kip", "所有外包",
  ]);
  fireEvent.click(list.getByRole("checkbox", { name: option }));
  await waitFor(() => expect(update.mock.calls).toEqual([["mc-1", change]]));
});

it("a change that was not saved says so and stays as it was", async () => {
  vi.spyOn(api, "updateMcpConnection").mockRejectedValue(new Error("x"));
  const card = await openPage();
  fireEvent.click(card.getByRole("checkbox", { name: /^讀取/ }));
  expect(await screen.findByText("沒有存好，請再試一次。")).toBeTruthy();
  expect(on(card.getByRole("checkbox", { name: /^讀取/ }))).toBe(false);
});

it("renames one connection and leaves another of the same name alone", async () => {
  vi.spyOn(api, "listMcpConnections").mockResolvedValue([tool, { ...tool, id: "mc-2" }]);
  const update = vi.spyOn(api, "updateMcpConnection").mockResolvedValue({ ...tool, clientName: "Seth 的 Claude" });
  const card = await openPage();
  fireEvent.click(card.getByRole("button", { name: "改名" }));
  expect((card.getByRole("textbox", { name: "改名" }) as HTMLInputElement).maxLength).toBe(60);
  fireEvent.change(card.getByRole("textbox", { name: "改名" }), { target: { value: " Seth 的 Claude " } });
  fireEvent.mouseDown(card.getByRole("button", { name: "套用" }));
  expect(await card.findByText("Seth 的 Claude")).toBeTruthy();
  expect(update.mock.calls).toEqual([["mc-1", { clientName: "Seth 的 Claude" }]]);
  expect(within(screen.getByTestId("ai-tool-mc-2")).getByText("Claude")).toBeTruthy();
});

it("two names saved at the same time both stay", async () => {
  vi.spyOn(api, "listMcpConnections").mockResolvedValue([tool, { ...tool, id: "mc-2" }]);
  const answer: Record<string, () => void> = {};
  vi.spyOn(api, "updateMcpConnection").mockImplementation(
    (id, change) => new Promise((done) => (answer[id] = () => done({ ...tool, ...change, id } as McpConnection))),
  );
  await openPage();
  for (const [id, name] of [["mc-1", "One"], ["mc-2", "Two"]]) {
    const card = within(screen.getByTestId(`ai-tool-${id}`));
    fireEvent.click(card.getByRole("button", { name: "改名" }));
    fireEvent.change(card.getByRole("textbox", { name: "改名" }), { target: { value: name } });
    fireEvent.mouseDown(card.getByRole("button", { name: "套用" }));
  }
  answer["mc-1"]();
  expect(await screen.findByText("One")).toBeTruthy();
  answer["mc-2"]();
  expect(await screen.findByText("Two")).toBeTruthy();
  expect(screen.getByText("One")).toBeTruthy();
});

it("a name that was not saved says so and keeps what was typed", async () => {
  vi.spyOn(api, "updateMcpConnection").mockRejectedValue(new Error("x"));
  const card = await openPage();
  fireEvent.click(card.getByRole("button", { name: "改名" }));
  fireEvent.change(card.getByRole("textbox", { name: "改名" }), { target: { value: "Seth" } });
  fireEvent.mouseDown(card.getByRole("button", { name: "套用" }));
  expect(await screen.findByText("沒有存好，請再試一次。")).toBeTruthy();
  expect((card.getByRole("textbox", { name: "改名" }) as HTMLInputElement).value).toBe("Seth");
});

it("a tool that gave no name can be named", async () => {
  vi.spyOn(api, "listMcpConnections").mockResolvedValue([{ ...tool, clientName: "" }]);
  const card = await openPage();
  expect(card.getByText("未命名的工具")).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "改名" }));
  expect((card.getByRole("textbox", { name: "改名" }) as HTMLInputElement).value).toBe("");
});

it("shows when it was connected and last used", async () => {
  const at = (hour: number) => new Date(2020, 0, 2, hour, 5).getTime() / 1000;
  vi.spyOn(api, "listMcpConnections").mockResolvedValue([{ ...tool, createdTs: at(9), lastUsedTs: at(10) }]);
  const card = await openPage();
  expect(card.getByText("連接於 2020/1/2 09:05")).toBeTruthy();
  expect(card.getByText("上次使用 2020/1/2 10:05")).toBeTruthy();
});

it("disconnects a tool", async () => {
  const off = vi.spyOn(api, "disconnectMcpTool").mockResolvedValue([]);
  const row = await openPage();
  fireEvent.click(row.getByRole("button", { name: "中斷連接" }));
  expect(await screen.findByText("還沒有連接的工具。")).toBeTruthy();
  expect(off.mock.calls).toEqual([["mc-1"]]);
});
