import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, fireEvent, waitFor, within } from "@testing-library/react";

const calls: string[] = [];
vi.mock("../channel/browserChannel", () => ({
  CHANNEL_STATE_EVENT: "oc-channel-state",
  browserChannelState: vi.fn(async () => ({
    state: "active", fingerprint: "3f9a1c7e5b2d4a6f8e0c", viaChannel: 12, direct: 0, lastError: null,
  })),
  readChannelRecord: vi.fn(async () => ({ keyId: "ck-self" })),
  forgetThisBrowser: vi.fn(async () => {
    calls.push("forget");
  }),
}));

import { I18nProvider } from "../i18n";
import { api } from "../api";
import { ApiError } from "../api/errors";
import { BrowserChannelState } from "./BrowserChannelState";

const reload = vi.fn();

beforeEach(() => {
  calls.length = 0;
  reload.mockReset();
  vi.restoreAllMocks();
  Object.defineProperty(window, "location", { configurable: true, value: { ...window.location, reload } });
});

function renderIt(enforce: boolean) {
  return render(<I18nProvider><BrowserChannelState enforce={enforce} /></I18nProvider>);
}

describe("BrowserChannelState leave", () => {
  it("asks first, then revokes this browser's key on the server before forgetting it locally", async () => {
    const remove = vi.spyOn(api, "removeChannelKey").mockImplementation(async (id) => {
      calls.push(`remove:${id}`);
      return {} as never;
    });
    const utils = renderIt(true);
    fireEvent.click(await utils.findByTestId("channel-browser-forget"));
    expect(remove).not.toHaveBeenCalled();
    const dialog = utils.getByTestId("channel-browser-forget-confirm");
    expect(dialog.textContent).toContain("強制模式開著");
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(calls).toEqual(["remove:ck-self", "forget"]);
  });

  it("cancel does nothing; with enforce off the text does not mention a lockout", async () => {
    const remove = vi.spyOn(api, "removeChannelKey");
    const utils = renderIt(false);
    fireEvent.click(await utils.findByTestId("channel-browser-forget"));
    const dialog = utils.getByTestId("channel-browser-forget-confirm");
    expect(dialog.textContent).not.toContain("強制模式");
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(utils.queryByTestId("channel-browser-forget-confirm")).toBeNull();
    expect(remove).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("keeps the local record when the server refuses, but treats an already-gone key as removed", async () => {
    vi.spyOn(api, "removeChannelKey").mockRejectedValueOnce(new ApiError("http 500", 500, "internal_error", "boom"));
    const utils = renderIt(false);
    fireEvent.click(await utils.findByTestId("channel-browser-forget"));
    fireEvent.click(within(utils.getByTestId("channel-browser-forget-confirm")).getByRole("button", { name: "移除" }));
    await waitFor(() => utils.getByText("boom"));
    expect(calls).toEqual([]);

    vi.mocked(api.removeChannelKey).mockRejectedValueOnce(new ApiError("http 404", 404, "not_found", "gone"));
    fireEvent.click(within(utils.getByTestId("channel-browser-forget-confirm")).getByRole("button", { name: "移除" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(calls).toEqual(["forget"]);
  });
});
