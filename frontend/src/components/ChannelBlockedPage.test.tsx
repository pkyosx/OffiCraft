import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, fireEvent, waitFor, within } from "@testing-library/react";
import { fakeIndexedDb, type FakeIndexedDb } from "../test/fakeIndexedDb";
import { I18nProvider } from "../i18n";
import { ChannelBlockedPage } from "./ChannelBlockedPage";
import type { ChannelBlockReason } from "../channel/browserChannel";

const reload = vi.fn();
const realLocation = window.location;
let idb: FakeIndexedDb;

beforeEach(() => {
  reload.mockReset();
  idb = fakeIndexedDb({ browser: { keyId: "ck-old", serverFingerprint: "3f9a1c7e5b2d4a6f" } });
  vi.stubGlobal("indexedDB", idb);
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { controller: null, addEventListener: vi.fn() } });
  Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
  Object.defineProperty(window, "location", { configurable: true, value: realLocation });
});

function show(reason: ChannelBlockReason, detail = "") {
  return render(<I18nProvider><ChannelBlockedPage reason={reason} detail={detail} /></I18nProvider>);
}

function card(utils: ReturnType<typeof show>) {
  const el = utils.getByTestId("channel-blocked");
  return {
    lines: [...el.querySelectorAll(".login__card > div")].map((d) => d.textContent),
    buttons: within(el).getAllByRole("button").map((b) => b.textContent),
  };
}

const FORGET_NOTE = "退出後這個瀏覽器改回直接連線；站台只接受加密通道時，它會改為顯示登入頁，用密碼或通行密鑰登入的同時重新加入。";

describe("ChannelBlockedPage", () => {
  it("a browser that has not joined gets the join form, not a console-failed message", () => {
    const utils = show("enforce-not-joined");
    expect(utils.getByRole("form", { name: "登入" })).toBeTruthy();
    expect(utils.getByLabelText("密碼")).toBeTruthy();
    expect(utils.queryByTestId("channel-blocked")).toBeNull();
  });

  it("the station no longer accepts this browser's key: says so and offers joining again, by password or passkey while enforce mode is on", async () => {
    const utils = show("key-removed", "the station refused this browser's key");
    expect(card(utils)).toEqual({
      lines: [
        "主控台沒有載入",
        "站台不再接受這個瀏覽器的加密通道金鑰（例如在 server 主機上重設過），所以主控台沒有載入。按「重新加入」：這個瀏覽器會忘掉舊金鑰並重新整理；登入還沒過期時，它會自己用新的金鑰加入，否則在你登入時加入。站台只接受加密通道時，改用密碼或通行密鑰加入，加入後就直接登入。",
        "原因：the station refused this browser's key",
      ],
      buttons: ["重新加入"],
    });
    fireEvent.click(utils.getByRole("button", { name: "重新加入" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(idb.data)).toEqual({});
  });

  it("under English, the refused-key page says the password or passkey join signs the browser in", () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = show("key-removed");
      expect(card(utils).lines).toEqual([
        "The console did not load",
        "The station no longer accepts this browser's encrypted-channel key (for example, it was reset on the server host), so the console did not load. Press Join again: this browser forgets the old key and reloads; if its sign-in is still valid, it joins again with a new key by itself, otherwise when you sign in. While the station only accepts the encrypted channel, it joins with the password or a passkey instead, which also signs it in.",
      ]);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("the station's key changed: a warning with the remembered fingerprint, and leaving asks first", async () => {
    const utils = show("server-key-changed", "server identity mismatch");
    await waitFor(() => utils.getByText("這個瀏覽器記住的 server 金鑰指紋：3f9a1c7e5b2d4a6f"));
    expect(card(utils)).toEqual({
      lines: [
        "主控台沒有載入",
        "站台出示的金鑰跟這個瀏覽器記住的不一樣。可能有人在你和站台之間攔截連線，也可能是站台的身分金鑰被換掉了。主控台沒有載入，也沒有送出任何資料。不確定原因時不要繼續，先在 server 主機上確認。",
        "這個瀏覽器記住的 server 金鑰指紋：3f9a1c7e5b2d4a6f",
        "原因：server identity mismatch",
        FORGET_NOTE,
      ],
      buttons: ["重新載入", "我確定站台的金鑰換過了，讓這個瀏覽器退出加密通道"],
    });
    fireEvent.click(utils.getByRole("button", { name: "我確定站台的金鑰換過了，讓這個瀏覽器退出加密通道" }));
    const dialog = utils.getByTestId("channel-blocked-leave-confirm");
    expect(within(dialog).getByText(/^退出後，這個瀏覽器下次加入時/).textContent).toBe(
      "退出後，這個瀏覽器下次加入時會信任站台當時出示的金鑰。只有在你確定站台的身分金鑰真的換過時才這麼做；如果是有人攔截連線，退出後的登入會以明文經過他。",
    );
    expect(Object.keys(Object.fromEntries(idb.data))).toEqual(["browser"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "讓這個瀏覽器退出加密通道" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(idb.data)).toEqual({});
  });

  it.each([
    ["unreachable", "這個瀏覽器已加入加密通道，但現在連不上站台的加密通道。為了不以明文送出任何資料，主控台沒有載入。通常是網路或站台暫時中斷，稍後按「重新載入」再試。"],
    ["layer-failed", "這個瀏覽器已加入加密通道，但負責加密的程式沒有啟動，或讀不到這個瀏覽器存的加入紀錄。為了不以明文送出任何資料，主控台沒有載入。"],
    ["no-control", "這個瀏覽器已加入加密通道，但負責加密的背景程式沒有接管這個頁面。為了不以明文送出任何資料，主控台沒有載入。"],
  ] as const)("%s: reload first, leaving second and only after asking", async (reason, body) => {
    const utils = show(reason);
    expect(card(utils)).toEqual({
      lines: ["主控台沒有載入", body, FORGET_NOTE],
      buttons: ["重新載入", "讓這個瀏覽器退出加密通道"],
    });
    fireEvent.click(utils.getByRole("button", { name: "讓這個瀏覽器退出加密通道" }));
    const dialog = utils.getByTestId("channel-blocked-leave-confirm");
    expect(within(dialog).getByText(/^退出後，站台沒有強制加密時/).textContent).toBe(
      "退出後，站台沒有強制加密時，之後的登入與資料都不經加密通道送出；站台只接受加密通道時，會改為顯示登入頁，用密碼或通行密鑰登入的同時重新加入。加密通道用不了，也可能是有人刻意切斷連線，好讓你改用不經加密通道的連線；不確定原因時，先按「重新載入」再試，或在 server 主機上確認。",
    );
    expect(within(dialog).getAllByRole("button").map((b) => b.textContent)).toEqual(["取消", "讓這個瀏覽器退出加密通道"]);
    expect(Object.keys(Object.fromEntries(idb.data))).toEqual(["browser"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(utils.queryByTestId("channel-blocked-leave-confirm")).toBe(null);
    fireEvent.click(utils.getByRole("button", { name: "讓這個瀏覽器退出加密通道" }));
    fireEvent.click(within(utils.getByTestId("channel-blocked-leave-confirm")).getByRole("button", { name: "讓這個瀏覽器退出加密通道" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(Object.fromEntries(idb.data)).toEqual({});
  });
});
