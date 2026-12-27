import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ApiError } from "../api/errors";
import { I18nProvider } from "../i18n";
import { MonitorPage } from "./MonitorPage";
import type { MachineDiskUsageView, MachineView, MonMachineView } from "../types";

const listMachines = vi.fn(async (): Promise<MachineView[]> => []);
const getMonitoring = vi.fn(async () => ({
  accounts: [],
  sessions: [],
  machines: [] as MonMachineView[],
}));

const listMembers = vi.fn(async (): Promise<{ id: string; name: string; kind: string }[]> => []);
const askDiskCleanupAssistant = vi.fn(async (_id: string): Promise<string> => "sent");

vi.mock("../api", () => ({
  api: {
    listMembers: () => listMembers(),
    askDiskCleanupAssistant: (id: string) => askDiskCleanupAssistant(id),
    listMachines: () => listMachines(),
    getMonitoring: () => getMonitoring(),
    listTasks: () => Promise.resolve([]),
    listTaskTypes: () => Promise.resolve([]),
    getServerSettings: () => Promise.resolve({ outsourceMaxParallel: 0 }),
    getBackupHealth: () =>
      Promise.resolve({
        status: "healthy",
        code: "",
        detail: "",
        newestBackupTs: 1785600000,
        newestBackupAgeSecs: 3600,
        staleAfterSecs: 43200,
        sinceTs: null,
        checkedTs: 1785603600,
      }),
    subscribeEvents: () => () => {},
  },
}));

const GIB = 1024 ** 3;

const machine = (id: string, displayName: string): MachineView => ({
  machineId: id,
  displayName,
  online: true,
  isSelf: false,
  binStatus: null,
  wardenShape: null,
  cutoverEffect: null,
  claudeVersion: null,
  claudeCredSource: null,
  claudeSubReadable: null,
});

const usage = (totalGib: number): MachineDiskUsageView => ({
  measuredAt: Math.floor(Date.now() / 1000) - 60,
  totalBytes: Math.round(totalGib * GIB),
  databaseMeasuredAt: null,
  categories: [{ key: "workspaces", parentKey: null, bytes: Math.round(totalGib * GIB), inRoot: true }],
  members: [],
  diskFreeBytes: null,
  diskTotalBytes: null,
});

const card = (machineId: string, diskUsage: MachineDiskUsageView | null): MonMachineView => ({
  machine: machineId,
  displayName: machineId,
  agents: 0,
  accounts: [],
  cpuPct: null,
  ramPct: null,
  batteryPct: null,
  acPower: null,
  hardwareTs: null,
  hardwareStale: null,
  hardwareInvalid: [],
  runtimeCapabilitiesTs: null,
  runtimeCapabilitiesStale: null,
  binStatus: null,
  wardenShape: null,
  cutoverEffect: null,
  claudeVersion: null,
  claudeCredSource: null,
  claudeSubReadable: null,
  diskUsage,
});

function renderMonitor() {
  return render(
    <I18nProvider>
      <MonitorPage />
    </I18nProvider>
  );
}

function machinesTable(): HTMLTableElement {
  return document.querySelector(".mon-table--machines") as HTMLTableElement;
}

