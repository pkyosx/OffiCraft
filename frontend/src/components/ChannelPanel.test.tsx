// 帳號安全 › 加密通道 and the yellow/red marks, against a stubbed adapter.

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { render, fireEvent, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import type { ChannelStatusView, Member } from "../types";
import { ChannelPanel } from "./ChannelPanel";
import { ChannelMachineMark } from "./ChannelMarks";
import { PresenceBadge } from "./PresenceBadge";
import { OutsourceTaskLine } from "./OutsourcePanel";
import { OutsourceSessionRow } from "./MonitorPage";
import type { OutsourceWorkerView } from "../api/adapter";
import { ChannelStatusProvider, resetChannelStatusForTest } from "../hooks/useChannelStatus";

const STATUS: ChannelStatusView = {
  enforce: false,
  serverFingerprint: "3f9a1c7e5b2d4a6f8e0c1b3d5f7a9c2e",
  keys: [
    { keyId: "ck-1", kind: "browser", machineId: null, label: "Eva laptop", status: "active",
      fingerprint: "aa", createdTs: 1, lastSeenTs: null },
    { keyId: "ck-2", kind: "browser", machineId: null, label: "old phone", status: "revoked",
      fingerprint: "bb", createdTs: 1, lastSeenTs: null },
  ],
  machines: { "m-joined": "joined", "m-new": "not_joined", "m-dup": "conflict" },
  legacyMemberIds: ["a-legacy"],
};

beforeEach(() => {
  resetChannelStatusForTest();
  vi.restoreAllMocks();
  vi.spyOn(api, "getChannelStatus").mockResolvedValue(structuredClone(STATUS));
});

describe("ChannelPanel", () => {
  it("lists live devices and confirms with the yellow list", async () => {
    const enable = vi.spyOn(api, "enableChannelEnforce").mockResolvedValue();
    vi.mocked(api.getChannelStatus).mockResolvedValue({
      ...structuredClone(STATUS),
      keys: [
        ...structuredClone(STATUS.keys),
        { keyId: "ck-mj", kind: "machine", machineId: "m-joined", label: "box", status: "active",
          fingerprint: "cc", createdTs: 1, lastSeenTs: null },
      ],
    });
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-state"));
    expect(utils.getByTestId("channel-state").textContent).toContain("已加入加密通道：1 台機器、1 個瀏覽器");
    expect(utils.getByTestId("channel-state").textContent).toContain("舊的直接連線仍可使用");
    expect(utils.queryByTestId("channel-key-ck-1")).not.toBeNull();
    expect(utils.queryByTestId("channel-key-ck-2")).toBeNull();
    const on = utils.getByTestId("channel-enforce-on");
    expect(on.className).toContain("profile-dd__submit--danger");
    expect(utils.queryByText("關閉強制模式")).toBeNull();

    fireEvent.click(on);
    const dialog = utils.getByTestId("channel-enforce-confirm");
    const yellow = within(dialog).getByTestId("channel-enforce-confirm-yellow");
    expect(Array.from(yellow.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "機器 · m-new", "機器 · m-dup", "a-legacy",
    ]);
    expect(Array.from(within(dialog).getByTestId("channel-enforce-confirm-consequences").querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "所有舊的登入憑證立刻失效，包括外洩過的。已加入機器上的成員會經加密通道重新取得，期間短暫重新連線。",
      "其他已加入的瀏覽器仍在加密通道內，但要重新登入；這個瀏覽器會保持登入。",
      "分享連結不受影響，繼續可用。",
      "舊的安裝指令停用。新機器要用新的安裝指令。",
      "還沒加入的機器（例如關機中的）開機後會連不上，要用安裝指令重新安裝。",
      "還在走舊連線的成員會被切斷，server 會發訊息請特助把他們重新啟動。",
      "建議：開啟後在這個瀏覽器重設密碼與兩步驟驗證。",
      "建議：清除推播訂閱，再重新開啟。",
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "開啟" }));
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
  });

  it("the confirmation lists the machines without a live key, not a red machine that still has its own", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({
      ...structuredClone(STATUS),
      keys: [
        ...structuredClone(STATUS.keys),
        { keyId: "ck-mj", kind: "machine", machineId: "m-joined", label: "box", status: "active",
          fingerprint: "cc", createdTs: 1, lastSeenTs: null },
        { keyId: "ck-md", kind: "machine", machineId: "m-dup", label: "dup", status: "active",
          fingerprint: "dd", createdTs: 1, lastSeenTs: null },
        { keyId: "ck-mg", kind: "machine", machineId: "m-gone", label: "gone", status: "revoked",
          fingerprint: "ee", createdTs: 1, lastSeenTs: null },
      ],
      machines: { "m-joined": "joined", "m-new": "not_joined", "m-dup": "conflict", "m-lost": "conflict", "m-gone": "key_removed" },
    });
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    fireEvent.click(await utils.findByTestId("channel-enforce-on"));
    const dialog = utils.getByTestId("channel-enforce-confirm");
    const list = within(dialog).getByTestId("channel-enforce-confirm-yellow");
    expect(list.previousElementSibling?.textContent).toBe("還沒加入的機器，以及還在舊連線上的成員（開啟後會連不上）：");
    expect(Array.from(list.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "機器 · m-new", "機器 · m-lost", "機器 · m-gone", "a-legacy",
    ]);
  });

  it("under English, the confirmation names who will be cut off", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
      fireEvent.click(await utils.findByTestId("channel-enforce-on"));
      const list = within(utils.getByTestId("channel-enforce-confirm")).getByTestId("channel-enforce-confirm-yellow");
      expect(list.previousElementSibling?.textContent).toBe(
        "Machines that have not joined and members still on the old connection (they will be cut off):",
      );
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("under English, the confirmation says what happens in English", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
      fireEvent.click(await utils.findByTestId("channel-enforce-on"));
      const dialog = utils.getByTestId("channel-enforce-confirm");
      expect(Array.from(within(dialog).getByTestId("channel-enforce-confirm-consequences").querySelectorAll("li")).map((li) => li.textContent)).toEqual([
        "Every old sign-in credential stops working at once, including leaked ones. Members on joined machines get new ones through the channel and reconnect briefly.",
        "Other browsers that already joined stay joined but will have to sign in again; this browser stays signed in.",
        "Share links keep working.",
        "The old install command stops working. New machines use the new install command.",
        "A machine that has not joined (for example one that is switched off) cannot connect afterwards; reinstall it with the install command.",
        "Members still on the old connection are cut off, and the server sends the assistant a message asking it to start them again.",
        "Recommended: afterwards, reset your password and two-step verification from this browser.",
        "Recommended: clear push subscriptions and turn them on again.",
      ]);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });
});

