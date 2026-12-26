import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ApiError } from "../api/errors";
import { McpConsentPage } from "./McpConsentPage";

const answer = vi.fn();
vi.mock("../api", () => ({
  api: { answerMcpConsent: (...args: unknown[]) => answer(...args) },
}));

const query = "?state=1";
const asked = {
  clientName: "Claude",
  members: [
    { id: "mira", name: "Mira" },
    { id: "m-1", name: "家庭事務" },
  ],
  redirectHost: "claude.ai",
  redirectUrl: "",
};
const refused = (status: number) => new ApiError(`http ${status}`, status, "", "");

const goTo = vi.fn();
const renderPage = () =>
  render(
    <I18nProvider>
      <McpConsentPage query={query} goTo={goTo} />
    </I18nProvider>,
  );

beforeEach(() => {
  answer.mockReset();
  goTo.mockReset();
});

describe("McpConsentPage", () => {
  it("says which tool, what it can do and where the browser goes", async () => {
    answer.mockResolvedValue(asked);
    renderPage();
    const page = await screen.findByTestId("mcp-consent");
    expect(page.textContent).toBe(
      "允許「Claude」跟你的成員說話？可以做什麼送訊息給成員看成員傳給你的訊息看等你回答的請示卡" +
        "可以跟誰說話Mira家庭事務" +
        "要像講電話一樣來回，就勾選「看成員傳給你的訊息」。這個工具看到的內容會經過它的伺服器，你在它那邊的同一個帳號，在其他裝置也用得到。" +
        "它不能操作任務、回答請示卡，也看不到成員之間的對話。" +
        "按「允許」後會回到 claude.ai。如果不是你剛才開始的連接，請按「不允許」。" +
        "之後可以在「設定 → 整合 → 透過 MCP 連接 OffiCraft」修改或中斷。不允許允許",
    );
    expect(answer.mock.calls).toEqual([[query]]);
    expect(goTo).not.toHaveBeenCalled();
  });

  it("names a tool that gave no name", async () => {
    answer.mockResolvedValue({ ...asked, clientName: "" });
    renderPage();
    expect(
      await screen.findByText("允許「未命名的工具」跟你的成員說話？"),
    ).toBeTruthy();
  });

  it.each([
    ["允許", { decision: "allow", memberIds: ["m-1"], permissions: { canSend: true, canReadMessages: false, canReadCards: false } }, false],
    ["允許", { decision: "allow", memberIds: ["m-1"], permissions: { canSend: true, canReadMessages: true, canReadCards: false } }, true],
    ["不允許", { decision: "deny" }, false],
  ])("%s sends %o and goes back to the tool", async (label, said, read) => {
    answer.mockResolvedValueOnce(asked);
    renderPage();
    const button = await screen.findByRole("button", { name: label });
    expect((screen.getByRole("button", { name: "允許" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("家庭事務"));
    if (read) fireEvent.click(screen.getByLabelText("看成員傳給你的訊息"));
    answer.mockResolvedValueOnce({ ...asked, redirectUrl: "https://claude.ai/cb?x=1" });
    fireEvent.click(button);
    await waitFor(() => expect(goTo).toHaveBeenCalledWith("https://claude.ai/cb?x=1"));
    expect(answer.mock.calls[1]).toEqual([query, said]);
  });

  it.each([
    [400, "這個連接請求不完整或已失效，請回到原本的工具重新連接。"],
  ])("a %i says what to do", async (status, text) => {
    answer.mockRejectedValue(refused(status));
    renderPage();
    expect(await screen.findByText(text)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("another failure can be tried again", async () => {
    answer.mockRejectedValueOnce(refused(500));
    renderPage();
    const retry = await screen.findByRole("button", { name: "再試一次" });
    answer.mockResolvedValue(asked);
    fireEvent.click(retry);
    expect(await screen.findByTestId("mcp-consent")).toBeTruthy();
  });
});
