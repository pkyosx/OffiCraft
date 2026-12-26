import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ApiError } from "../api/errors";
import { codeForStatus } from "../api/errorCodes";
import type { RuntimeUpgradeView } from "../types";
import { RuntimeUpgradeDialog } from "./RuntimeUpgradeDialog";

const startRuntimeUpgrade = vi.fn();
const getRuntimeUpgrade = vi.fn();
let topicHandler: ((topic: string) => void) | null = null;

vi.mock("../api", () => ({
  api: {
    startRuntimeUpgrade: (...a: unknown[]) => startRuntimeUpgrade(...a),
    getRuntimeUpgrade: (...a: unknown[]) => getRuntimeUpgrade(...a),
    subscribeEvents: (cb: (topic: string) => void) => {
      topicHandler = cb;
      return () => {
        topicHandler = null;
      };
    },
  },
}));

const upgrade = (patch: Partial<RuntimeUpgradeView>): RuntimeUpgradeView => ({
  upgradeId: "ru-1",
  machineId: "m-box",
  runtime: "claude",
  state: "starting",
  fromVersion: null,
  toVersion: null,
  reason: null,
  startedTs: 1_800_000_000,
  updatedTs: 1_800_000_000,
  ...patch,
});

async function flush() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function emit(next: RuntimeUpgradeView, topic = "runtime_upgrade") {
  getRuntimeUpgrade.mockResolvedValueOnce(next);
  await act(async () => {
    topicHandler?.(topic);
  });
  await flush();
}

function mount(
  onClose: () => void = () => {},
  runtime: RuntimeUpgradeView["runtime"] = "claude",
  asked: "install" | "upgrade" = "upgrade",
  onSignIn: () => void = () => {}
) {
  return render(
    <I18nProvider>
      <RuntimeUpgradeDialog
        machineId="m-box"
        machineName="工作站"
        runtime={runtime}
        asked={asked}
        onSignIn={onSignIn}
        onClose={onClose}
      />
    </I18nProvider>
  );
}

const text = (id: string) => screen.getByTestId(id).textContent;