describe("channel marks", () => {
  const member = { id: "a-legacy", machine: "m-joined", desiredMachineId: "m-joined", role: "dev", roleName: "Dev" } as Member;
  const worker = { id: "ow-legacy", codename: "O-7", model: "", effort: "", taskId: "t-1", desiredMachineId: "m-new" } as OutsourceWorkerView;
  const memberOnRemoved = { id: "a-gone", machine: "m-gone", desiredMachineId: "m-gone", role: "dev", roleName: "Dev" } as Member;
  const statusWithWorker: ChannelStatusView = {
    ...structuredClone(STATUS),
    machines: { ...STATUS.machines, "m-gone": "key_removed" },
    legacyMemberIds: ["a-legacy", "ow-legacy", "a-gone"],
  };

  function marks(utils: ReturnType<typeof render>) {
    return utils
      .getAllByRole("img")
      .filter((el) => el.getAttribute("data-testid")?.startsWith("channel-"))
      .map((el) => [el.getAttribute("data-testid"), el.getAttribute("aria-label")]);
  }

  it("yellow on a staff member and an outsource worker (outsource panel and monitor row) still on the old connection, yellow/red/neutral on machines", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue(statusWithWorker);
    const cells = { member: "O-7", machine: "", account: "", model: "", context: null, estCost: null };
    const utils = render(
      <I18nProvider>
        <ChannelStatusProvider>
          <PresenceBadge member={member} dot={false} />
          <PresenceBadge member={memberOnRemoved} dot={false} />
          <OutsourceTaskLine worker={worker} mark idPrefix="outsource" onOpenTask={() => undefined} />
          <table>
            <tbody>
              <OutsourceSessionRow worker={worker} cells={cells} dash="—" onOpen={() => undefined} />
            </tbody>
          </table>
          <ChannelMachineMark machineId="m-new" online />
          <ChannelMachineMark machineId="m-new" online={false} />
          <ChannelMachineMark machineId="m-dup" online />
          <ChannelMachineMark machineId="m-gone" online />
          <ChannelMachineMark machineId="m-joined" online />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getAllByTestId("channel-legacy-member"));
    expect(marks(utils)).toEqual([
      ["channel-legacy-member", "重新聚焦這個成員就會改走加密通道"],
      ["channel-legacy-member", "所在機器的金鑰已被移除，請用安裝指令重新安裝那台機器"],
      ["channel-legacy-member", "等機器加入加密通道"],
      ["channel-legacy-member", "等機器加入加密通道"],
      ["channel-machine-not-joined", "等這台機器的 warden 自動升級並加入加密通道"],
      ["channel-machine-not-joined", "開機後會自動加入加密通道"],
      ["channel-machine-conflict", "用安裝指令重新安裝這台機器"],
      ["channel-machine-key-removed", "這台機器的金鑰已被移除，請用安裝指令重新安裝這台機器"],
      ["channel-machine-joined", "這台機器已加入加密通道"],
    ]);
    expect(utils.getAllByTestId("channel-legacy-member").map((el) => el.className)).toEqual([
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
    ]);
    expect(utils.getAllByTestId(/^channel-machine-/).map((el) => el.className)).toEqual([
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--danger",
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--neutral",
    ]);
  });

  it("a worker with no pinned machine reads as on a joined machine once every machine has joined", async () => {
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...statusWithWorker, machines: { "m-joined": "joined" } });
    const utils = render(
      <I18nProvider>
        <ChannelStatusProvider>
          <OutsourceTaskLine worker={{ ...worker, desiredMachineId: "" }} mark idPrefix="outsource" onOpenTask={() => undefined} />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getByTestId("channel-legacy-member"));
    expect(marks(utils)).toEqual([["channel-legacy-member", "重新聚焦這個成員就會改走加密通道"]]);
  });

  it("under English, the member hints name the Refocus action and the reinstall", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      vi.mocked(api.getChannelStatus).mockResolvedValue(statusWithWorker);
      const utils = render(
        <I18nProvider>
          <ChannelStatusProvider>
            <PresenceBadge member={member} dot={false} />
            <PresenceBadge member={memberOnRemoved} dot={false} />
            <ChannelMachineMark machineId="m-gone" online />
          </ChannelStatusProvider>
        </I18nProvider>,
      );
      await waitFor(() => utils.getAllByTestId("channel-legacy-member"));
      expect(marks(utils)).toEqual([
        ["channel-legacy-member", "Refocus this member to move it to the encrypted channel"],
        ["channel-legacy-member", "Its machine's key was removed; reinstall that machine with the install command"],
        ["channel-machine-key-removed", "This machine's key was removed; reinstall this machine with the install command"],
      ]);
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });

  it("shows no channel mark without a provider", () => {
    const utils = render(<I18nProvider><PresenceBadge member={member} dot={false} /></I18nProvider>);
    expect(utils.container.textContent).toBe("Dev");
  });
});