describe("MonitorPage 磁碟 column", () => {
  beforeEach(() => {
    listMachines.mockReset();
    getMonitoring.mockReset();
  });

  it("puts 磁碟 last, after 電源, and each row shows its own machine's total", async () => {
    listMachines.mockResolvedValue([
      machine("m-alpha", "alpha"),
      machine("m-beta", "beta"),
      machine("m-gamma", "gamma"),
      machine("m-delta", "delta"),
    ]);
    // Listed out of row order, so a join by position would land on the wrong row.
    getMonitoring.mockResolvedValue({
      accounts: [],
      sessions: [],
      machines: [card("m-beta", usage(7.5)), card("m-gamma", null), card("m-alpha", usage(41.7))],
    });
    renderMonitor();
    await screen.findByRole("button", { name: "機器操作（delta）" });
    await screen.findByText("41.7 GB");

    const table = machinesTable();
    expect(Array.from(table.querySelectorAll("thead th")).map((th) => th.textContent)).toEqual([
      "機器",
      "Claude",
      "Codex",
      "CPU",
      "RAM",
      "電源",
      "磁碟",
    ]);
    const rows = Array.from(table.querySelectorAll("tbody tr")).map((tr) => {
      const disk = within(tr as HTMLElement).getByTestId("mon-disk");
      return [
        within(tr as HTMLElement).getByTestId("mon-machine-menu").textContent,
        disk.textContent,
        disk.getAttribute("data-label"),
        Array.from(tr.children).indexOf(disk),
      ];
    });
    expect(rows).toEqual([
      ["alpha", "41.7 GB", "磁碟", 6],
      ["beta", "7.5 GB", "磁碟", 6],
      ["gamma", "尚未量測", "磁碟", 6],
      ["delta", "尚未量測", "磁碟", 6],
    ]);
  });

  it("spans every column with the empty-table message when there is no machine", async () => {
    listMachines.mockResolvedValue([]);
    getMonitoring.mockResolvedValue({ accounts: [], sessions: [], machines: [] });
    renderMonitor();
    const empty = await screen.findByText(/^尚無機器/);
    const table = machinesTable();
    expect(table.querySelectorAll("thead th")).toHaveLength(7);
    expect(empty.closest("td")!.getAttribute("colspan")).toBe("7");
  });

  describe("清理", () => {
    beforeEach(() => {
      askDiskCleanupAssistant.mockReset();
      listMembers.mockResolvedValue([{ id: "mira", name: "小助", kind: "staff" }]);
      listMachines.mockResolvedValue([machine("m-alpha", "alpha")]);
      getMonitoring.mockResolvedValue({ accounts: [], sessions: [], machines: [card("m-alpha", usage(41.7))] });
    });

    /** Presses 清理, reads the dialog, and closes it. */
    async function clean() {
      fireEvent.click(await screen.findByTestId("disk-usage-menu"));
      fireEvent.click(screen.getByTestId("disk-usage-menu-clean"));
      const text = (await screen.findByTestId("assistant-notice-text")).textContent;
      fireEvent.click(screen.getByTestId("assistant-notice-close"));
      expect(screen.queryByTestId("assistant-notice")).toBeNull();
      return text;
    }

    it("asks about that machine and says so under the assistant's current name; again, it says nothing more was sent", async () => {
      askDiskCleanupAssistant.mockResolvedValueOnce("sent").mockResolvedValueOnce("already_sent");
      renderMonitor();
      await screen.findByText("41.7 GB");
      expect(await clean()).toBe("已交由 小助 處理：清理 alpha。小助 會先列出可以刪的項目，請你核可。");
      expect(await clean()).toBe("清理 alpha 已經交由 小助 處理了。用量還沒有重新量過，沒有再送一次。");
      expect(askDiskCleanupAssistant.mock.calls).toEqual([["m-alpha"], ["m-alpha"]]);
    });

    it("says nothing was sent, with the server's reason, when the server refuses", async () => {
      askDiskCleanupAssistant.mockRejectedValue(
        new ApiError("http 409", 409, "conflict", "the machine is offline, so its disk cannot be cleaned up"),
      );
      renderMonitor();
      expect(await clean()).toBe("沒有送出：the machine is offline, so its disk cannot be cleaned up");
    });

    it("is off, with the reason, once the roster has loaded without an assistant", async () => {
      listMembers.mockResolvedValue([]);
      renderMonitor();
      fireEvent.click(await screen.findByTestId("disk-usage-menu"));
      const item = await screen.findByTestId("disk-usage-menu-clean");
      await vi.waitFor(() => expect(item.isConnected && screen.getByTestId("disk-usage-menu-clean").getAttribute("aria-disabled")).toBe("true"));
      fireEvent.click(screen.getByTestId("disk-usage-menu-clean"));
      expect(screen.getByRole("tooltip").textContent).toBe("名冊上沒有特助，無法清理");
      expect(askDiskCleanupAssistant).not.toHaveBeenCalled();
    });
  });
});