beforeEach(() => {
  startRuntimeUpgrade.mockReset().mockResolvedValue(upgrade({}));
  getRuntimeUpgrade.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("RuntimeUpgradeDialog", () => {
  it("under an upgrade the warden carries through, it shows preparing, then running with the old version, then old → new", async () => {
    mount();
    expect(startRuntimeUpgrade).toHaveBeenCalledWith("m-box", "claude");
    await flush();
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("升級 Claude Code");
    expect(text("runtime-upgrade-subtitle")).toBe("工作站");
    expect(text("runtime-upgrade-preparing")).toBe("正在請 工作站 開始升級…");

    await emit(upgrade({ state: "running", fromVersion: "2.1.200" }));
    expect(getRuntimeUpgrade).toHaveBeenCalledWith("m-box", "ru-1");
    expect(text("runtime-upgrade-running")).toBe("升級中…");
    expect(text("runtime-upgrade-from")).toBe("目前版本：2.1.200");

    await emit(upgrade({ state: "succeeded", fromVersion: "2.1.200", toVersion: "2.1.300" }));
    expect(text("runtime-upgrade-succeeded")).toBe("升級完成：2.1.200 → 2.1.300");
    expect(screen.getByText("已在執行的成員繼續使用原本的版本，之後啟動的成員才會用新版本")).toBeTruthy();
    expect(screen.queryByTestId("runtime-upgrade-restart")).toBeNull();
  });

  it("under a runtime that was already the latest, it says no upgrade is needed and offers no retry", async () => {
    startRuntimeUpgrade.mockResolvedValueOnce(upgrade({}));
    mount();
    await flush();
    await emit(upgrade({ state: "succeeded", fromVersion: "2.1.358", toVersion: "2.1.358" }));
    expect(text("runtime-upgrade-latest")).toBe("已是最新版（2.1.358），不需要升級");
    expect(screen.queryByTestId("runtime-upgrade-restart")).toBeNull();
    expect(within(screen.getByRole("dialog")).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["關閉"]);
  });

  it("under runtime codex, it starts a codex upgrade naming the machine, and the 30s give-up names Codex", async () => {
    vi.useFakeTimers();
    mount(undefined, "codex");
    expect(startRuntimeUpgrade).toHaveBeenCalledWith("m-box", "codex");
    await flush();
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("升級 Codex");
    expect(text("runtime-upgrade-subtitle")).toBe("工作站");
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(text("runtime-upgrade-no-response")).toBe(
      "工作站 沒有回應升級要求這台機器上的 warden 版本太舊，還不支援從這裡升級 Codex；請先更新這台機器的 warden。"
    );
  });

  it("under a warden that can only upgrade claude, a codex upgrade says the warden must be updated first", async () => {
    mount(undefined, "codex");
    await flush();
    await emit(
      upgrade({ runtime: "codex", state: "failed", reason: 'this warden can upgrade only Claude Code, not "codex"' })
    );
    expect(text("runtime-upgrade-unsupported")).toBe(
      "這台機器上的 warden 版本太舊，還不支援從這裡升級 Codex；請先更新這台機器的 warden。"
    );
    expect(screen.getByTestId("runtime-upgrade-restart")).toBeTruthy();
  });

  it("under a signal on another topic, it does not refetch", async () => {
    mount();
    await flush();
    await act(async () => {
      topicHandler?.("runtime_login");
    });
    await flush();
    expect(getRuntimeUpgrade).not.toHaveBeenCalled();
    expect(text("runtime-upgrade-preparing")).toBe("正在請 工作站 開始升級…");
  });

  it("under a failed upgrade, it shows the warden's reason, and 重新升級 starts again", async () => {
    mount();
    await flush();
    await emit(
      upgrade({
        state: "failed",
        fromVersion: "2.1.300",
        toVersion: "2.1.300",
        reason: "版本沒有改變（仍是 2.1.300）：已是最新版，或 `claude update` 升級的不是成員使用的那一份 Claude Code",
      })
    );
    expect(text("runtime-upgrade-failed")).toBe(
      "升級失敗原因：版本沒有改變（仍是 2.1.300）：已是最新版，或 `claude update` 升級的不是成員使用的那一份 Claude Code"
    );
    startRuntimeUpgrade.mockResolvedValueOnce(upgrade({ upgradeId: "ru-2" }));
    fireEvent.click(screen.getByTestId("runtime-upgrade-restart"));
    await flush();
    expect(startRuntimeUpgrade).toHaveBeenCalledTimes(2);
    expect(text("runtime-upgrade-preparing")).toBe("正在請 工作站 開始升級…");
  });

  it("under an expired upgrade, it says the machine stopped reporting", async () => {
    mount();
    await flush();
    await emit(upgrade({ state: "expired", reason: "no report from the machine for 20 minutes" }));
    expect(text("runtime-upgrade-failed")).toBe("這台機器太久沒有回報，升級結果不明，請重新升級");
  });

  it("under a state this build does not know, it keeps showing the upgrade as in flight", async () => {
    mount();
    await flush();
    await emit(upgrade({ state: "verifying" as RuntimeUpgradeView["state"], fromVersion: "2.1.200" }));
    expect(text("runtime-upgrade-running")).toBe("升級中…");
    expect(screen.queryByTestId("runtime-upgrade-restart")).toBeNull();
  });

  it("under an offline warden (409 on start), it says the machine is offline", async () => {
    startRuntimeUpgrade.mockRejectedValue(
      new ApiError("http 409 for POST", 409, codeForStatus(409), "machine is offline; its warden cannot run an upgrade")
    );
    mount();
    await flush();
    expect(text("runtime-upgrade-offline")).toBe("工作站 目前離線，無法升級");
    expect(screen.getByTestId("runtime-upgrade-restart")).toBeTruthy();
  });

  it("under an upgrade still starting after 30s, it gives up saying the machine's warden must be updated first", async () => {
    vi.useFakeTimers();
    mount();
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(29_999);
    });
    expect(screen.getByTestId("runtime-upgrade-preparing")).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(1);
    });
    expect(text("runtime-upgrade-no-response")).toBe(
      "工作站 沒有回應升級要求這台機器上的 warden 版本太舊，還不支援從這裡升級 Claude Code；請先更新這台機器的 warden。"
    );
    expect(screen.getByTestId("runtime-upgrade-restart")).toBeTruthy();
  });

  it("under an upgrade that moved past starting, the 30s give-up never fires", async () => {
    vi.useFakeTimers();
    mount();
    await flush();
    await emit(upgrade({ state: "running", fromVersion: "2.1.200" }));
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    expect(text("runtime-upgrade-running")).toBe("升級中…");
    expect(screen.queryByTestId("runtime-upgrade-no-response")).toBeNull();
  });

  it("under 關閉 while the upgrade runs, it closes without any further request", async () => {
    const onClose = vi.fn();
    mount(onClose);
    await flush();
    await emit(upgrade({ state: "running", fromVersion: "2.1.200" }));
    fireEvent.click(screen.getByTestId("runtime-upgrade-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(startRuntimeUpgrade).toHaveBeenCalledTimes(1);
    expect(getRuntimeUpgrade).toHaveBeenCalledTimes(1);
  });
});

