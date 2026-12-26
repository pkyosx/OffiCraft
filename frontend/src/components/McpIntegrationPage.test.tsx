import { beforeEach, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import type { McpConnection } from "../api/adapter";
import { SettingsPage } from "./SettingsPage";

const tool: McpConnection = {
  id: "mc-1",
  clientName: "Claude",
  permissions: { canSend: true, canReadMessages: false, canReadCards: false },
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

it("turns one permission on and shows what was saved", async () => {
  const update = vi.spyOn(api, "updateMcpConnection").mockResolvedValue({
    ...tool,
    permissions: { ...tool.permissions, canReadMessages: true },
  });
  const row = await openPage();
  const box = row.getByLabelText("看成員傳給你的訊息") as HTMLInputElement;
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  await waitFor(() => expect(box.checked).toBe(true));
  expect(update.mock.calls).toEqual([["mc-1", { canReadMessages: true }]]);
});

it("takes a member away", async () => {
  const update = vi.spyOn(api, "updateMcpConnection").mockResolvedValue({ ...tool, members: [] });
  const row = await openPage();
  const mira = (await row.findByLabelText("Mira")) as HTMLInputElement;
  fireEvent.click(mira);
  await waitFor(() => expect(mira.checked).toBe(false));
  expect(update.mock.calls).toEqual([["mc-1", { memberIds: [] }]]);
});

it("a change that was not saved says so and stays as it was", async () => {
  vi.spyOn(api, "updateMcpConnection").mockRejectedValue(new Error("x"));
  const row = await openPage();
  fireEvent.click(row.getByLabelText("看等你回答的請示卡"));
  expect(await screen.findByText("沒有存好，請再試一次。")).toBeTruthy();
  expect((row.getByLabelText("看等你回答的請示卡") as HTMLInputElement).checked).toBe(false);
});

it("disconnects a tool", async () => {
  const off = vi.spyOn(api, "disconnectMcpTool").mockResolvedValue([]);
  const row = await openPage();
  fireEvent.click(row.getByRole("button", { name: "中斷連接" }));
  expect(await screen.findByText("還沒有連接的工具。")).toBeTruthy();
  expect(off.mock.calls).toEqual([["mc-1"]]);
});
