import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor, within } from "@testing-library/react";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";

const { browserChannelState } = vi.hoisted(() => ({ browserChannelState: vi.fn() }));
vi.mock("../channel/browserChannel", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../channel/browserChannel")>()),
  browserChannelState,
}));

import { I18nProvider } from "../i18n";
import { api } from "../api";
import { ApiError } from "../api/errors";
import { BrowserChannelState } from "./BrowserChannelState";

const reload = vi.fn();
const realLocation = window.location;
let idb: FakeIndexedDb;

beforeEach(() => {
  reload.mockReset();
  vi.restoreAllMocks();
  browserChannelState.mockResolvedValue({
    state: "active", fingerprint: "3f9a1c7e5b2d4a6f8e0c", viaChannel: 12, lastError: null,
  });
  idb = fakeIndexedDb({ browser: { keyId: "ck-self" } });
  vi.stubGlobal("indexedDB", idb);
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: { controller: null, addEventListener: vi.fn() },
  });
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

function renderIt(enforce: boolean) {
  return render(<I18nProvider><BrowserChannelState enforce={enforce} /></I18nProvider>);
}

async function openConfirm(utils: ReturnType<typeof renderIt>) {
  fireEvent.click(await utils.findByTestId("channel-browser-forget"));
  return utils.getByTestId("channel-browser-forget-confirm");
}

describe("BrowserChannelState status line", () => {
  it.each([
    [{ state: "active", fingerprint: "f", viaChannel: 12, lastError: null },
      "這個瀏覽器: 加密通道使用中經加密通道的請求 12" +
      "從瀏覽器上次啟動主控台的背景程式起算。計數只存在這個背景程式的記憶體裡，所以瀏覽器每次重新啟動這個背景程式，計數就從 0 重新開始：例如它閒置一段時間之後、瀏覽器整個重開之後，或換上新版的背景程式之後。" +
      "這個瀏覽器加入前送出的請求，包括登入和當時開啟的即時連線，都是直接送出、沒有經過加密通道。瀏覽器數不到這些請求，所以不顯示數量。" +
      "讓這個瀏覽器退出加密通道"],
    [{ state: "failed", fingerprint: "f", detail: "dial failed" }, "這個瀏覽器: 已加入，但加密通道無法使用dial failed讓這個瀏覽器退出加密通道"],
    [{ state: "not-joined", reason: "waiting", detail: "" }, "這個瀏覽器: 尚未加入加密通道登入後會自動加入"],
    [{ state: "not-joined", reason: "unsupported", detail: "" }, "這個瀏覽器: 這個瀏覽器不支援加密通道"],
    [{ state: "not-joined", reason: "key-store", detail: "DataCloneError" }, "這個瀏覽器: 尚未加入加密通道這個瀏覽器無法儲存加密通道的金鑰，所以無法加入。技術細節：DataCloneError"],
  ])("%o", async (state, text) => {
    browserChannelState.mockResolvedValue(state);
    const utils = renderIt(false);
    await waitFor(() => utils.getByTestId("channel-browser-state"));
    expect(utils.getByTestId("channel-browser-state").textContent).toBe(text);
  });

  it("under English, an active browser shows what the count covers and that requests before the join are not counted", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = renderIt(false);
      await waitFor(() => utils.getByTestId("channel-browser-state"));
      expect([...utils.getByTestId("channel-browser-state").children].map((el) => el.textContent)).toEqual([
        "This browser: Encrypted channel active",
        "Requests through the channel 12",
        "Counted since the browser last started the console's background worker. The count is kept only in that worker's memory, so it starts again from 0 whenever the browser starts the worker again: for example after the worker has been idle for a while, after the browser itself restarts, or after a new version of the worker is installed.",
        "Requests this browser sent before it joined, including signing in and the live connection opened at that time, went directly, without the encrypted channel. The browser cannot count them, so no number is shown.",
        "Remove this browser from the encrypted channel",
      ]);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });
});

describe("BrowserChannelState leave", () => {
  it("asks first, then removes this browser's key on the server before forgetting it locally", async () => {
    const calls: string[] = [];
    vi.spyOn(api, "removeChannelKey").mockImplementation(async (id) => {
      calls.push(`remove:${id}; record kept: ${idb.data.has("browser")}`);
      return {} as never;
    });
    const utils = renderIt(true);
    const dialog = await openConfirm(utils);
    expect(within(dialog).getByText("讓這個瀏覽器退出加密通道？").nextSibling?.textContent).toBe(
      "server 上這個瀏覽器的金鑰會被移除。強制模式開著，所以這個瀏覽器要再打開主控台，必須用密碼加入，並由已加入的裝置核准。",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(calls).toEqual(["remove:ck-self; record kept: true"]);
    expect([...idb.data.keys()]).toEqual([]);
  });

  it("with enforce off the text says it is not signed out and joins again right away; cancel closes it", async () => {
    const utils = renderIt(false);
    const dialog = await openConfirm(utils);
    expect(within(dialog).getByText("讓這個瀏覽器退出加密通道？").nextSibling?.textContent).toBe(
      "server 上這個瀏覽器的金鑰會被移除。這不會讓這個瀏覽器登出：它會重新整理，只要登入還沒過期，就立刻用新的金鑰重新加入；登入過期時，它改用直接連線，等你登入時再加入。",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(utils.queryByTestId("channel-browser-forget-confirm")).toBeNull();
    expect([...idb.data.keys()]).toEqual(["browser"]);
  });

  it("under English, with enforce off the text says it is not signed out and joins again right away", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = renderIt(false);
      const dialog = await openConfirm(utils);
      expect(within(dialog).getByText("Remove this browser from the encrypted channel?").nextSibling?.textContent).toBe(
        "Its key is removed on the server. This does not sign this browser out: it reloads and, as long as its sign-in is still valid, joins again right away with a new key; otherwise it connects directly until you sign in, and joins then.",
      );
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("keeps the local record when the server refuses, but treats an already-gone key as removed", async () => {
    vi.spyOn(api, "removeChannelKey").mockRejectedValueOnce(new ApiError("http 500", 500, "internal_error", "boom"));
    const utils = renderIt(false);
    fireEvent.click(within(await openConfirm(utils)).getByRole("button", { name: "移除" }));
    await waitFor(() => utils.getByText("boom"));
    expect([...idb.data.keys()]).toEqual(["browser"]);

    vi.mocked(api.removeChannelKey).mockRejectedValueOnce(new ApiError("http 404", 404, "not_found", "gone"));
    fireEvent.click(within(utils.getByTestId("channel-browser-forget-confirm")).getByRole("button", { name: "移除" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect([...idb.data.keys()]).toEqual([]);
  });

  it("a refusal from the channel itself is told in the console's words, the worker's as detail", async () => {
    vi.spyOn(api, "removeChannelKey").mockRejectedValueOnce(
      new ApiError("http 502", 502, "channel_unavailable", "encrypted channel failed; nothing was sent unencrypted: dial timeout"),
    );
    const utils = renderIt(false);
    fireEvent.click(within(await openConfirm(utils)).getByRole("button", { name: "移除" }));
    await waitFor(() =>
      utils.getByText("加密通道連不上，這個請求沒有送出。技術細節：encrypted channel failed; nothing was sent unencrypted: dial timeout"),
    );
  });
});
