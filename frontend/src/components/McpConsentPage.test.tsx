import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ApiError } from "../api/errors";
import { McpConsentPage } from "./McpConsentPage";

const answer = vi.fn();
vi.mock("../api", () => ({
  api: { answerMcpConsent: (...args: unknown[]) => answer(...args) },
}));

const request = { memberId: "m-1", endpointId: "claude", query: "?state=1" };
const asked = {
  clientName: "Claude",
  memberName: "家庭事務",
  redirectHost: "claude.ai",
  redirectUrl: "",
};
const refused = (status: number) => new ApiError(`http ${status}`, status, "", "");

const goTo = vi.fn();
const renderPage = () =>
  render(
    <I18nProvider>
      <McpConsentPage request={request} goTo={goTo} />
    </I18nProvider>,
  );

beforeEach(() => {
  answer.mockReset();
  goTo.mockReset();
});

describe("McpConsentPage", () => {
  it("says which tool, which member, what it can do and where the browser goes", async () => {
    answer.mockResolvedValue(asked);
    renderPage();
    const page = await screen.findByTestId("mcp-consent");
    expect(page.textContent).toBe(
      "允許「Claude」送訊息給「家庭事務」？" +
        "它可以：送訊息給這位成員。它不能：讀取資料、操作任務或回請示卡。" +
        "按「允許」後會回到 claude.ai。如果不是你剛才開始的連接，請按「不允許」。" +
        "之後可以在這位成員的「回呼端點」中斷連接。不允許允許",
    );
    expect(answer.mock.calls).toEqual([[request]]);
    expect(goTo).not.toHaveBeenCalled();
  });

  it("names a tool that gave no name", async () => {
    answer.mockResolvedValue({ ...asked, clientName: "" });
    renderPage();
    expect(
      await screen.findByText("允許「未命名的工具」送訊息給「家庭事務」？"),
    ).toBeTruthy();
  });

  it.each([
    ["允許", "allow"],
    ["不允許", "deny"],
  ])("%s sends the answer and goes back to the tool", async (label, decision) => {
    answer.mockResolvedValueOnce(asked);
    renderPage();
    const button = await screen.findByRole("button", { name: label });
    answer.mockResolvedValueOnce({ ...asked, redirectUrl: "https://claude.ai/cb?x=1" });
    fireEvent.click(button);
    await waitFor(() => expect(goTo).toHaveBeenCalledWith("https://claude.ai/cb?x=1"));
    expect(answer.mock.calls[1]).toEqual([request, decision]);
  });

  it.each([
    [404, "這個端點不存在或已停用。請檢查網址，或先啟用端點再連接一次。"],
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