describe("ChannelPanel machine removal", () => {
  it("explains what removing a machine means and keeps the removed machine on the page", async () => {
    const withMachine: ChannelStatusView = {
      ...structuredClone(STATUS),
      keys: [
        ...structuredClone(STATUS.keys),
        { keyId: "ck-m", kind: "machine", machineId: "m-joined", label: "box", status: "active",
          fingerprint: "cc", createdTs: 1, lastSeenTs: 5 },
      ],
    };
    vi.mocked(api.getChannelStatus).mockResolvedValue(withMachine);
    const removed: ChannelStatusView = {
      ...structuredClone(withMachine),
      keys: withMachine.keys.map((k) => (k.keyId === "ck-m" ? { ...k, status: "revoked" as const } : k)),
      machines: { ...withMachine.machines, "m-joined": "key_removed" },
    };
    const remove = vi.spyOn(api, "removeChannelKey").mockResolvedValue(removed);
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    const row = await utils.findByTestId("channel-key-ck-m");
    fireEvent.click(within(row).getByRole("button", { name: "移除" }));
    const dialog = utils.getByTestId("channel-key-remove-confirm");
    expect(within(dialog).getByText("移除這個裝置？").nextElementSibling?.textContent).toBe(
      "移除後，這台機器的 warden 和在上面執行的成員用這把金鑰送出的新請求都會被拒絕；但它們已經開著的即時連線，server 不會主動關掉，也沒有時間上限，重新啟動 server 才會關掉。這些連線結束後，這台機器的 warden 會保持離線，直到重新安裝。強制模式開著時，這台機器連不進來；強制模式關閉時，拿著這台機器憑證的人仍可用直接連線連進來：要擋下，請開啟強制模式，或在這台機器上沒有成員在線時，到「監控」刪除這台機器。要讓這台機器回來：在「監控」打開這台機器的「安裝」，到那台機器執行新的安裝指令，它會用新的金鑰重新加入（強制模式開著時也可以）。",
    );
    vi.mocked(api.getChannelStatus).mockResolvedValue(removed);
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("ck-m"));
    const kept = await utils.findByTestId("channel-removed-machine-m-joined");
    expect(kept.textContent).toContain("已移除，重新安裝後才會再加入");
    expect(utils.queryByTestId("channel-key-ck-m")).toBeNull();
  });
});

