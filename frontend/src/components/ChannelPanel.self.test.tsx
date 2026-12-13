// The joined list marks this browser's own key; last-used is left out until known.

import { describe, it, expect, vi } from "vitest";
import { act, render, waitFor, within } from "@testing-library/react";

vi.mock("../channel/browserChannel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../channel/browserChannel")>()),
  readChannelRecord: vi.fn(async () => ({ keyId: "ck-self" })),
  browserChannelState: vi.fn(async () => ({
    state: "active", fingerprint: "3f9a1c7e5b2d4a6f8e0c", viaChannel: 9, direct: 0, lastError: null,
  })),
}));

import { I18nProvider } from "../i18n";
import { api } from "../api";
import { ChannelPanel } from "./ChannelPanel";
import { ChannelStatusProvider, resetChannelStatusForTest } from "../hooks/useChannelStatus";
import { readChannelRecord, type ChannelRecord } from "../channel/browserChannel";
import type { ChannelStatusView } from "../types";

describe("ChannelPanel this browser", () => {
  it("marks this browser, shows the server fingerprint once, and hides an unknown last-used and a zero direct count", async () => {
    resetChannelStatusForTest();
    vi.spyOn(api, "getChannelStatus").mockResolvedValue({
      enforce: false,
      serverFingerprint: "3f9a1c7e5b2d4a6f8e0c1b3d5f7a9c2e",
      keys: [
        { keyId: "ck-self", kind: "browser", machineId: null, label: "this one", status: "active",
          fingerprint: "aa", createdTs: 1, lastSeenTs: null },
        { keyId: "ck-other", kind: "browser", machineId: null, label: "phone", status: "active",
          fingerprint: "bb", createdTs: 1, lastSeenTs: 1_700_000_000 },
      ],
      machines: {},
      legacyMemberIds: [],
    });
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    const self = await utils.findByTestId("channel-key-ck-self");
    await waitFor(() => expect(within(self).queryByText("這個瀏覽器")).not.toBeNull());
    expect(self.textContent).not.toContain("最後使用");
    const other = utils.getByTestId("channel-key-ck-other");
    expect(within(other).queryByText("這個瀏覽器")).toBeNull();
    expect(other.textContent).toContain("最後使用");
    const browser = await utils.findByTestId("channel-browser-state");
    expect(browser.textContent).toContain("經加密通道的請求 9");
    expect(browser.textContent).not.toContain("直接送出");
    expect(utils.container.textContent?.split("server 金鑰指紋").length).toBe(2);
  });
});

// The join runs after the login, so the console has already read the joined
// list once by the time this browser's key exists.
describe("ChannelPanel after this browser joins", () => {
  const before: ChannelStatusView = {
    enforce: false,
    serverFingerprint: "3f9a1c7e5b2d4a6f8e0c1b3d5f7a9c2e",
    keys: [
      { keyId: "ck-other", kind: "browser", machineId: null, label: "phone", status: "active",
        fingerprint: "bb", createdTs: 1, lastSeenTs: 1_700_000_000 },
    ],
    machines: {},
    legacyMemberIds: [],
  };
  const after: ChannelStatusView = {
    ...before,
    keys: [
      ...before.keys,
      { keyId: "ck-self", kind: "browser", machineId: null, label: "this one", status: "active",
        fingerprint: "aa", createdTs: 2, lastSeenTs: null },
    ],
  };

  function joinCompletes() {
    vi.mocked(readChannelRecord).mockResolvedValue({ keyId: "ck-self" } as ChannelRecord);
    vi.mocked(api.getChannelStatus).mockResolvedValue(after);
    act(() => {
      window.dispatchEvent(new Event("oc-channel-state"));
    });
  }

  function consoleWith(panelOpen: boolean) {
    return (
      <I18nProvider>
        <ChannelStatusProvider>{panelOpen ? <ChannelPanel /> : null}</ChannelStatusProvider>
      </I18nProvider>
    );
  }

  it("lists and marks this browser when the panel is opened after the join", async () => {
    resetChannelStatusForTest();
    vi.mocked(readChannelRecord).mockResolvedValue(null);
    vi.spyOn(api, "getChannelStatus").mockResolvedValue(before);
    const utils = render(consoleWith(true));
    await utils.findByTestId("channel-key-ck-other");
    utils.rerender(consoleWith(false));

    joinCompletes();
    utils.rerender(consoleWith(true));

    const self = await utils.findByTestId("channel-key-ck-self");
    await waitFor(() => expect(within(self).queryByText("這個瀏覽器")).not.toBeNull());
    expect(utils.getByTestId("channel-state").textContent).toContain("已加入加密通道：2 個瀏覽器");
  });

  it("lists and marks this browser when the join completes while the panel is open", async () => {
    resetChannelStatusForTest();
    vi.mocked(readChannelRecord).mockResolvedValue(null);
    vi.spyOn(api, "getChannelStatus").mockResolvedValue(before);
    const utils = render(consoleWith(true));
    await utils.findByTestId("channel-key-ck-other");

    joinCompletes();

    const self = await utils.findByTestId("channel-key-ck-self");
    await waitFor(() => expect(within(self).queryByText("這個瀏覽器")).not.toBeNull());
  });

  it("reads the list again when the join completes during the first read", async () => {
    resetChannelStatusForTest();
    vi.mocked(readChannelRecord).mockResolvedValue(null);
    let answerFirstRead: (v: ChannelStatusView) => void = () => undefined;
    vi.spyOn(api, "getChannelStatus").mockReturnValueOnce(
      new Promise<ChannelStatusView>((resolve) => {
        answerFirstRead = resolve;
      }),
    );
    const utils = render(consoleWith(true));

    joinCompletes();
    await act(async () => {
      answerFirstRead(before);
    });

    const self = await utils.findByTestId("channel-key-ck-self");
    await waitFor(() => expect(within(self).queryByText("這個瀏覽器")).not.toBeNull());
  });
});
