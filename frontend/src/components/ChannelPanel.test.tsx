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
  it("lists live devices, puts re-wake above the switch, and confirms with the yellow list", async () => {
    const enable = vi.spyOn(api, "enableChannelEnforce").mockResolvedValue();
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    await waitFor(() => utils.getByTestId("channel-state"));
    expect(utils.getByTestId("channel-state").textContent).toContain("已加入加密通道：1 個瀏覽器");
    expect(utils.getByTestId("channel-state").textContent).toContain("舊的直接連線仍可使用");
    expect(utils.queryByTestId("channel-key-ck-1")).not.toBeNull();
    expect(utils.queryByTestId("channel-key-ck-2")).toBeNull();
    const rewake = utils.getByTestId("channel-rewake-all");
    const on = utils.getByTestId("channel-enforce-on");
    expect(rewake.compareDocumentPosition(on) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(on.className).toContain("profile-dd__submit--danger");
    expect(rewake.className).not.toContain("profile-dd__submit--danger");
    expect(utils.queryByText("關閉強制模式")).toBeNull();

    fireEvent.click(on);
    const dialog = utils.getByTestId("channel-enforce-confirm");
    const yellow = within(dialog).getByTestId("channel-enforce-confirm-yellow");
    expect(Array.from(yellow.querySelectorAll("li")).map((li) => li.textContent)).toEqual([
      "機器 · m-new", "機器 · m-dup", "a-legacy",
    ]);
    expect(dialog.textContent).toContain("分享連結不受影響，繼續可用。");
    expect(dialog.textContent).toContain("其他已加入的瀏覽器仍在加密通道內，但要重新登入；這個瀏覽器會保持登入。");
    fireEvent.click(within(dialog).getByRole("button", { name: "開啟" }));
    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
  });
});

describe("ChannelPanel re-wake", () => {
  it("says how many were asked to restart and keeps a neutral mark until they are back online", async () => {
    vi.spyOn(api, "rewakeLegacyMembers").mockResolvedValue([{ memberId: "a-legacy", ok: true, message: null }]);
    const stopped = { id: "a-legacy", machine: "m-joined", desiredMachineId: "m-joined", lifecycle: "stopped" } as Member;
    const utils = render(
      <I18nProvider>
        <ChannelStatusProvider>
          <ChannelPanel />
          <PresenceBadge member={stopped} dot={false} />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getByTestId("channel-legacy-member"));
    // After the re-wake the server no longer lists the stopped member as legacy.
    vi.mocked(api.getChannelStatus).mockResolvedValue({ ...structuredClone(STATUS), legacyMemberIds: [] });
    fireEvent.click(utils.getByTestId("channel-rewake-all"));
    await waitFor(() => utils.getByText(/已請 1 位成員重新啟動。/));
    await waitFor(() => expect(utils.queryByTestId("channel-legacy-member")).toBeNull());
    expect(utils.getByTestId("channel-rewaking-member").className).toContain("runtime-login-warning--neutral");

    utils.rerender(
      <I18nProvider>
        <ChannelStatusProvider>
          <ChannelPanel />
          <PresenceBadge member={{ ...stopped, lifecycle: "online" }} dot={false} />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(utils.queryByTestId("channel-rewaking-member")).toBeNull());
  });
});

describe("channel marks", () => {
  const member = { id: "a-legacy", machine: "m-joined", desiredMachineId: "m-joined", role: "dev", roleName: "Dev" } as Member;
  const worker = { id: "ow-legacy", codename: "O-7", model: "", effort: "", taskId: "t-1", desiredMachineId: "m-new" } as OutsourceWorkerView;
  const statusWithWorker: ChannelStatusView = { ...structuredClone(STATUS), legacyMemberIds: ["a-legacy", "ow-legacy"] };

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
          <OutsourceTaskLine worker={worker} mark idPrefix="outsource" onOpenTask={() => undefined} />
          <table>
            <tbody>
              <OutsourceSessionRow worker={worker} cells={cells} dash="—" onOpen={() => undefined} />
            </tbody>
          </table>
          <ChannelMachineMark machineId="m-new" online />
          <ChannelMachineMark machineId="m-new" online={false} />
          <ChannelMachineMark machineId="m-dup" online />
          <ChannelMachineMark machineId="m-joined" online />
        </ChannelStatusProvider>
      </I18nProvider>,
    );
    await waitFor(() => utils.getAllByTestId("channel-legacy-member"));
    expect(marks(utils)).toEqual([
      ["channel-legacy-member", "重新喚醒這個成員就會改走加密通道"],
      ["channel-legacy-member", "等機器加入加密通道"],
      ["channel-legacy-member", "等機器加入加密通道"],
      ["channel-machine-not-joined", "等這台機器的 warden 自動升級並加入加密通道"],
      ["channel-machine-not-joined", "開機後會自動加入加密通道"],
      ["channel-machine-conflict", "用安裝指令重新安裝這台機器"],
      ["channel-machine-joined", "這台機器已加入加密通道"],
    ]);
    expect(utils.getAllByTestId("channel-legacy-member").map((el) => el.className)).toEqual([
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
    ]);
    expect(utils.getAllByTestId(/^channel-machine-/).map((el) => el.className)).toEqual([
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--caution",
      "runtime-login-warning runtime-login-warning--danger",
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
    expect(marks(utils)).toEqual([["channel-legacy-member", "重新喚醒這個成員就會改走加密通道"]]);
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
      machines: { ...withMachine.machines, "m-joined": "not_joined" },
    };
    const remove = vi.spyOn(api, "removeChannelKey").mockResolvedValue(removed);
    const utils = render(<I18nProvider><ChannelPanel /></I18nProvider>);
    const row = await utils.findByTestId("channel-key-ck-m");
    fireEvent.click(within(row).getByRole("button", { name: "移除" }));
    const dialog = utils.getByTestId("channel-key-remove-confirm");
    expect(dialog.textContent).toContain("warden 和在上面執行的成員都會斷線");
    expect(dialog.textContent).not.toContain("瀏覽器");
    vi.mocked(api.getChannelStatus).mockResolvedValue(removed);
    fireEvent.click(within(dialog).getByRole("button", { name: "移除" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("ck-m"));
    const kept = await utils.findByTestId("channel-removed-machine-m-joined");
    expect(kept.textContent).toContain("已移除，重新安裝後才會再加入");
    expect(utils.queryByTestId("channel-key-ck-m")).toBeNull();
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
      "server 上這個瀏覽器的金鑰會被移除。之後這個瀏覽器改用直接連線，下次登入時會用新的金鑰重新加入。",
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
      "移除後那個瀏覽器就不能使用加密通道。那個瀏覽器下次打開主控台時，會說明它的金鑰已被移除，按「重新加入」後照常登入即可（強制模式開著時，改用密碼加入，並等已加入的裝置批准）。",
    );
  });
});