describe("ChannelPanel machine removal under English", () => {
  it("says open live connections are not closed and a server restart cuts them", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      vi.mocked(api.getChannelStatus).mockResolvedValue({
        ...structuredClone(STATUS),
        keys: [
          ...structuredClone(STATUS.keys),
          { keyId: "ck-m", kind: "machine", machineId: "m-joined", label: "box", status: "active",
            fingerprint: "cc", createdTs: 1, lastSeenTs: 5 },
        ],
      });
      const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
      const row = await utils.findByTestId("channel-key-ck-m");
      fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
      const dialog = utils.getByTestId("channel-key-remove-confirm");
      expect(within(dialog).getByText("Remove this device?").nextElementSibling?.textContent).toBe(
        "The server refuses every new request this machine's warden and members send with its key, but it does not close the live connections they already have open, and there is no time limit on them; restarting the server closes them. Once they end, the machine's warden stays offline until it is reinstalled. While enforce mode is on, the machine cannot connect; while it is off, someone holding this machine's credential can still connect directly: to keep them out, turn on enforce mode, or delete the machine in Monitor while no member is online on it. To bring the machine back: in Monitor open that machine's Install and run the new install command on that machine; it joins again with a new key (this also works while enforce mode is on).",
      );
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });
});

describe("ChannelPanel removing this browser's own row", () => {
  const realLocation = window.location;
  const reload = vi.fn();
  afterEach(() => {
    vi.unstubAllGlobals();
    delete (navigator as unknown as Record<string, unknown>).serviceWorker;
    Object.defineProperty(window, "location", { configurable: true, value: realLocation });
  });

  it("asks with the leave text, then removes the key on the server and forgets it here", async () => {
    const idb = fakeIndexedDb({ browser: { keyId: "ck-1" } });
    vi.stubGlobal("indexedDB", idb);
    Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { controller: null, addEventListener: vi.fn() } });
    Object.defineProperty(window, "location", { configurable: true, value: { ...realLocation, reload } });
    const remove = vi.spyOn(api, "removeChannelKey").mockResolvedValue(structuredClone(STATUS));
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    const row = await utils.findByTestId("channel-key-ck-1");
    await waitFor(() => within(row).getByText("這個瀏覽器"));
    fireEvent.click(within(row).getByRole("button", { name: "移除" }));
    const dialog = utils.getByTestId("channel-key-remove-confirm");
    expect(within(dialog).getByText("讓這個瀏覽器退出加密通道？").nextElementSibling?.textContent).toBe(
      "server 上這個瀏覽器的金鑰會被移除。這不會讓這個瀏覽器登出：它會重新整理，只要登入還沒過期，就立刻用新的金鑰重新加入；登入過期時，它改用直接連線，等你登入時再加入。",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(remove.mock.calls).toEqual([["ck-1"]]);
    expect([...idb.data.keys()]).toEqual([]);
  });

  it("another browser's row explains what that browser will see", async () => {
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    const row = await utils.findByTestId("channel-key-ck-1");
    fireEvent.click(within(row).getByRole("button", { name: "移除" }));
    const dialog = utils.getByTestId("channel-key-remove-confirm");
    expect(within(dialog).getByText("移除這個裝置？").nextElementSibling?.textContent).toBe(
      "移除後那個瀏覽器就不能使用加密通道，但不會因此登出。那個瀏覽器下次打開主控台時，會說明它的金鑰已被移除；只要它的登入還沒過期，在那裡按「重新加入」就會用新的金鑰回來，不必登入（強制模式開著時，要改用密碼加入，並等已加入的裝置核准）。要擋下可能在別人手上的瀏覽器，還要建立新的簽章金鑰並移除舊的，或開啟強制模式。",
    );
  });

  it("under English, another browser's row says removing it does not sign it out", async () => {
    window.localStorage.setItem("oc.language", "en");
    try {
      const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
      const row = await utils.findByTestId("channel-key-ck-1");
      fireEvent.click(within(row).getByRole("button", { name: "Remove" }));
      const dialog = utils.getByTestId("channel-key-remove-confirm");
      expect(within(dialog).getByText("Remove this device?").nextElementSibling?.textContent).toBe(
        "That browser can no longer use the encrypted channel, but this does not sign it out. The next time it opens the console it says its key was removed; pressing Join again there brings it back with a new key, without signing in, as long as its sign-in is still valid (while enforce mode is on, it has to join with the password and wait for approval on a device that has already joined). To keep out a browser that may be in someone else's hands, also create a new signing key and remove the old one, or turn on enforce mode.",
      );
    } finally {
      window.localStorage.removeItem("oc.language");
    }
  });
});
