// Install command dialog: channel command vs the old one.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { MonitorPage } from "./MonitorPage";
import type { Member, MachineView, MonMachineView } from "../types";
import { machineAction } from "./machineActions.testHelper";

const listMembers = vi.fn(async (): Promise<Member[]> => []);
const listMachines = vi.fn(async (): Promise<MachineView[]> => []);
const getMonitoring = vi.fn(async () => ({
  accounts: [],
  sessions: [],
  machines: [] as MonMachineView[],
}));
const bootstrapOnServer = vi.fn(
  async (_id: string) => ({ ok: true, exitCode: 0, log: "" })
);
const getMachineBootCommand = vi.fn(async (_id: string) => ({
  command: "curl … | sh",
  expiresInSecs: 600,
}));
const getMachineInstallCommand = vi.fn(async (_id: string) => ({
  command: "curl … --join-code …",
  expiresInSecs: 600,
}));
const channelState = vi.fn(async () => ({ state: "not-joined", reason: "unsupported", detail: "" }) as unknown);

vi.mock("../channel/browserChannel", () => ({
  browserChannelState: () => channelState(),
}));

vi.mock("../api", () => ({
  api: {
    listMembers: () => listMembers(),
    listMachines: () => listMachines(),
    getMonitoring: () => getMonitoring(),
    listOutsourceWorkers: () => Promise.resolve([]),
    listTasks: () => Promise.resolve([]),
    listTaskTypes: () => Promise.resolve([]),
    getServerSettings: () => Promise.resolve({ outsourceMaxParallel: 0 }),
    bootstrapOnServer: (id: string) => bootstrapOnServer(id),
    getMachineBootCommand: (id: string) => getMachineBootCommand(id),
    getMachineInstallCommand: (id: string) => getMachineInstallCommand(id),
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

const base = {
  binStatus: null,
  wardenShape: null,
  cutoverEffect: null,
  claudeVersion: null,
  claudeCredSource: null,
  claudeSubReadable: null,
};

const remoteOnline: MachineView = {
  machineId: "m-alpha",
  displayName: "Alpha",
  online: true,
  isSelf: false,
  ...base,
};

function renderMonitor() {
  return render(
    <I18nProvider>
      <MonitorPage />
    </I18nProvider>
  );
}

describe("MonitorPage install command and the encrypted channel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    listMembers.mockResolvedValue([]);
    listMachines.mockResolvedValue([remoteOnline]);
    getMonitoring.mockResolvedValue({ accounts: [], sessions: [], machines: [] });
  });

  it("a browser on the channel gets the pinned install command and its note", async () => {
    channelState.mockResolvedValue({ state: "active", fingerprint: "ab", viaChannel: 1, lastError: null });
    renderMonitor();
    fireEvent.click(await machineAction("mon-install-btn"));
    await waitFor(() =>
      expect(screen.getByTestId("mon-boot-cmd").textContent).toBe("curl … --join-code …")
    );
    expect(getMachineInstallCommand).toHaveBeenCalledWith("m-alpha");
    expect(getMachineBootCommand).not.toHaveBeenCalled();
    expect(screen.getByTestId("mon-install-pinned").textContent).toBe(
      "這個指令會加入加密通道，而且只信任這個站台的金鑰。安裝期間下載的腳本與 warden 不受加密通道保護：如果 Cloudflare 等中繼服務遭入侵，可能會換掉它們。加入後，這台機器的連線就受到保護。"
    );
  });

  it("a browser off the channel keeps the old command, without the note", async () => {
    channelState.mockResolvedValue({ state: "not-joined", reason: "waiting", detail: "" });
    renderMonitor();
    fireEvent.click(await machineAction("mon-install-btn"));
    await waitFor(() => expect(screen.getByTestId("mon-boot-cmd").textContent).toBe("curl … | sh"));
    expect(getMachineBootCommand).toHaveBeenCalledWith("m-alpha");
    expect(getMachineInstallCommand).not.toHaveBeenCalled();
    expect(screen.queryByTestId("mon-install-pinned")).toBeNull();
  });
});