describe("RuntimeUpgradeDialog installing a missing runtime", () => {
  it.each([
    {
      runtime: "claude" as const,
      title: "安裝 Claude Code",
      version: "2.1.355",
      signInHint: "登入後，成員才能在這台機器上使用 Claude Code",
      signIn: "登入 Claude Code",
    },
    {
      runtime: "codex" as const,
      title: "安裝 Codex",
      version: "0.179.0",
      signInHint: "登入後，成員才能在這台機器上使用 Codex",
      signIn: "登入 Codex",
    },
  ])(
    "under a $runtime install the warden carries through, it shows preparing, then installing, then the version with a sign-in button",
    async ({ runtime, title, version, signInHint, signIn }) => {
      const onSignIn = vi.fn();
      mount(undefined, runtime, "install", onSignIn);
      expect(startRuntimeUpgrade).toHaveBeenCalledWith("m-box", runtime);
      await flush();
      expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe(title);
      expect(text("runtime-upgrade-subtitle")).toBe("工作站");
      expect(text("runtime-upgrade-preparing")).toBe("正在請 工作站 開始安裝…");

      await emit(upgrade({ runtime, state: "running" }));
      expect(text("runtime-upgrade-running")).toBe("安裝中，可能需要幾分鐘…");
      expect(screen.getByText("關閉視窗不會中止安裝")).toBeTruthy();

      await emit(upgrade({ runtime, state: "succeeded", toVersion: version }));
      expect(text("runtime-upgrade-succeeded")).toBe(`安裝完成：${version}`);
      expect(screen.getByText(signInHint)).toBeTruthy();
      expect(onSignIn).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: signIn }));
      expect(onSignIn).toHaveBeenCalledTimes(1);
    }
  );

  it("under a failed install, it shows the warden's reason, and 重新安裝 starts again", async () => {
    mount(undefined, "codex", "install");
    await flush();
    await emit(upgrade({ runtime: "codex", state: "failed", reason: "the Codex installer failed (exit status 6)" }));
    expect(text("runtime-upgrade-failed")).toBe("安裝失敗原因：the Codex installer failed (exit status 6)");
    startRuntimeUpgrade.mockResolvedValueOnce(upgrade({ runtime: "codex", upgradeId: "ru-2" }));
    fireEvent.click(screen.getByRole("button", { name: "重新安裝" }));
    await flush();
    expect(startRuntimeUpgrade).toHaveBeenCalledTimes(2);
    expect(text("runtime-upgrade-preparing")).toBe("正在請 工作站 開始安裝…");
  });

  it.each([
    { runtime: "claude" as const, reason: "Claude Code is not installed on this machine", label: "Claude Code" },
    { runtime: "codex" as const, reason: "Codex is not installed on this machine", label: "Codex" },
    { runtime: "codex" as const, reason: 'this warden can upgrade only Claude Code, not "codex"', label: "Codex" },
  ])("under a warden that cannot install and answers $reason, it says the warden must be updated first", async ({ runtime, reason, label }) => {
    mount(undefined, runtime, "install");
    await flush();
    await emit(upgrade({ runtime, state: "failed", reason }));
    expect(text("runtime-upgrade-unsupported")).toBe(
      `這台機器上的 warden 版本太舊，還不支援從這裡安裝 ${label}；請先更新這台機器的 warden。`
    );
  });

  it("under a warden that never answers, after 30s it says the warden is too old to install", async () => {
    vi.useFakeTimers();
    mount(undefined, "claude", "install");
    await flush();
    await act(async () => {
      vi.advanceTimersByTime(30_000);
    });
    expect(text("runtime-upgrade-no-response")).toBe(
      "工作站 沒有回應安裝要求這台機器上的 warden 版本太舊，還不支援從這裡安裝 Claude Code；請先更新這台機器的 warden。"
    );
  });

  it("under an offline machine, it says it cannot install", async () => {
    startRuntimeUpgrade.mockReset().mockRejectedValue(new ApiError("http 409", 409, codeForStatus(409), "machine is offline"));
    mount(undefined, "claude", "install");
    await flush();
    expect(text("runtime-upgrade-offline")).toBe("工作站 目前離線，無法安裝");
  });

  it("under an install the machine stopped reporting, it says the result is unknown", async () => {
    mount(undefined, "claude", "install");
    await flush();
    await emit(upgrade({ state: "expired" }));
    expect(text("runtime-upgrade-failed")).toBe("這台機器太久沒有回報，安裝結果不明，請重新安裝");
  });

  it("under an install asked of a machine that has the runtime after all, it shows the upgrade the warden runs", async () => {
    mount(undefined, "claude", "install");
    await flush();
    await emit(upgrade({ state: "running", fromVersion: "2.1.200" }));
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("升級 Claude Code");
    await emit(upgrade({ state: "succeeded", fromVersion: "2.1.200", toVersion: "2.1.300" }));
    expect(text("runtime-upgrade-succeeded")).toBe("升級完成：2.1.200 → 2.1.300");
  });

  it("under an upgrade asked of a machine that lost the runtime, it shows the install the warden runs", async () => {
    mount(undefined, "codex", "upgrade");
    await flush();
    await emit(upgrade({ runtime: "codex", state: "running" }));
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("安裝 Codex");
    await emit(upgrade({ runtime: "codex", state: "succeeded", toVersion: "0.179.0" }));
    expect(text("runtime-upgrade-succeeded")).toBe("安裝完成：0.179.0");
  });

  it("under an upgrade that ran as an install and failed, it stays an install", async () => {
    mount(undefined, "codex", "upgrade");
    await flush();
    await emit(upgrade({ runtime: "codex", state: "running" }));
    await emit(upgrade({ runtime: "codex", state: "failed", reason: "the Codex installer failed (exit status 1)" }));
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("安裝 Codex");
  });

  it("under a failed install tried again on a machine that has the runtime by then, it becomes an upgrade", async () => {
    mount(undefined, "codex", "upgrade");
    await flush();
    await emit(upgrade({ runtime: "codex", state: "running" }));
    await emit(upgrade({ runtime: "codex", state: "failed", reason: "the Codex installer failed (exit status 1)" }));
    fireEvent.click(screen.getByTestId("runtime-upgrade-restart"));
    await flush();
    await emit(upgrade({ runtime: "codex", state: "running", fromVersion: "0.171.0" }));
    await emit(upgrade({ runtime: "codex", state: "failed", reason: "could not read the version" }));
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("升級 Codex");
  });

  it("under an upgrade that failed before it ran, it stays an upgrade", async () => {
    mount(undefined, "codex", "upgrade");
    await flush();
    await emit(upgrade({ runtime: "codex", state: "failed", reason: "could not read the Codex version before the upgrade" }));
    expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("升級 Codex");
  });
});
