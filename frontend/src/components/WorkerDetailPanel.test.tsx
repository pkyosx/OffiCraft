// The outsource-worker detail panel. Since T-f190 it MIRRORS the member detail
// panel: the SAME machine / Claude account / context% / est.$ / 最近操作 cards,
// fed by the worker DTO's runtime fold, PLUS the worker-specific bits — the
// codename, the ONE bound task on the identity card (the chat
// header's task line and the two-line clamped title), the owner 改機器 operation, and the
// worker-<id> tmux command.
//
// Rendered through OfficePage so the hash → resolve → panel chain is the REAL
// wiring, not a stub. Runtime facts and the four honest spawn states are driven
// by fixtures injected into the mock adapter (the same wire→view mapper the http
// adapter uses).
//
// jsdom scope note: these assertions are text/DOM presence + the real
// mock-adapter relocate round-trip. Pure visual styling (the stuck warn tint,
// the picker's dark theme) is NOT asserted here — jsdom does not compute it.

import { describe, it, expect, afterEach, beforeEach, vi, onTestFinished, type MockInstance } from "vitest";
import { act, render, fireEvent, screen, waitFor, configure, within } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { I18nProvider } from "../i18n";
import { api } from "../api";
import { zh } from "../i18n/locales/zh";
import { ApiError } from "../api/errors";
import { OfficePage } from "./OfficePage";
import { ReplyCardsProvider } from "../hooks/useReplyCards";
import { WorkerDetailPanel } from "./WorkerDetailPanel";
import {
  __resetMock,
  __injectMockTask,
  __injectMockChat,
  __injectMockOutsourceWorker,
  __injectMockTaskType,
  __injectMockMonitoringSession,
  __setMockMemberOnline,
  MOCK_FORCED_STOP_DISCONNECT_MS,
} from "../api/mock";
import type { TaskView, OutsourceWorkerView } from "../api/adapter";
import type { MachineView } from "../types";

let seq = 0;

function mkTask(over: Partial<TaskView>): TaskView {
  seq += 1;
  return {
    id: `task-${seq}`,
    taskNo: `T-${1000 + seq}`,
    title: `任務 ${seq}`,
    typeKey: "",
    description: "",
    status: "in_progress",
    priority: "mid",
    executorKind: "outsource",
    executorId: `ow-${seq}`,
    creatorId: "",
    dedupeKey: "",
    deps: [],
    waitingReason: "",
    duplicateOf: "",
    createdTs: Date.now() / 1000 - 3600,
    updatedTs: Date.now() / 1000 - 60,
    closedTs: null,
    progressDone: 0,
    progressTotal: 0,
    steps: [],
    ...over,
  };
}

function mkWorker(over: Partial<OutsourceWorkerView>): OutsourceWorkerView {
  seq += 1;
  return {
    id: `ow-${seq}`,
    codename: `O-${seq}`,
    model: "Opus 4.6",
    effort: "high",
    status: "active",
    taskId: `task-${seq}`,
    taskTitle: "",
    taskStatus: "in_progress",
    createdTs: Date.now() / 1000 - 600,
    // T-f190 runtime fold — honest defaults (nothing reported): the mapper's
    // null/"" shape. Individual tests override the fields under test.
    presence: undefined,
    machine: "",
    desiredMachineId: "",
    account: null,
    contextPct: null,
    cost: null,
    bankedCost: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpReason: "",
    lastOpAt: null,
    creatorId: "",
    delegatedBy: "",
    ...over,
  };
}

// The 更改 dialog's mount has been measured at ~1060ms here, 60ms past
// dom-testing-library's 1000ms asyncUtilTimeout default. Nothing about the
// panel is slow on purpose; the default is simply too tight for this subtree.
// Kept UNDER vitest's own 5000ms testTimeout on purpose: at 5000 the two race
// and vitest wins, so the timeout below reports "Test timed out" and the
// diagnostic in openSettingsDialog never gets to say what it saw (measured).
const SETTINGS_DIALOG_TIMEOUT_MS = 3000;
configure({ asyncUtilTimeout: SETTINGS_DIALOG_TIMEOUT_MS });

/** Absence probe. `findByTestId` can only prove presence; a "the cell is gone"
 * assertion needs a query that RESOLVES TO NULL instead of throwing, or the
 * test cannot tell "not rendered" from "rendered but unmatched". */
function queryTestId(root: ParentNode, testId: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

/** Click 更改 and wait for the settings dialog to actually mount.
 *
 * Every test below pokes at controls INSIDE that dialog, so this is the front
 * guard they lacked: on a red the message says whether the dialog node is in
 * the DOM, which tells "the wait was too short" apart from "it never
 * rendered" — the two need opposite fixes. */
async function openSettingsDialog(
  findByTestId: (testId: string) => Promise<HTMLElement>,
): Promise<HTMLElement> {
  fireEvent.click(await findByTestId("worker-detail-change"));
  try {
    return await findByTestId("worker-detail-settings-dialog");
  } catch (err) {
    const inDom = queryTestId(document.body, "worker-detail-settings-dialog");
    throw new Error(
      `worker-detail-settings-dialog did not appear within ` +
        `${SETTINGS_DIALOG_TIMEOUT_MS}ms of clicking 更改. At timeout it was ` +
        (inDom
          ? "PRESENT in the DOM — it rendered LATE, so the wait is what is too short."
          : "ABSENT from the DOM — it never rendered, so this is not a timing problem.") +
        ` Underlying: ${(err as Error).message}`,
    );
  }
}

/** Make `over` a worker that is AWAKE and self-reporting `model` (+ effort).
 *
 * The 模型/思考強度 cells read the SELF-REPORTED pair off the worker's own
 * durable columns, and only while it is awake (owner ruling `rc-8a129bc3a188`,
 * option [1] — the member panel's rule, adopted here). A fixture that merely
 * CONFIGURES a worker leaves both cells at the honest dash, and so does a
 * reported value on a worker that is not up. Tests whose subject is something
 * else (the runtime cells, the absence of an in-place editor, the dialog
 * lifecycle) say "and it is running <model>" with this.
 *
 * 🔴 It deliberately does NOT land a monitoring session: a live session is not
 * a source for these two cells.
 */
function reporting(
  over: Partial<OutsourceWorkerView>,
  model: string,
  effort = "high",
): Partial<OutsourceWorkerView> {
  return { presence: "online", actualModel: model, actualEffort: effort, ...over };
}

/** Hold GET /api/machines until the returned `release()`, so a test can read
 * the panel while the machine registry is still loading and again once it
 * has landed. Call it after the fixtures are set: it snapshots the list now. */
async function holdMachineList(): Promise<() => Promise<void>> {
  const machines = await api.listMachines();
  let resolve!: (list: MachineView[]) => void;
  const held = new Promise<MachineView[]>((r) => {
    resolve = r;
  });
  vi.spyOn(api, "listMachines").mockReturnValue(held);
  return () =>
    act(async () => {
      resolve(machines);
    });
}

function renderOfficeAt(hash: string) {
  window.location.hash = hash;
  return render(
    <I18nProvider>
      <ReplyCardsProvider><OfficePage /></ReplyCardsProvider>
    </I18nProvider>,
  );
}

beforeEach(() => {
  __resetMock();
  window.location.hash = "";
  Element.prototype.scrollIntoView = vi.fn();
});

// Restore adapter spies even when the assertion that follows them throws — a
// per-test mockRestore() is skipped on failure and leaks a mocked rejection
// into the next test, turning one red into two and hiding which one is real.
afterEach(() => {
  vi.restoreAllMocks();
});

describe("WorkerDetailPanel — aligned real info (T-f190 item 1)", () => {
  it("shows the worker's REAL machine / account / context% / est.$ when reported", async () => {
    __injectMockTask(mkTask({ id: "t-1", taskNo: "T-9c21", title: "查帳單" }));
    __injectMockOutsourceWorker(
      mkWorker(
        reporting(
          {
            id: "ow-1",
            codename: "O-7",
            taskId: "t-1",
            taskTitle: "查帳單",
            presence: "online",
            machine: "Warden · mbp5",
            account: "team-a@corp",
            contextPct: 42,
            cost: 3.5,
          },
          "Opus 4.6",
        ),
      ),
    );

    const { findByTestId, container } = renderOfficeAt("#office/worker/ow-1");
    await findByTestId("worker-detail-task-line-ow-1");
    const text = container.textContent ?? "";
    expect(text).toContain("O-7");
    expect(text).toContain("Opus 4.6");
    // The aligned member-parity fields are PRESENT.
    expect(text).toContain("Claude Account");
    expect((await findByTestId("worker-detail-machine")).textContent).toBe(
      "Warden · mbp5",
    );
    expect(text).toContain("team-a@corp");
    expect((await findByTestId("worker-detail-context")).textContent).toBe(
      "42%",
    );
    expect((await findByTestId("worker-detail-cost")).textContent).toBe("$4");
  });

  it("shows the worker's status, makes the identity avatar open its four-slot editor, and keeps presence separate from activity", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        codename: "O-7",
        taskId: "t-1",
        presence: "online",
        avatarUrl: "/a/o7",
        avatarStateUrls: { waiting: "/a/o7-waiting" },
        activity: {
          state: "waiting",
          busySince: null,
          subagents: [],
          waits: [{ kind: "schedule", description: "每小時看 CI", nextTs: null, recurring: true }],
        },
      }),
    );
    __injectMockOutsourceWorker(mkWorker({ id: "ow-2", taskId: "t-1", presence: "online", activity: null }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-3", codename: "O-9", taskId: "t-1", presence: "stopped", activity: null }));

    const first = renderOfficeAt("#office/worker/ow-1");
    const card = await first.findByTestId("worker-detail-activity");
    expect(card.className).toBe("mp-cell mp-activity");
    expect(card.parentElement!.className).toBe("mp-runtime__cells");
    expect(card.previousElementSibling).toBeNull();
    expect(card.nextElementSibling!.contains(await first.findByTestId("worker-detail-context"))).toBe(true);
    expect(card.querySelector(".mp-activity__head")!.textContent).toBe("目前狀態");
    expect(Array.from(card.querySelector(".mp-activity__head")!.children).map((c) => c.className)).toEqual([
      "mp-activity__state-icon",
      "mp-card__title",
    ]);
    const stateIcon = card.querySelector(".mp-activity__state-icon")!;
    expect(stateIcon.getAttribute("aria-label")).toBe("等待中");
    expect(stateIcon.querySelector(".activity-icon__glyph--waiting")).not.toBeNull();
    expect(card.querySelector(".mp-activity__summary")).toBeNull();
    expect(
      Array.from(card.querySelectorAll(".mp-activity__row")).map((r) => r.textContent),
    ).toEqual(["主代理", "排程每小時看 CI重複"]);
    expect(card.querySelector(".mp-activity__row--main .activity-icon__glyph")!.className).toBe(
      "activity-icon__glyph activity-icon__glyph--idle",
    );
    const dot = await first.findByTestId("worker-detail-header-dot");
    expect(dot.closest(".presence-avatar")!.querySelector(".avatar__img")?.getAttribute("src")).toBe("/a/o7-waiting");
    expect(document.querySelector(".avatar-editor")).toBeNull();
    const avatarButton = within(dot.closest(".presence-avatar") as HTMLElement).getByRole("button", { name: "設定頭像" });
    fireEvent.click(avatarButton.querySelector(".avatar__img")!);
    const avatarDialog = screen.getByRole("dialog", { name: "頭像" });
    expect(
      Array.from(avatarDialog.querySelectorAll(".avatar-editor__label")).map((l) => l.textContent),
    ).toEqual(["預設", "閒置", "等待中", "工作中"]);
    expect(
      within(avatarDialog).getByRole("group", { name: "等待中" }).querySelector(".avatar__img")?.getAttribute("src"),
    ).toBe("/a/o7-waiting");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "頭像" })).toBeNull();
    expect(queryTestId(document.body, "worker-detail-task-line-ow-1")!.querySelector(".lifecycle-dot")).toBeNull();
    const icon = await first.findByTestId("worker-detail-identity-activity");
    expect(icon.nextElementSibling!.textContent).toBe("O-7");
    expect(icon.getAttribute("aria-label")).toBe("等待中");
    first.unmount();

    const second = renderOfficeAt("#office/worker/ow-2");
    await second.findByTestId("worker-detail-task-line-ow-2");
    expect(queryTestId(document.body, "worker-detail-activity")).toBeNull();
    expect(queryTestId(document.body, "worker-detail-identity-activity")).toBeNull();
    expect(queryTestId(document.body, "worker-detail-identity-activity-offline")).toBeNull();
    const unknown = await second.findByTestId("worker-detail-identity-activity-unknown");
    expect(unknown.hasAttribute("tabindex")).toBe(false);
    expect(unknown.getAttribute("aria-hidden")).toBe("true");
    expect(unknown.querySelector(".activity-icon__glyph--unknown svg")).not.toBeNull();
    fireEvent.mouseEnter(unknown);
    expect(screen.getByRole("tooltip").textContent).toBe("狀態未知");
    fireEvent.mouseLeave(unknown);
    expect(queryTestId(document.body, "worker-detail-context")).not.toBeNull();
    second.unmount();

    const third = renderOfficeAt("#office/worker/ow-3");
    const moon = await third.findByTestId("worker-detail-identity-activity-offline");
    expect(moon.nextElementSibling!.textContent).toBe("O-9");
    expect(moon.hasAttribute("tabindex")).toBe(false);
    expect(queryTestId(document.body, "worker-detail-identity-activity")).toBeNull();
  });

  it("without avatar upload handlers the identity avatar is a plain picture, not a button that opens the editor", async () => {
    const { findByTestId } = render(
      <I18nProvider>
        <WorkerDetailPanel
          worker={mkWorker({ id: "ow-1", taskId: "t-1", presence: "online", avatarUrl: "/a/o7" })}
          onBack={() => {}}
        />
      </I18nProvider>,
    );
    const avatarSlot = (await findByTestId("worker-detail-header-dot")).closest(".presence-avatar") as HTMLElement;
    expect(avatarSlot.querySelector(".avatar__img")?.getAttribute("src")).toBe("/a/o7");
    expect(within(avatarSlot).queryByRole("button")).toBeNull();
    expect(queryTestId(document.body, "avatar-settings-open")).toBeNull();
  });

  it("shows honest dashes, never fabricated values, when nothing reported", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1" }), // all runtime fields at honest empty
    );

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect((await findByTestId("worker-detail-machine")).textContent).toBe("—");
    expect((await findByTestId("worker-detail-context")).textContent).toBe("—");
    expect((await findByTestId("worker-detail-cost")).textContent).toBe("—");
  });
});

describe("WorkerDetailPanel — honest presence states (A案 P6 member vocabulary)", () => {
  // T-7526 (owner 2026-07-31): presence is read where its ONLY copy lives —
  // the identity card's LifecycleDot, whose
  // aria-label is the shared `office.presence.*` wording.
  async function presenceLabelFor(over: Partial<OutsourceWorkerView>) {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", ...over }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    return (await findByTestId("worker-detail-header-dot")).getAttribute(
      "aria-label",
    );
  }

  it("a waking worker that was never dispatched shows 機器 as —", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        status: "assigned",
        presence: "waking",
        machine: "",
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect((await findByTestId("worker-detail-machine")).textContent).toBe("—");
    expect(
      (await findByTestId("worker-detail-header-dot")).getAttribute("aria-label"),
    ).toBe(zh.office.presence.waking);
  });

  it.each([
    ["online", "Warden · mbp5"],
    ["waking", "Warden · mbp5"],
    ["stopping", "Warden · mbp5"],
    ["stopped", "—"],
    ["offline", "—"],
  ] as const)("a %s worker's 機器 cell reads %s", async (presence, cell) => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", presence, machine: "Warden · mbp5" }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect((await findByTestId("worker-detail-machine")).textContent).toBe(cell);
  });

  // owner 2026-07-31 (rc-b7d1c642f2d2): ONE verb for this action on BOTH
  // panels. The worker receipt said 啟動 while the wake button said 喚醒 — the
  // member panel had the identical split (see
  // MemberDetailPanel.lastop-reason.test.tsx), so fixing one alone leaves the
  // two panels disagreeing again.
  it("names the start op 喚醒 on the worker receipt too, matching the member panel", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        lastOp: "worker_start",
        lastOpOk: true,
        lastOpAt: 1_752_400_000,
      }),
    );
    const { container } = renderOfficeAt("#office/worker/ow-1");
    await waitFor(() => {
      expect(container.querySelector(".mp-lastop__verb")?.textContent).toBe("喚醒");
    });
  });

  // 喚醒 on a worker that is already running leaves it alone; that is the
  // press doing its job, so the receipt is ✓ with the amber note, the same as
  // the member panel. Read through the mock adapter's 喚醒 answer, so it covers
  // what the mock stores for that press as well as how the panel paints it.
  it("paints the note 喚醒 leaves on a running worker as ✓ 成功 with the amber note", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", presence: "online", machine: "Warden · mbp5" }),
    );
    await api.activateMember("ow-1");
    const { container, findByTestId } = renderOfficeAt("#office/worker/ow-1");

    const line = await findByTestId("worker-detail-lastop-reason");
    expect(line.className).toBe("mp-lastop__reason mp-lastop__reason--note");
    expect(line.textContent).toBe(
      "session_alive: it was already running — Wake left that session alone and " +
        "dispatched nothing. Its work, and any Accelerated stop or Refocus already under way on " +
        "it, are untouched. To end the current session and start a fresh one, press " +
        "Force stop first, then Wake",
    );
    expect(container.querySelector(".mp-lastop__head--ok")).not.toBeNull();
    expect(container.querySelector(".mp-lastop__head--fail")).toBeNull();
    expect(container.querySelector(".mp-lastop__icon")?.textContent).toBe("✓");
    expect(container.querySelector(".mp-lastop__verb")?.textContent).toBe("喚醒");
    expect(container.querySelector(".mp-lastop__result")?.textContent).toBe("成功");
  });

  it("離線: the dot reads 離線 and the structured reason survives the 狀態 cell's removal", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        status: "assigned",
        presence: "offline",
        machine: "Warden · mbp5",
        lastOpReason: "spawn_timeout: no active flip in 270s",
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect(
      (await findByTestId("worker-detail-header-dot")).getAttribute("aria-label"),
    ).toBe(zh.office.presence.offline);
    // 🔴 The one thing the 狀態 cell carried that the dot does NOT: WHY it is
    // grey. `lastOp` is blank here (a start that was never dispatched), so the
    // 最近操作 receipt card does not render at all — this is the only copy.
    expect(
      (await findByTestId("worker-detail-stuck-reason")).textContent,
    ).toContain("spawn_timeout");
    expect(queryTestId(document.body, "worker-detail-lastop-reason")).toBeNull();
  });

  it.each([
    [
      "codex_model_family_unavailable: this machine's Codex (version 0.153.4) lists no terra model; " +
        "available: gpt-6-astra, gpt-5.5",
      "codex_model_family_unavailable: 這台機器的 Codex（版本 0.153.4）沒有 terra 系列的型號，" +
        "可用：gpt-6-astra, gpt-5.5",
    ],
    [
      "machine_unavailable: machine 'm-server-self' runs a warden too old to resolve the Codex model " +
        "family 'sol' — upgrade that machine's warden, or set a full model id; no other machine is substituted",
      "machine_unavailable: 機器「m-server-self」上的 OffiCraft 程式是舊版，還不認得 Codex 型號系列 sol；" +
        "請更新那台機器上的 OffiCraft 程式，或改設完整的型號名稱。不會改派到其他機器",
    ],
    [
      "codex_not_logged_in: machine 'm-server-self' is not logged in to codex",
      "This server 未登入 Codex",
    ],
    [
      "claude_not_logged_in: machine 'm-server-self' is not logged in to claude",
      "This server 未登入 Claude",
    ],
  ])("離線 on a Codex model family, old-warden or not-logged-in refusal: the reason is worded in the viewer's language (%s)", async (reason, shown) => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        status: "assigned",
        presence: "offline",
        machine: "Warden · mbp5",
        lastOpReason: reason,
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const line = await findByTestId("worker-detail-stuck-reason");
    await waitFor(() => expect(line.textContent).toBe(shown));
  });

  it("最近操作 on a not-logged-in refusal names the machine by its display name", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        status: "active",
        presence: "online",
        machine: "Warden · mbp5",
        lastOp: "start",
        lastOpOk: false,
        lastOpAt: 1_752_400_000,
        lastOpReason: "codex_not_logged_in: machine 'm-server-self' is not logged in to codex",
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const line = await findByTestId("worker-detail-lastop-reason");
    await waitFor(() => expect(line.textContent).toBe("This server 未登入 Codex"));
  });

  it("運行中: presence online reads the online label", async () => {
    expect(await presenceLabelFor({ status: "active", presence: "online" })).toBe(
      zh.office.presence["online-awake"],
    );
  });

  // owner 2026-07-31:「為什麼從不同進入頁面會有不同的顯示方式?不是應該要一致嗎」
  // A released worker is reachable from exactly two entries — the chat room and
  // the detail panel — and both must say the SAME sentence from the SAME leaf.
  it("released: the panel says 已結案 in the SAME words the chat room uses, with no task line, delegator or task card", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", status: "released" }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const released = await findByTestId("worker-detail-released");
    expect(within(released).queryByTestId("worker-detail-task-line-ow-1")).toBeNull();
    expect(within(released).queryByTestId("worker-detail-header-task-title")).toBeNull();
    expect(released.querySelector(".mp-worker-task")).toBeNull();
    for (const gone of ["委託人", "委託任務"]) {
      expect(released.textContent, gone).not.toContain(gone);
    }
    // 🔴 The SAME leaf the chat header reads — asserted against the dictionary,
    // not against a literal copied into this test. A second string added for the
    // panel would still satisfy a hard-coded literal here; it cannot satisfy this.
    expect(
      (await findByTestId("worker-detail-released-sub")).textContent,
    ).toBe(zh.office.outsource.releasedSub);
    // The lifecycle affordances are gone — every worker endpoint 404s on a
    // released worker, so any of them would be a dead affordance.
    expect(queryTestId(document.body, "worker-detail-change")).toBeNull();
    expect(queryTestId(document.body, "worker-detail-wake")).toBeNull();
    // T-ed79: the stop rung is a MemberActionButtons cell now, so the id that
    // proves its absence changed with it. A stale `worker-detail-stop` here
    // would be a vacuously-true assertion about an id nothing renders any more.
    // A released worker is on no rung at all, so every id the one ladder cell
    // can carry has to be absent — checking only 停止 would pass on a panel that
    // rendered the kill button.
    for (const id of [
      "member-action-stop",
      "member-action-accelerated-stop",
      "member-action-force-stop",
    ]) {
      expect(queryTestId(document.body, id), id).toBeNull();
    }
  });

  it("released vs merely OFFLINE are told apart, though both project the same grey dot", async () => {
    // 🔴 The negative control that makes the test above mean something.
    // `presence` is undefined for a released worker AND for one that was never
    // dispatched, so `presenceVisual` maps both to `offline` — the dot CANNOT
    // distinguish them. Without this case, "the panel says 已結案" would be
    // satisfiable by a panel that says it for every grey worker.
    __injectMockTask(mkTask({ id: "t-2" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-2",
        taskId: "t-2",
        status: "active",
        presence: "offline",
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-2");
    // The ordinary panel, NOT the released view…
    expect(
      (await findByTestId("worker-detail-header-dot")).getAttribute("aria-label"),
    ).toBe(zh.office.presence.offline);
    expect(queryTestId(document.body, "worker-detail-released")).toBeNull();
    // …and it says nothing about being released.
    expect(document.body.textContent).not.toContain(
      zh.office.outsource.releasedSub,
    );
    // The wake affordance IS there — a dead session is revivable; a released
    // worker is not. That difference is the whole point of telling them apart.
    await findByTestId("worker-detail-wake");
  });
});

describe("WorkerDetailPanel — no 委託人 and no 委託任務 card", () => {
  it.each([
    ["a member", "m-xiao", "小明"],
    ["the owner", "owner", ""],
    ["nobody", "", ""],
  ])("under a task created by %s, the panel names no delegator and carries no separate task card", async (_, creatorId, delegatedBy) => {
    __injectMockTask(mkTask({ id: "t-1", taskNo: "T-9c21", title: "查帳單", creatorId }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", taskTitle: "查帳單", creatorId, delegatedBy }),
    );
    const { findByTestId, container } = renderOfficeAt("#office/worker/ow-1");
    await findByTestId("worker-detail-task-line-ow-1");
    const text = container.textContent ?? "";
    for (const gone of ["委託人", "委託任務", "小明", "系統 Owner", "系統排程"]) {
      expect(text, gone).not.toContain(gone);
    }
    expect(container.querySelector(".mp-worker-task")).toBeNull();
    expect(container.querySelectorAll('[data-testid^="worker-detail-delegator"]')).toHaveLength(0);
  });
});

// ── T-7526: the panel is READ-ONLY and every setting goes through the 更改
// dialog (the member panel's shape since T-927a).
describe("WorkerDetailPanel — 設定改走喚醒區 (T-7526 parity)", () => {
  it("renders the 模型 and 機器 cells, with 更改 as the settings entry", async () => {
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker(reporting({ id: "ow-1", taskId: "t-1", model: "Opus 4.6" }, "Opus 4.6")),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const cell = await findByTestId("worker-detail-model-effort-cell");
    expect(cell.textContent).toContain("Opus 4.6");
    expect(await findByTestId("worker-detail-machine")).toBeTruthy();
    await findByTestId("worker-detail-change");
  });

  it("更改 clicked the moment the panel first appears opens the settings dialog", async () => {
    // The click lands in the commit that mounts the panel, before its passive
    // effects run: a mount effect closing the dialog would run after it.
    function ClickWhenMounted() {
      useLayoutEffect(() => {
        fireEvent.click(queryTestId(document.body, "worker-detail-change")!);
      }, []);
      return null;
    }
    const { findByTestId } = render(
      <I18nProvider>
        <WorkerDetailPanel
          worker={mkWorker({ id: "ow-1", taskId: "t-1", presence: "online" })}
          onBack={() => {}}
          onSetModel={async () => {}}
        />
        <ClickWhenMounted />
      </I18nProvider>,
    );
    await findByTestId("worker-detail-settings-dialog");
    // Let every pending effect and update settle before judging.
    await act(async () => {});
    expect(queryTestId(document.body, "worker-detail-settings-dialog")?.querySelector(".machine-picker__title")?.textContent).toBe(
      "更改",
    );
  });

  it("更改 → changing the machine reaches relocateMember and the 機器 cell adopts it", async () => {
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "online",
        machine: "",
        desiredMachineId: "",
      }),
    );
    const relocate = vi.spyOn(api, "relocateMember");
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    await openSettingsDialog(findByTestId);
    const select = (await findByTestId(
      "worker-detail-settings-machine",
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(
        Array.from(select.options).map((o) => o.value),
      ).toContain("warden-mbp5"),
    );
    fireEvent.change(select, { target: { value: "warden-mbp5" } });
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    // FIRED, not merely rendered: the adapter saw the call with the chosen id…
    await waitFor(() =>
      expect(relocate).toHaveBeenCalledWith("ow-1", "warden-mbp5"),
    );
    // …and the round-trip lands on the cell.
    await waitFor(async () =>
      expect((await findByTestId("worker-detail-machine")).textContent).toBe(
        "Warden · mbp5",
      ),
    );
  });

  it("a rejected submit keeps the dialog open and shows the server's own message", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", model: "Opus 4.6" }),
    );
    vi.spyOn(api, "patchMember").mockRejectedValue(
      new ApiError(
        "http 409 for PATCH /api/members/ow-1",
        409,
        "conflict",
        "這個外包已經被釋放了",
      ),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    await openSettingsDialog(findByTestId);
    const input = (await findByTestId("me-model-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "claude-opus-4-8" } });
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    expect((await findByTestId("worker-detail-settings-error")).textContent).toBe(
      "這個外包已經被釋放了",
    );
    // The dialog stays up so the owner can retry — a closed dialog would read
    // as a save that worked.
    await findByTestId("worker-detail-settings-dialog");
  });

  it("saves the launch settings BEFORE relocating, so the respawn uses the new model", async () => {
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", model: "Opus 4.6", desiredMachineId: "" }),
    );
    // A relocate kills the session and re-dispatches on the new machine, so a
    // relocate that goes first spawns on the OLD model and the owner's edit only
    // lands one respawn later.
    const order: string[] = [];
    vi.spyOn(api, "patchMember").mockImplementation(async (id) => {
      order.push("model");
      return (await api.getOutsourceWorker(id)) as never;
    });
    vi.spyOn(api, "relocateMember").mockImplementation(async (id) => {
      order.push("relocate");
      return (await api.getOutsourceWorker(id)) as never;
    });
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    await openSettingsDialog(findByTestId);
    const input = (await findByTestId("me-model-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "claude-opus-4-8" } });
    const select = (await findByTestId(
      "worker-detail-settings-machine",
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(Array.from(select.options).map((o) => o.value)).toContain(
        "warden-mbp5",
      ),
    );
    fireEvent.change(select, { target: { value: "warden-mbp5" } });
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    await waitFor(() => expect(order).toHaveLength(2));
    expect(order).toEqual(["model", "relocate"]);
  });

  it("closes an open dialog when the panel switches to another worker", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockTask(mkTask({ id: "t-2" }));
    __injectMockOutsourceWorker(
      mkWorker(reporting({ id: "ow-1", taskId: "t-1", model: "Opus 4.6" }, "Opus 4.6")),
    );
    __injectMockOutsourceWorker(
      mkWorker(reporting({ id: "ow-2", taskId: "t-2", model: "Sonnet 4.6" }, "Sonnet 4.6")),
    );
    const { findByTestId, queryByTestId, rerender } =
      renderOfficeAt("#office/worker/ow-1");
    await openSettingsDialog(findByTestId);

    // Neither caller passes a `key`, so this is a PROP change, not a remount: a
    // surviving dialog would still hold ow-1's draft and one confirm would write
    // those values onto ow-2.
    window.location.hash = "#office/worker/ow-2";
    window.dispatchEvent(new HashChangeEvent("hashchange"));
    rerender(
      <I18nProvider>
        <ReplyCardsProvider><OfficePage /></ReplyCardsProvider>
      </I18nProvider>,
    );
    // Positive control: the panel really did move to ow-2 …
    await waitFor(async () =>
      expect(
        (await findByTestId("worker-detail-model-effort-cell")).textContent,
      ).toContain("Sonnet 4.6"),
    );
    // … and it moved there with the dialog closed.
    expect(queryByTestId("worker-detail-settings-dialog")).toBeNull();
  });
});

describe("WorkerDetailPanel — worker-specific bits carry over", () => {
  it("shows the attach command the STATION served, verbatim (T-139)", async () => {
    // 🔴 A NAMESPACED station's command. The panel used to derive
    // `member-${worker.id}` itself and let the container wrap a hardcoded
    // `tmux -L officraft` around it — a third copy of a rule that is only right
    // on the unnamespaced station. Against a main-instance fixture that
    // re-derivation produces a byte-identical string, so this assertion would
    // pass with the defect back in place; the socket below is one no client can
    // reach.
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker({
      ...mkWorker({ id: "ow-1", taskId: "t-1" }),
      terminalAttachCommand: "tmux -L officraft-seth attach -t member-ow-1",
    });
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const copy = await findByTestId("worker-detail-copy");
    const cmd = copy
      .closest(".mp-terminal__row")
      ?.querySelector(".mp-terminal__cmd");
    expect(cmd?.textContent?.replace(/\s+/g, " ").trim()).toBe(
      "$ tmux -L officraft-seth attach -t member-ow-1",
    );
  });

  it("says the server provides none — and offers no copy — when it served none", async () => {
    // A pre-T-139 station: the field is absent on the wire → "" here. It NEVER
    // means "this worker has no session"; the field is served on every row.
    __injectMockTask(mkTask({ id: "t-2" }));
    __injectMockOutsourceWorker({
      ...mkWorker({ id: "ow-2", taskId: "t-2" }),
      terminalAttachCommand: "",
    });
    const { findByTestId, queryByTestId } = renderOfficeAt(
      "#office/worker/ow-2",
    );
    await findByTestId("worker-detail-no-command");
    expect(queryByTestId("worker-detail-copy")).toBeNull();
  });
});

// ── T-32e1/T-f190 lifecycle ops (換手 / 停止・喚醒 / 換 model) ──────────────────
// Rendered through OfficePage → the real mock-adapter round-trip (the mock models
// the server's observable outcome). jsdom scope: DOM presence + state transitions
// are asserted; pure styling (the refocus pulse tint) is NOT (jsdom does not
// compute it) — an honest "測不到" gap, not a decorative assertion.
describe("WorkerDetailPanel — identity card matches the worker chat header", () => {
  it("the identity card shows codename, the clickable task chip with the SHORT task-type label, then the task title clamped to two lines on its own line (no title line at all when the title is empty), and a real (online) dot", async () => {
    // The detail page's `worker` comes from the SAME useOutsourceWorkers() join
    // the roster reads (OfficePage.tsx) — taskTypeName/Key are derived there
    // from the task's typeKey + the registered manual, overwriting anything set
    // directly on the injected worker fixture. So exercising the real label
    // means registering the manual, not stubbing taskTypeName on the worker.
    __injectMockTaskType({
      typeKey: "tm-officraft-dev",
      displayName: "OffiCraft 開發",
      purpose: "",
    });
    __injectMockTask(
      mkTask({
        id: "t-1",
        taskNo: "T-e9f4",
        title: "Planning for big change",
        typeKey: "tm-officraft-dev",
      }),
    );
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        codename: "O-19",
        taskId: "t-1",
        taskNo: "T-e9f4",
        taskTitle: "Planning for big change",
        presence: "online",
      }),
    );
    const { findByTestId, findByText, unmount } = renderOfficeAt("#office/worker/ow-1");
    const header = await findByTestId("worker-detail-task-line-ow-1");
    await findByText("O-19");
    expect((await findByTestId("worker-detail-task-ow-1")).textContent).toBe("#T-e9f4");
    // The task line is the chat header's: chip then the short type label.
    expect(header.textContent).toBe("#T-e9f4OffiCraft 開發");
    // The third line is the title, clamped like the roster row, full text on hover.
    const title = await findByTestId("worker-detail-header-task-title");
    expect(title.className).toBe("current-task-title current-task-title--clamp");
    expect(title.textContent).toBe("Planning for big change");
    expect(title.getAttribute("data-hint")).toBe("Planning for big change");
    expect(title.parentElement).toBe(header.parentElement);
    expect(title.previousElementSibling).toBe(header);
    // Real presence: online → the shared lifecycle dot's ONLINE class (the
    // colour comes from --color-dot-online, never an inline literal).
    const dot = await findByTestId("worker-detail-header-dot");
    expect(dot.className).toBe("lifecycle-dot lifecycle-dot--online-awake");
    expect(dot.getAttribute("style")).toBeNull();
    // Clicking the chip routes to the bound task.
    fireEvent.click(await findByTestId("worker-detail-task-ow-1"));
    await waitFor(() => expect(window.location.hash).toBe("#tasks/t-1"));
    unmount();

    __injectMockTask(mkTask({ id: "t-2", taskNo: "T-e9f5", title: "", typeKey: "tm-officraft-dev" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-2", codename: "O-20", taskId: "t-2", taskNo: "T-e9f5", taskTitle: "", presence: "online" }),
    );
    const untitled = renderOfficeAt("#office/worker/ow-2");
    const untitledLine = await untitled.findByTestId("worker-detail-task-line-ow-2");
    expect(untitledLine.textContent).toBe("#T-e9f5OffiCraft 開發");
    expect(untitledLine.nextElementSibling).toBeNull();
    expect(untitled.queryByTestId("worker-detail-header-task-title")).toBeNull();
    expect(untitled.container.textContent).not.toContain("無當前任務");
  });

  it("a worker named after its task shows the open-task icon right after the name and only the task type under it, and the icon opens the task", async () => {
    __injectMockTaskType({ typeKey: "tm-officraft-dev", displayName: "OffiCraft 開發", purpose: "" });
    __injectMockTask(mkTask({ id: "T-1002", taskNo: "T-1002", title: "查帳單", typeKey: "tm-officraft-dev" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", codename: "T-1002", taskId: "T-1002", taskTitle: "查帳單", presence: "online" }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const line = await findByTestId("worker-detail-task-line-ow-1");
    expect(line.closest(".mp-identity__body")!.textContent).toBe("T-1002OffiCraft 開發查帳單");
    expect(line.textContent).toBe("OffiCraft 開發");
    const open = await findByTestId("worker-detail-task-ow-1");
    const name = open.previousElementSibling!;
    expect(name.textContent).toBe("T-1002");
    expect(name.getAttribute("data-hint")).toBe("T-1002");
    expect(open.closest(".mp-identity__line")).not.toBeNull();
    expect(open.getAttribute("aria-label")).toBe("開啟任務詳情");
    expect(open.querySelector("svg")).not.toBeNull();
    fireEvent.click(open);
    await waitFor(() => expect(window.location.hash).toBe("#tasks/T-1002"));
  });

  it("under a runtime login warning, the header's task line leads with one exclamation whose hover hint names the pending pair's machine like a current one", async () => {
    __injectMockTask(mkTask({ id: "t-1", taskNo: "T-e9f4" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "offline",
        runtimeLoginWarnings: [
          { machineId: "mac-2", machineName: "Mac Mini", runtime: "codex", pending: true },
        ],
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const header = await findByTestId("worker-detail-task-line-ow-1");
    const marks = within(header).getAllByTestId("runtime-login-warning");
    expect(marks).toHaveLength(1);
    expect(marks[0].hasAttribute("title")).toBe(false);
    fireEvent.mouseEnter(marks[0]);
    expect(Array.from(screen.getByRole("tooltip").children).map((l) => l.textContent)).toEqual([
      "Mac Mini 未登入 Codex",
      "可到「監控」頁的機器資訊，在 Codex 欄按版本號 →「登入」",
    ]);
    expect(marks[0].previousElementSibling).toBeNull();
  });

  it("under only a model-call warning, the header task line carries the exclamation naming that reason", async () => {
    __injectMockTask(mkTask({ id: "t-1", taskNo: "T-e9f4" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "online",
        runtimeLoginWarnings: [],
        modelCallWarnings: [
          {
            runtime: "codex",
            kind: "server",
            code: "serverOverloaded",
            resetsAt: null,
            sinceTs: 1_790_000_000,
            accountWide: false,
          },
        ],
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const header = await findByTestId("worker-detail-task-line-ow-1");
    const marks = within(header).getAllByTestId("runtime-login-warning");
    expect(marks).toHaveLength(1);
    fireEvent.mouseEnter(marks[0]);
    expect(screen.getByRole("tooltip").textContent).toBe("Codex 伺服器異常");
  });

  it("under a reported success 2 hours ago, the last-model-call row reads 2h 前; with none it reads the dash", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(1_790_000_000 * 1000));
    try {
      __injectMockTask(mkTask({ id: "t-1", taskNo: "T-e9f4" }));
      __injectMockTask(mkTask({ id: "t-2", taskNo: "T-e9f5" }));
      __injectMockOutsourceWorker(
        mkWorker({ id: "ow-1", taskId: "t-1", presence: "online", modelCallLastSuccessTs: 1_790_000_000 - 7200 }),
      );
      __injectMockOutsourceWorker(
        mkWorker({ id: "ow-2", taskId: "t-2", presence: "online", modelCallLastSuccessTs: null }),
      );
      const recent = renderOfficeAt("#office/worker/ow-1");
      expect((await recent.findByTestId("worker-detail-model-call-last-success")).textContent).toBe("2h 前");
      recent.unmount();
      const none = renderOfficeAt("#office/worker/ow-2");
      expect((await none.findByTestId("worker-detail-model-call-last-success")).textContent).toBe("—");
    } finally {
      vi.useRealTimers();
    }
  });

  it("header falls back to 自由代辦 when the task has no type (adhoc, blank typeKey)", async () => {
    __injectMockTask(
      mkTask({ id: "t-1", taskNo: "T-adhc", title: "隨手需求", typeKey: "" }),
    );
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        taskNo: "T-adhc",
        taskTitle: "隨手需求",
        presence: "online",
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const header = await findByTestId("worker-detail-task-line-ow-1");
    expect(header.textContent).toBe("#T-adhc自由代辦");
    expect((await findByTestId("worker-detail-header-task-title")).textContent).toBe("隨手需求");
  });

  // T-59d6: the header dot is the SAME shared LifecycleDot the rail row and the
  // 正職 roster render — so every non-online state gets its OWN colour class
  // (not one shared grey) and its own label. Asserting the exact class is what
  // makes a mutant that repaints any of these green go RED here too.
  it.each([
    ["online", "online-awake"],
    ["waking", "waking"],
    ["stopping", "stopping"],
    ["stopped", "stopped"],
    ["offline", "offline"],
    [undefined, "offline"],
  ] as ReadonlyArray<[OutsourceWorkerView["presence"], string]>)(
    "header dot for presence %s is the %s lifecycle dot",
    async (presence, visual) => {
      __injectMockTask(mkTask({ id: "t-1" }));
      __injectMockOutsourceWorker(
        mkWorker({ id: "ow-1", taskId: "t-1", presence }),
      );
      const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
      const dot = await findByTestId("worker-detail-header-dot");
      expect(dot.className).toBe(`lifecycle-dot lifecycle-dot--${visual}`);
      expect(dot.getAttribute("style")).toBeNull();
      if (presence !== "online") {
        expect(dot.className).not.toContain("online-awake");
      }
    },
  );
});

describe("WorkerDetailPanel — lifecycle ops (T-32e1/T-f190)", () => {
  it.each([
    ["online", false, "重新聚焦"],
    ["stopping", true, "僅線上可重新聚焦"],
    ["stopped", true, "僅線上可重新聚焦"],
    ["offline", true, "僅線上可重新聚焦"],
    ["waking", true, "僅線上可重新聚焦"],
  ] as const)(
    "refocus on a %s worker: disabled=%s, titled %s",
    async (presence, disabled, title) => {
      __injectMockTask(mkTask({ id: "t-1" }));
      __injectMockOutsourceWorker(
        mkWorker({ id: "ow-1", taskId: "t-1", presence }),
      );
      const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
      const btn = (await findByTestId("worker-detail-refocus")) as HTMLButtonElement;
      expect(btn.disabled).toBe(disabled);
      expect(btn.getAttribute("data-hint")).toBe(title);
    },
  );

  it("refocus round-trips: clicking online surfaces the sent acknowledgement and 上次重新聚焦, the member panel's label", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", presence: "online" }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-refocus"));
    // The mock stamps refocus_since; the panel keeps the persistent "sent" note.
    expect((await findByTestId("worker-detail-refocus-note")).textContent).toBe(
      "已送出重新聚焦 · 外包重生中…",
    );
    expect((await findByTestId("worker-detail-refocus-since")).textContent).toMatch(
      /^上次重新聚焦 \S/,
    );
  });

  // 🔴 REWRITTEN THREE TIMES FOR T-ed79. First for 「往正職靠：外包那顆改成優雅
  // 停止，強制殺移到第三顆按鈕」 — 停止 asks the worker to work its 〈停止〉, so
  // the worker stays alive in 停止中 and the row keeps offering what can still
  // end the wait. Then for owner 2026-08-21 「不是一開始就顯示三個按鈕」「按了才
  // 出現」: the escalations are REVEALED rather than greyed out, so this walks
  // the ladder instead of reading it off a fixed row. Then for owner 2026-08-22
  // 「同一個按鈕 升級的概念 不是不同按鈕」: what the walk finds at each step is
  // no longer "one MORE rung beside the last" but the SAME cell carrying the
  // next action — so the step that used to add 加速停止 to a row containing 停止
  // now REPLACES 停止 with it, and this test asserts that replacement.
  it("停止 → the worker goes 停止中 and the ladder cell UPGRADES to 加速停止, not to a second button", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", presence: "online" }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    // Live: 更改 ＋ the ONE ladder cell, side by side (owner 2026-07-31
    // 「左右並排」), and the ladder is the SAME component the member panel
    // renders, so the label and the upgrade order are 正職's by construction.
    const change = await findByTestId("worker-detail-change");
    const stop = await findByTestId("member-action-stop");
    expect(stop.textContent).toBe(zh.lifecycle.action.stop);
    // The rungs above are absent, not greyed out — and after 2026-08-22 there
    // is nowhere for them to be: the cell IS 停止 at this stage.
    expect(queryTestId(document.body, "member-action-accelerated-stop")).toBeNull();
    expect(queryTestId(document.body, "member-action-force-stop")).toBeNull();
    expect(stop.parentElement?.parentElement?.className).toContain(
      "mp-identity__buttons",
    );
    // 更改 is written FIRST so the row reads 更改 ＋ the ladder cell.
    expect(
      change.compareDocumentPosition(stop) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(stop);
    await waitFor(async () =>
      expect(
        (await findByTestId("worker-detail-header-dot")).getAttribute("aria-label"),
      ).toBe(zh.office.presence.stopping),
    );
    // The escalation now exists — it is the only thing that can end a wait with
    // no deadline — and it exists IN THE SLOT 停止 occupied, which is the
    // 2026-08-22 shape. 停止 is therefore gone rather than left beside it
    // (spent): the old premise, that the pressed rung stays put and the new one
    // takes a fresh slot, no longer holds. The rung ABOVE is still absent: a
    // stop that has not been put on a clock is not a kill waiting to happen.
    await findByTestId("member-action-accelerated-stop");
    expect(
      Array.from(
        document.querySelectorAll(".mp-identity__buttons button"),
      ).map((b) => [b.getAttribute("data-testid"), b.textContent]),
    ).toEqual([
      ["worker-detail-change", "更改"],
      ["member-action-accelerated-stop", "加速停止"],
    ]);
  });

  // 強制停止 is the rung that still kills, and it is the only one behind a
  // confirm — the click alone must reach no endpoint. Reaching it at all means
  // walking the whole ladder, which is the point: 「強制停止應該是加速停止按下的
  // 狀態才可以按」. Since 2026-08-22 the walk happens in ONE slot, so each step
  // below also asserts that the rung below it is gone.
  it("強制停止 is reached only by upgrading through 加速停止, ASKS FIRST, then kills and collapses the row to 喚醒", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", presence: "online" }),
    );
    const force = vi.spyOn(api, "forceStopMember");
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    // Rung 1 → rung 2. `waitFor` on the ENABLED state is not incidental: a cell
    // that has just UPGRADED spends LADDER_ARM_MS inert so a repeat click on the
    // rung below cannot escalate for the owner (MemberActionButtons) — and after
    // 2026-08-22 that cooldown is the only thing that can, because the upgrade
    // lands under the finger that pressed the previous rung.
    fireEvent.click(await findByTestId("member-action-stop"));
    await waitFor(async () =>
      expect(
        (await findByTestId("member-action-accelerated-stop")).hasAttribute("disabled"),
      ).toBe(false),
    );
    // Still no kill button — the wind-down is open but not on a clock — and
    // 停止 has been upgraded away rather than left beside it.
    expect(queryTestId(document.body, "member-action-force-stop")).toBeNull();
    expect(queryTestId(document.body, "member-action-stop")).toBeNull();

    // Rung 2 → rung 3, in the same slot again.
    fireEvent.click(await findByTestId("member-action-accelerated-stop"));
    await waitFor(async () =>
      expect(
        (await findByTestId("member-action-force-stop")).hasAttribute("disabled"),
      ).toBe(false),
    );
    expect(queryTestId(document.body, "member-action-accelerated-stop")).toBeNull();

    fireEvent.click(await findByTestId("member-action-force-stop"));
    await findByTestId("worker-detail-force-stop-confirm");
    expect(force).not.toHaveBeenCalled();

    fireEvent.click(await findByTestId("worker-detail-force-stop-confirm-btn"));
    await waitFor(() => expect(force).toHaveBeenCalledWith("ow-1"));
    // Killed but not yet disconnected: the row reads 停止中 and the one ladder
    // button stays 強制停止 instead of falling back to 加速停止.
    await waitFor(async () =>
      expect(
        (await findByTestId("worker-detail-header-dot")).getAttribute("aria-label"),
      ).toBe(zh.office.presence.stopping),
    );
    expect(
      Array.from(document.querySelectorAll(".mp-identity__buttons button")).map((b) => [
        b.getAttribute("data-testid"),
        b.textContent,
      ]),
    ).toEqual([
      ["worker-detail-change", "更改"],
      ["member-action-force-stop", "強制停止"],
    ]);

    vi.advanceTimersByTime(MOCK_FORCED_STOP_DISCONNECT_MS);
    await waitFor(async () =>
      expect(
        (await findByTestId("worker-detail-header-dot")).getAttribute("aria-label"),
      ).toBe(zh.office.presence.stopped),
    );
    expect((await findByTestId("worker-detail-wake")).textContent).toBe(
      zh.lifecycle.action.spawn,
    );
    expect(queryTestId(document.body, "member-action-stop")).toBeNull();
  });

  it("喚醒 ASKS FIRST: it opens the settings dialog and reaches NO endpoint until confirmed", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "stopped",
        desiredState: "offline",
      }),
    );
    const restart = vi.spyOn(api, "activateMember");
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    // Nothing is open before the click — otherwise "the dialog is open after"
    // would be true no matter what the button does.
    expect(queryTestId(document.body, "worker-detail-settings-dialog")).toBeNull();

    fireEvent.click(await findByTestId("worker-detail-wake"));
    // 🔴 The dialog opened AND the wake endpoint was NOT reached: the whole
    // point of the ruling is that the click asks before it sends.
    await findByTestId("worker-detail-settings-dialog");
    expect(restart).not.toHaveBeenCalled();
    // The dialog says what the confirm will actually DO (喚醒, not 更改).
    expect(
      (await findByTestId("worker-detail-settings-confirm")).textContent,
    ).toBe(zh.lifecycle.action.spawn);

    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    await waitFor(() => expect(restart).toHaveBeenCalledWith("ow-1", undefined));
    // Accepting the prefilled values UNCHANGED must still wake — the no-edit
    // early-return belongs to 更改, never to 喚醒.
    await waitFor(async () =>
      expect(
        (await findByTestId("worker-detail-header-dot")).getAttribute("aria-label"),
      ).toBe(zh.office.presence.waking),
    );
  });

  it("喚醒's four cells are PRE-SEEDED with the worker's own current settings", async () => {
    // A live online machine must exist, or "the pin survived" is vacuously true:
    // a seed that PREFERS the first online machine has nothing to prefer.
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "offline",
        desiredState: "online",
        runtime: "codex",
        model: "gpt-5-codex",
        effort: "low",
        desiredMachineId: "m-asleep",
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-wake"));
    // owner 2026-07-31:「應該先預設跟原本一樣」— every one of the four.
    const runtime = (await findByTestId("me-runtime-select")) as HTMLSelectElement;
    const effort = (await findByTestId("me-effort-select")) as HTMLSelectElement;
    const machine = (await findByTestId(
      "worker-detail-settings-machine",
    )) as HTMLSelectElement;
    // codex runtime ⇒ the model field is the CodexModelSelect's free input.
    const model = (await findByTestId(
      "me-codex-model-select-input",
    )) as HTMLInputElement;
    expect(runtime.value).toBe("codex");
    expect(model.value).toBe("gpt-5-codex");
    expect(effort.value).toBe("low");
    expect(machine.value).toBe("m-asleep");
    // …and they are EDITABLE, not pinned (owner: 「不是釘死」). Changing the
    // runtime is the strongest proof: it is the cell a "seed it and freeze it"
    // reading would have locked hardest.
    fireEvent.change(runtime, { target: { value: "claude" } });
    expect(
      ((await findByTestId("me-runtime-select")) as HTMLSelectElement).value,
    ).toBe("claude");
    fireEvent.change(effort, { target: { value: "high" } });
    expect(
      ((await findByTestId("me-effort-select")) as HTMLSelectElement).value,
    ).toBe("high");
    const input = (await findByTestId("me-model-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "claude-opus-4-8" } });
    expect(input.value).toBe("claude-opus-4-8");
  });

  it("喚醒 onto another machine stores the launch settings first, then sends ONE activate carrying the pin", async () => {
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "stopped",
        desiredState: "offline",
        model: "Opus 4.6",
        desiredMachineId: "",
      }),
    );
    const order: string[] = [];
    const setModel = vi
      .spyOn(api, "patchMember")
      .mockImplementation(async () => {
        order.push("model");
      });
    // A relocate on a worker whose stop has finished starts it on the spot, and
    // the activate after it would kill that session and start a second one.
    const relocate = vi.spyOn(api, "relocateMember");
    const realActivate = api.activateMember.bind(api);
    const restart = vi
      .spyOn(api, "activateMember")
      .mockImplementation(async (id, machineId) => {
        order.push("wake");
        return realActivate(id, machineId);
      });

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-wake"));
    const input = (await findByTestId("me-model-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "claude-opus-4-8" } });
    const select = (await findByTestId(
      "worker-detail-settings-machine",
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(Array.from(select.options).map((o) => o.value)).toContain(
        "warden-mbp5",
      ),
    );
    const target = "warden-mbp5";
    fireEvent.change(select, { target: { value: target } });
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));

    await waitFor(() => expect(order).toHaveLength(2));
    expect(setModel).toHaveBeenCalledWith(
      "ow-1",
      expect.objectContaining({ model: "claude-opus-4-8" }),
    );
    expect(relocate.mock.calls).toStrictEqual([]);
    expect(restart.mock.calls).toStrictEqual([["ow-1", "warden-mbp5"]]);
    // 🔴 The wake is LAST. Waking first boots the OLD model and the owner's
    // edit only lands one respawn later.
    expect(order).toEqual(["model", "wake"]);
    // The activate alone stored the pin.
    expect((await api.getOutsourceWorker("ow-1")).desiredMachineId).toBe(
      "warden-mbp5",
    );
  });

  it("opening 喚醒 on a worker pinned to a SLEEPING machine never silently re-pins it", async () => {
    // The defect this rule exists for: seeding the machine cell with "the first
    // ONLINE machine" makes machineChanged unconditionally true for a worker
    // parked on a machine that is merely asleep — so editing the MODEL moves it.
    // 🔴 The online machine is REQUIRED, not scenery: with an empty registry the
    // buggy seed falls through to the pin anyway and this test passes on the
    // defect. There must be somewhere else to be re-pinned TO.
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "stopped",
        desiredState: "offline",
        model: "Opus 4.6",
        desiredMachineId: "m-asleep",
      }),
    );
    const relocate = vi.spyOn(api, "relocateMember");
    const restart = vi.spyOn(api, "activateMember");
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-wake"));
    // The sleeping pin is still the selected value (and offered, disabled) —
    // not swapped for whichever machine happens to be up.
    const select = (await findByTestId(
      "worker-detail-settings-machine",
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(Array.from(select.options).map((o) => o.value)).toContain(
        "warden-mbp5",
      ),
    );
    expect(select.value).toBe("m-asleep");
    // …and it really is OFFERED, labelled 離線 and disabled. Asserting the
    // selected value alone is not enough: a list that dropped the pin, or kept
    // it selectable, both leave `select.value` reading "m-asleep" while the
    // owner is one click from winding the worker onto a machine with no warden.
    // (The rule is the SHARED `machineOptions`; the member panel's twin
    // assertion is in MemberDetailPanel.relocate.test.tsx.)
    const asleep = Array.from(select.options).find(
      (o) => o.value === "m-asleep",
    )!;
    expect(asleep).toBeTruthy();
    expect(asleep.textContent).toBe("m-asleep（離線）");
    expect(asleep.disabled).toBe(true);
    // Edit ONLY the model, then confirm.
    fireEvent.change((await findByTestId("me-model-input")) as HTMLInputElement, {
      target: { value: "claude-opus-4-8" },
    });
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    await waitFor(() => expect(restart).toHaveBeenCalledTimes(1));
    // 🔴 Positive control on the TARGET, not on "something happened": ONE wake
    // went out with no machine in it, and nothing else that could move him.
    expect(restart.mock.calls).toStrictEqual([["ow-1", undefined]]);
    expect(relocate.mock.calls).toStrictEqual([]);
  });

  it("換 model: 更改 → save persists the new model via the adapter", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", model: "Opus 4.6", presence: "online" }),
    );
    const setModel = vi.spyOn(api, "patchMember");
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    // The ONE settings entry (T-7526) — the model cell itself is read-only.
    await openSettingsDialog(findByTestId);
    // The shared ModelEffortEditor's free custom-model input (data-testid pinned).
    const input = (await findByTestId("me-model-input")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "claude-opus-4-8" } });
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    // The endpoint was actually REACHED with the edited value…
    await waitFor(() =>
      expect(setModel).toHaveBeenCalledWith(
        "ow-1",
        expect.objectContaining({ model: "claude-opus-4-8" }),
      ),
    );
    // …and the panel adopts it after the member refetch. Read back
    // from the DIALOG, not the 模型 cell: since T-e12c that cell states the
    // SELF-REPORTED model, which does not change just because a new launch
    // intent was stored (the running session is still on the old one until it
    // respawns). The dialog is where the configured value lives, so that is
    // where "the save landed and the UI adopted it" is honestly observable.
    await openSettingsDialog(findByTestId);
    await waitFor(async () =>
      expect(
        ((await findByTestId("me-model-input")) as HTMLInputElement).value,
      ).toBe("claude-opus-4-8"),
    );
  });
  it.each([
    [
      "online",
      "worker-detail-change",
      "按下後，它會先把手上的事收尾，再用新設定重新開起來。" +
        " 上方顯示的是目前實際使用的模型，可能和這裡的設定不同。",
    ],
    [
      "stopping",
      "worker-detail-change",
      "按下後會存下新設定，它停下後會用新設定重新開起來。",
    ],
    ["stopped", "worker-detail-wake", "按下後會用這些設定開起來。"],
    ["offline", "worker-detail-wake", "按下後會用這些設定開起來。"],
    [
      "waking",
      "worker-detail-change",
      "按下後會存下新設定：換了機器會移到新機器、用新設定重新開起來；只換型號、執行環境或思考強度，下次開起來才生效。" +
        " 上方顯示的是目前實際使用的模型，可能和這裡的設定不同。",
    ],
  ] as const)(
    "%s worker, dialog opened by %s → the settings note reads %s",
    async (presence, opener, note) => {
      __injectMockTask(mkTask({ id: "t-1" }));
      __injectMockOutsourceWorker(
        mkWorker({
          id: "ow-1",
          taskId: "t-1",
          presence,
          desiredState:
            presence === "stopping" || presence === "stopped" ? "offline" : "online",
          actualModel: "Opus 4.6",
        }),
      );
      const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
      fireEvent.click(await findByTestId(opener));
      expect(
        (await findByTestId("worker-detail-settings-note")).textContent,
      ).toBe(note);
    },
  );

  it.each([
    [
      "stopped",
      "worker-detail-wake",
      "Once confirmed, it starts with these settings.",
    ],
    [
      "waking",
      "worker-detail-change",
      "Once confirmed, the new settings are saved: a new machine moves it there and restarts it with the new settings; a new model, runtime or effort alone takes effect the next time it starts.",
    ],
  ] as const)(
    "in English, a %s worker's dialog opened by %s → the settings note reads %s",
    async (presence, opener, note) => {
      localStorage.setItem("oc.language", "en");
      try {
        __injectMockTask(mkTask({ id: "t-1" }));
        __injectMockOutsourceWorker(
          mkWorker({
            id: "ow-1",
            taskId: "t-1",
            presence,
            desiredState: presence === "stopped" ? "offline" : "online",
          }),
        );
        const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
        fireEvent.click(await findByTestId(opener));
        expect(
          (await findByTestId("worker-detail-settings-note")).textContent,
        ).toBe(note);
      } finally {
        localStorage.removeItem("oc.language");
      }
    },
  );

  it("a wake that dispatched nothing shows 這次沒有送出喚醒指令 with its two steps", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", presence: "stopped", desiredState: "offline" }),
    );
    const wake = vi
      .spyOn(api, "activateMember")
      .mockResolvedValue({ activationPending: true });
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-wake"));
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    const alert = await findByTestId("worker-detail-wake-undispatched");
    expect(wake).toHaveBeenCalledWith("ow-1", undefined);
    expect(
      Array.from(alert.querySelectorAll("strong, p, li")).map((e) => e.textContent),
    ).toEqual([
      "這次沒有送出喚醒指令",
      "這次沒有送出喚醒，系統會在背景自動重試。",
      "可能是目標機器沒有連線——到「監控」看它是否在線。",
      "也可能是前一次喚醒還在重試中——請看這位成員的「最近操作」。",
    ]);
  });

  it("a wake that went out raises no alert", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", presence: "stopped", desiredState: "offline" }),
    );
    const wake = vi
      .spyOn(api, "activateMember")
      .mockResolvedValue({ activationPending: false });
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-wake"));
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    await waitFor(() =>
      expect(queryTestId(document.body, "worker-detail-settings-dialog")).toBeNull(),
    );
    expect(wake).toHaveBeenCalledWith("ow-1", undefined);
    expect(queryTestId(document.body, "worker-detail-wake-undispatched")).toBeNull();
  });

  async function moveToSeedWarden(
    findByTestId: (testId: string) => Promise<HTMLElement>,
    opener: string,
  ) {
    fireEvent.click(await findByTestId(opener));
    const select = (await findByTestId(
      "worker-detail-settings-machine",
    )) as HTMLSelectElement;
    await waitFor(() =>
      expect(Array.from(select.options).map((o) => o.value)).toContain(
        "warden-mbp5",
      ),
    );
    fireEvent.change(select, { target: { value: "warden-mbp5" } });
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    await waitFor(() =>
      expect(queryTestId(document.body, "worker-detail-settings-dialog")).toBeNull(),
    );
  }

  it("a move on a running worker that dispatched nothing shows 這次沒有送出搬移指令 with its two steps", async () => {
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-1", presence: "online", desiredState: "online" }),
    );
    const relocate = vi
      .spyOn(api, "relocateMember")
      .mockResolvedValue({ relocationPending: true, relocationDeferred: false });
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    await moveToSeedWarden(findByTestId, "worker-detail-change");
    expect(relocate).toHaveBeenCalledWith("ow-1", "warden-mbp5");
    const alert = await findByTestId("worker-detail-relocate-undispatched");
    expect(
      Array.from(alert.querySelectorAll("strong, p, li")).map((e) => e.textContent),
    ).toEqual([
      "這次沒有送出搬移指令",
      "新機器已經指定好了，但這一次沒有派出搬移指令 —— 要收下這道指令的機器沒有連上。背景會繼續重試。",
      "到「監控」看得到哪幾台機器不在線 —— 這道指令送不出去，就是因為要收下它的那一台沒有連上。",
      "等那台機器連上，背景重試就會把這次搬移送出去 —— 不必重按，新指定的機器已經存下來了。",
    ]);
  });

  it("the wake alert goes away once the worker leaves 已停止", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    const worker = mkWorker({
      id: "ow-1",
      taskId: "t-1",
      presence: "stopped",
      desiredState: "offline",
    });
    __injectMockOutsourceWorker(worker);
    vi.spyOn(api, "activateMember").mockResolvedValue({ activationPending: true });
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-wake"));
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));
    await findByTestId("worker-detail-wake-undispatched");

    worker.presence = "waking";
    __injectMockOutsourceWorker(mkWorker({ id: "ow-other", taskId: "t-1" }));
    await waitFor(() =>
      expect(queryTestId(document.body, "worker-detail-wake-undispatched")).toBeNull(),
    );
  });

  it("the relocate alert goes away once the worker is running on the pinned machine, and stays away after it drifts off", async () => {
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    const worker = mkWorker({
      id: "ow-1",
      taskId: "t-1",
      presence: "online",
      desiredState: "online",
      desiredMachineId: "m-server-self",
      machine: "m-server-self",
      actualMachine: "m-server-self",
    });
    __injectMockOutsourceWorker(worker);
    vi.spyOn(api, "relocateMember").mockImplementation(async (_id, machineId) => {
      worker.desiredMachineId = machineId;
      __injectMockOutsourceWorker(mkWorker({ id: "ow-pin", taskId: "t-1" }));
      return { relocationPending: true, relocationDeferred: false };
    });
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    await moveToSeedWarden(findByTestId, "worker-detail-change");
    await findByTestId("worker-detail-relocate-undispatched");

    worker.machine = "warden-mbp5";
    worker.actualMachine = "warden-mbp5";
    __injectMockOutsourceWorker(mkWorker({ id: "ow-other", taskId: "t-1" }));
    await waitFor(() =>
      expect(
        queryTestId(document.body, "worker-detail-relocate-undispatched"),
      ).toBeNull(),
    );
    worker.machine = "m-server-self";
    worker.actualMachine = "m-server-self";
    __injectMockOutsourceWorker(mkWorker({ id: "ow-other-2", taskId: "t-1" }));
    await waitFor(async () =>
      expect((await findByTestId("worker-detail-machine-pending")).textContent).toBe(
        "→ 要換到 Warden · mbp5",
      ),
    );
    expect(
      queryTestId(document.body, "worker-detail-relocate-undispatched"),
    ).toBeNull();
  });

  it.each([
    ["worker-detail-wake-undispatched", "stopped", "worker-detail-wake"],
    ["worker-detail-relocate-undispatched", "online", "worker-detail-change"],
  ] as const)(
    "%s does not follow the owner onto another worker",
    async (alertId, presence, opener) => {
      __setMockMemberOnline("warden-mbp5", true);
      __injectMockTask(mkTask({ id: "t-1" }));
      __injectMockTask(mkTask({ id: "t-2" }));
      __injectMockOutsourceWorker(
        mkWorker({
          id: "ow-1",
          codename: "O-FIRST",
          taskId: "t-1",
          presence,
          desiredState: presence === "online" ? "online" : "offline",
        }),
      );
      __injectMockOutsourceWorker(
        mkWorker({
          id: "ow-2",
          codename: "O-SECOND",
          taskId: "t-2",
          presence: "stopped",
          desiredState: "offline",
        }),
      );
      vi.spyOn(api, "activateMember").mockResolvedValue({ activationPending: true });
      vi.spyOn(api, "relocateMember").mockResolvedValue({
        relocationPending: true,
        relocationDeferred: false,
      });
      const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
      await moveToSeedWarden(findByTestId, opener);
      await findByTestId(alertId);

      window.location.hash = "#office/worker/ow-2";
      fireEvent(window, new HashChangeEvent("hashchange"));
      await waitFor(() =>
        expect(document.body.textContent).toContain("O-SECOND"),
      );
      expect(queryTestId(document.body, alertId)).toBeNull();
    },
  );

  it.each([
    [
      "a running worker's move deferred behind its wind-down",
      { presence: "online", desiredState: "online" },
      "worker-detail-change",
      { relocationPending: true, relocationDeferred: true },
    ],
    [
      "a stopping worker's move queued behind the stop",
      { presence: "stopping", desiredState: "offline" },
      "worker-detail-change",
      { relocationPending: true, relocationDeferred: false },
    ],
  ] as const)("%s raises no alert", async (_name, state, opener, receipt) => {
    __setMockMemberOnline("warden-mbp5", true);
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1", ...state }));
    const relocate = vi.spyOn(api, "relocateMember").mockResolvedValue(receipt);
    vi.spyOn(api, "activateMember").mockResolvedValue({ activationPending: false });
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    await moveToSeedWarden(findByTestId, opener);
    expect(relocate).toHaveBeenCalledWith("ow-1", "warden-mbp5");
    expect(queryTestId(document.body, "worker-detail-relocate-undispatched")).toBeNull();
    expect(queryTestId(document.body, "worker-detail-wake-undispatched")).toBeNull();
  });

  it.each([
    ["a stopped worker", { presence: "stopped", desiredState: "offline" }],
    ["a dead-session worker", { presence: "offline", desiredState: "online" }],
  ] as const)(
    "%s woken onto another machine gets ONE activate carrying it, and no alert",
    async (_name, state) => {
      __setMockMemberOnline("warden-mbp5", true);
      __injectMockTask(mkTask({ id: "t-1" }));
      __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1", ...state }));
      const relocate = vi.spyOn(api, "relocateMember");
      const wake = vi
        .spyOn(api, "activateMember")
        .mockResolvedValue({ activationPending: false });
      const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
      await moveToSeedWarden(findByTestId, "worker-detail-wake");
      expect(wake.mock.calls).toStrictEqual([["ow-1", "warden-mbp5"]]);
      expect(relocate.mock.calls).toStrictEqual([]);
      expect(queryTestId(document.body, "worker-detail-relocate-undispatched")).toBeNull();
      expect(queryTestId(document.body, "worker-detail-wake-undispatched")).toBeNull();
    },
  );

  it.each([
    ["deactivateMember", "member-action-stop", { presence: "online" }],
    [
      "acceleratedStopMember",
      "member-action-accelerated-stop",
      { presence: "stopping", desiredState: "offline" },
    ],
  ] as const)(
    "a rejected %s says 操作失敗，請稍後重試",
    async (method, testId, state) => {
      __injectMockTask(mkTask({ id: "t-1" }));
      __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1", ...state }));
      vi.spyOn(api, method).mockRejectedValue(new Error("http 500"));
      const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
      expect(queryTestId(document.body, "worker-detail-stop-error")).toBeNull();
      fireEvent.click(await findByTestId(testId));
      expect((await findByTestId("worker-detail-stop-error")).textContent).toBe(
        "操作失敗，請稍後重試",
      );
    },
  );

  it("a retry of a rejected 停止 clears 操作失敗，請稍後重試", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1", presence: "online" }));
    const stop = vi
      .spyOn(api, "deactivateMember")
      .mockRejectedValueOnce(new Error("http 500"))
      .mockResolvedValueOnce(undefined);
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("member-action-stop"));
    await findByTestId("worker-detail-stop-error");
    await waitFor(async () =>
      expect(
        ((await findByTestId("member-action-stop")) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    fireEvent.click(await findByTestId("member-action-stop"));
    await waitFor(() => expect(stop).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(queryTestId(document.body, "worker-detail-stop-error")).toBeNull(),
    );
  });

  it("a rejected 強制停止 closes its confirm and says 操作失敗，請稍後重試", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "stopping",
        desiredState: "offline",
        refocusOp: "accelerated_stop",
      }),
    );
    const force = vi
      .spyOn(api, "forceStopMember")
      .mockRejectedValue(new Error("http 500"));
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("member-action-force-stop"));
    fireEvent.click(await findByTestId("worker-detail-force-stop-confirm-btn"));
    expect((await findByTestId("worker-detail-stop-error")).textContent).toBe(
      "操作失敗，請稍後重試",
    );
    expect(force).toHaveBeenCalledWith("ow-1");
    expect(queryTestId(document.body, "worker-detail-force-stop-confirm")).toBeNull();
  });
});

// ── T-ba6b convergence: the worker now renders through the SHARED
// AgentDetailPanel (same component + view model as the member), so these three
// assert the convergence-specific behaviour: the readable Claude account (with a
// negative control that no raw internal identifier reaches the page), the
// live+banked cost 口徑, and the initial-prompt preview with its honest caveat.
describe("WorkerDetailPanel — Claude Account is readable, raw keys never leak (T-ba6b)", () => {
  it("shows the resolved account name AND never renders a raw credential key / internal id", async () => {
    __injectMockTask(mkTask({ id: "t-1", taskNo: "T-9c21", title: "查帳單" }));
    __injectMockOutsourceWorker(
      mkWorker({
        // A distinctive raw-key-shaped id: if any card fell back to an internal
        // identifier for the account, this string would surface on the page.
        id: "ow-5e163893-a1b2-4c3d-raw-key",
        codename: "O-7",
        taskId: "t-1",
        taskTitle: "查帳單",
        presence: "online",
        account: "shawn-claude", // the server-resolved readable alias
      }),
    );
    const { findByTestId, container } = renderOfficeAt(
      "#office/worker/ow-5e163893-a1b2-4c3d-raw-key",
    );
    // POSITIVE CONTROL: the readable account name is present in its cell.
    expect((await findByTestId("worker-detail-account")).textContent).toBe(
      "shawn-claude",
    );
    // NEGATIVE: the raw internal identifier appears NOWHERE on the page — not in
    // the account cell, not the header, not the tmux command's rendered id chip.
    // (The tmux attach line legitimately contains worker-<id>; scope the raw-key
    // check to everything OUTSIDE the terminal command.)
    const text = container.textContent ?? "";
    expect(text).toContain("shawn-claude");
    const account = await findByTestId("worker-detail-account");
    expect(account.textContent).not.toContain("raw-key");
    const header = (await findByTestId("worker-detail-account")).closest(".mp")!.querySelector(".mp-identity")!;
    expect(header.textContent ?? "").not.toContain("raw-key");
  });

  it("renders an honest dash (never a raw key) when the account is unresolved", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      // account null = the server could resolve no alias/label; the panel must
      // show a bare dash, NEVER the raw telemetry key the server withheld.
      mkWorker({ id: "ow-1", taskId: "t-1", presence: "online", account: null }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect((await findByTestId("worker-detail-account")).textContent).toBe("—");
  });
});

describe("WorkerDetailPanel — cost 口徑 = live + banked (T-ba6b, member parity)", () => {
  it("sums the live session cost and the banked historical cost", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "online",
        cost: 2, // current live session
        bankedCost: 5, // banked across prior kill+respawn handovers
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    // 2 + 5 = 7 → formatCost → "$7" (NOT "$2": a converged panel must not drop
    // the banked spend — the pre-convergence worker panel showed live only).
    expect((await findByTestId("worker-detail-cost")).textContent).toBe("$7");
  });

  it("shows banked-only cost when there is no live session (handed-over worker)", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "waking",
        cost: null, // no live session yet
        bankedCost: 4,
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect((await findByTestId("worker-detail-cost")).textContent).toBe("$4");
  });
});

describe("WorkerDetailPanel — initial-prompt preview (T-ba6b)", () => {
  beforeEach(async () => {
    await api.patchServerSettings({ developerMode: true });
  });

  it("hides the initial-prompt and resume summary cards while developer mode is off", async () => {
    await api.patchServerSettings({ developerMode: false });
    __injectMockTask(mkTask({ id: "t-1", taskNo: "T-9c21", title: "查帳單對帳" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", codename: "O-42", taskId: "t-1", taskTitle: "查帳單對帳", presence: "online" }),
    );
    const { findByTestId, queryByTestId } = renderOfficeAt("#office/worker/ow-1");
    await findByTestId("mp-webhook-toggle");
    await act(async () => {});
    expect(queryByTestId("worker-detail-prompt-toggle")).toBeNull();
    expect(queryByTestId("mp-resume-toggle")).toBeNull();
  });

  it("expands to the boot-context preview and says it may differ from what was dispatched", async () => {
    __injectMockTask(
      mkTask({ id: "t-1", taskNo: "T-9c21", title: "查帳單對帳" }),
    );
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        codename: "O-42",
        taskId: "t-1",
        taskTitle: "查帳單對帳",
        presence: "online",
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    // Lazy-fetched on first expand (the mock re-assembles from current rows).
    fireEvent.click(await findByTestId("worker-detail-prompt-toggle"));
    const body = await findByTestId("worker-detail-prompt-body");
    // POSITIVE control: the real assembly landed, not an empty body — the two
    // shared slots a worker actually receives.
    await waitFor(() =>
      expect(body.textContent ?? "").toContain("Global Context"),
    );
    // seeds.ts 直接 import 真正的 seeds/boot_sequence.md（?raw），沒有第二份
    // 拷貝可以走鐘，所以這一行釘的是那份 seed 的 H1 逐字位元組。
    expect(body.textContent ?? "").toContain("Boot Steps");
    // T-4595: a worker's boot context is the staff fold minus the persona slot,
    // with no identity block, no task and no manual — so the codename and the
    // bound task title must not appear in the preview.
    expect(body.textContent ?? "").not.toContain("O-42");
    expect(body.textContent ?? "").not.toContain("查帳單對帳");
    const note = await findByTestId("worker-detail-prompt-note");
    expect(note.textContent ?? "").toBe(
      "這是依目前設定產生的預覽，可能和派工當下的內容不同。"
    );
  });

  // T-7526: the shared card's load lifecycle. `vm.prompt.fetch` is an inline
  // arrow OfficePage rebuilds on every render, so a repaint mid-read used to
  // cancel the read AND leave a "loaded" stamp behind — the card sat on
  // 「載入中…」 for good. The member half of this proof lives in
  // MemberDetailPanel.initial-prompt.test.tsx.
  it("still shows the prompt when the panel repaints while the read is in flight", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1" }));
    let land: (v: string) => void = () => {};
    const boot = vi
      .spyOn(api, "getWorkerBootContext")
      .mockImplementation(
        () => new Promise<string>((resolve) => (land = resolve)),
      );

    const { findByTestId, rerender } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-prompt-toggle"));
    // Positive control: the read really is under way, so the repaint below has
    // something to interrupt.
    expect(
      (await findByTestId("worker-detail-prompt-body")).textContent,
    ).toContain(zh.mp.promptLoading);

    // A repaint — an ordinary SSE delta is enough in the running app.
    rerender(
      <I18nProvider>
        <ReplyCardsProvider><OfficePage /></ReplyCardsProvider>
      </I18nProvider>,
    );
    land("外包啟動指示");

    await waitFor(async () =>
      expect(
        (await findByTestId("worker-detail-prompt-body")).textContent,
      ).toContain("外包啟動指示"),
    );
    // A repaint is not a reason to re-read either — the ONE read that was
    // already under way is the one that lands.
    expect(boot).toHaveBeenCalledTimes(1);
  });

  it("a failed read shows the error with a retry that actually re-reads", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1" }));
    const boot = vi
      .spyOn(api, "getWorkerBootContext")
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce("外包啟動指示");

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    fireEvent.click(await findByTestId("worker-detail-prompt-toggle"));
    const err = await findByTestId("worker-detail-prompt-error");
    expect(err.textContent).toContain(zh.mp.promptError);

    fireEvent.click(await findByTestId("worker-detail-prompt-retry"));
    await waitFor(async () =>
      expect(
        (await findByTestId("worker-detail-prompt-body")).textContent,
      ).toContain("外包啟動指示"),
    );
    expect(boot).toHaveBeenCalledTimes(2);
  });

  // The owner's actual symptom: 「關掉重開也救不回來」. The loaded stamp used to be
  // written when the read STARTED, so once a read had been fired the effect bailed
  // out for good — collapsing and re-expanding could not get past it either.
  it("re-expanding after a failed read reads again instead of resurrecting 載入中", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-1", taskId: "t-1" }));
    const boot = vi
      .spyOn(api, "getWorkerBootContext")
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce("外包啟動指示");

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const toggle = await findByTestId("worker-detail-prompt-toggle");
    fireEvent.click(toggle);
    await findByTestId("worker-detail-prompt-error");
    // Collapse, re-expand — the recovery path the owner actually tried.
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    await waitFor(async () =>
      expect(
        (await findByTestId("worker-detail-prompt-body")).textContent,
      ).toContain("外包啟動指示"),
    );
    expect(boot).toHaveBeenCalledTimes(2);
  });
});

// ── T-e12c: the 模型/思考強度 cell states what is RUNNING; the 更改／喚醒 dialog
// owns the SETTING. Owner ruling 2026-07-31:「成員面板以及監控台，一定要顯示
// 回報回來的狀態，不能顯示設定值」. The two halves are pinned together on
// purpose — the readout must never fall back to the configured pair, and the
// dialog must never seed from (and therefore save back) a telemetry value or a
// blank. The editor lives in the dialog (T-7526); these pin the RULE.
describe("WorkerDetailPanel — reported state vs configured launch intent (T-e12c)", () => {
  /** A worker that is awake and reporting a pair DIFFERENT from its configured
   * one — and, deliberately, a live monitoring session reporting a THIRD pair.
   *
   * 🔴 The session is there to be IGNORED. Until owner ruling
   * `rc-8a129bc3a188` (option [1]) it was the first source these two cells
   * read, ahead of the worker's own durable columns and with no awake gate. If
   * a future change reinstates it the readout below flips to the session's
   * values, and this fixture is what makes that a red rather than a shrug. */
  function liveWorkerReporting(over: Partial<OutsourceWorkerView> = {}) {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "online",
        model: "Opus 4.6",
        effort: "high",
        actualModel: "claude-sonnet-4.9",
        actualEffort: "low",
        ...over,
      }),
    );
    __injectMockMonitoringSession({
      id: "ow-1",
      name: "O-1",
      role: "",
      runtime: "claude",
      model: "session-only-model",
      effort: "max",
      machine: "",
      account: "",
      presence: "online",
      context_pct: null,
      cost: null,
      banked_cost: null,
      tokens: null,
    });
  }

  it("reads out the REPORTED model/effort while the dialog holds the configured pair", async () => {
    liveWorkerReporting();

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    const modelValue = (await findByTestId("worker-detail-model-value"))
      .textContent;
    expect(modelValue).toContain("claude-sonnet-4.9");
    // 🔴 …and it says WHOSE value that is. The tag is what keeps the row from
    // reading as the configured model the 更改 dialog edits, and this panel
    // grew it on owner ruling `rc-b8d219446b13` (option [0], 「兩邊都有」) — it
    // was the member panel's alone, with nothing anywhere pinning its absence
    // here as either a decision or an oversight.
    expect(modelValue).toContain(zh.mp.modelReportedTag);
    expect(
      (await findByTestId("worker-detail-effort-value")).textContent,
    ).toContain("low");
    // …and NOT the live monitoring session's pair, which is a different one
    // again and is not a source for either cell.
    expect(
      (await findByTestId("worker-detail-model-effort-cell")).textContent,
    ).not.toContain("session-only-model");

    // The setting lives in the 更改 dialog and is seeded from the WORKER, not
    // from what the session happens to be running.
    await openSettingsDialog(findByTestId);
    expect(
      ((await findByTestId("me-model-input")) as HTMLInputElement).value,
    ).toBe("Opus 4.6");
    expect(
      ((await findByTestId("me-effort-select")) as HTMLSelectElement).value,
    ).toBe("high");
  });

  it("blanks the readout when nothing was reported, even though the worker IS configured", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        presence: "online",
        model: "Opus 4.6",
        effort: "high",
      }),
    );

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect((await findByTestId("worker-detail-model-value")).textContent).toBe(
      "—",
    );
    expect((await findByTestId("worker-detail-effort-value")).textContent).toBe(
      "—",
    );
    // …and the configured pair is intact, just not on the readout: the dialog
    // still opens on it. A blank must never reach the save body either.
    await openSettingsDialog(findByTestId);
    expect(
      ((await findByTestId("me-model-input")) as HTMLInputElement).value,
    ).toBe("Opus 4.6");
    expect(
      ((await findByTestId("me-effort-select")) as HTMLSelectElement).value,
    ).toBe("high");
  });

  it("blanks the readout for a worker that is not awake, however much it once reported", async () => {
    // The half of the rule this panel did not have (owner ruling
    // `rc-8a129bc3a188`, option [1] — the member panel's gate, adopted here).
    // Reported columns are DURABLE: they survive the session that wrote them,
    // so without the gate a stopped worker keeps stating a model it is not
    // running. The live session below makes the old shape's answer visible —
    // it would have been read first, and no gate would have stopped it.
    liveWorkerReporting({ presence: "stopped" });

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect(
      (await findByTestId("worker-detail-model-value")).textContent,
    ).toBe("—");
    expect(
      (await findByTestId("worker-detail-effort-value")).textContent,
    ).toBe("—");
    // The dash is bare: a provenance tag beside nothing would claim a report
    // the panel is not showing.
    expect(
      (await findByTestId("worker-detail-model-effort-cell")).textContent,
    ).not.toContain(zh.mp.modelReportedTag);
  });

  it("keeps the readout on a worker that is only WAKING, which is awake too", async () => {
    liveWorkerReporting({ presence: "waking" });

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect(
      (await findByTestId("worker-detail-model-value")).textContent,
    ).toContain("claude-sonnet-4.9");
  });

  it("writes nothing when the dialog is confirmed unchanged, so no telemetry value can reach the save", async () => {
    liveWorkerReporting();
    const setModel = vi.spyOn(api, "patchMember");

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    await openSettingsDialog(findByTestId);
    // Seeded from the worker, so a no-edit confirm is a true no-op. Were the
    // dialog seeded from the REPORTED pair instead, launchChanged would be true
    // and this click would silently overwrite the owner's intent with telemetry.
    fireEvent.click(await findByTestId("worker-detail-settings-confirm"));

    await waitFor(async () =>
      expect(await findByTestId("worker-detail-change")).toBeTruthy(),
    );
    expect(setModel).not.toHaveBeenCalled();
    const workers = (await api.listMembers()).flatMap((m) => m.outsource ?? []);
    const saved = workers.find((w) => w.id === "ow-1")!;
    expect(saved.model).toBe("Opus 4.6");
    expect(saved.effort).toBe("high");
  });
});

// T-7f28 — the outsource panel had NO "changed, not applied yet" marks at all,
// not even for 機器, which the member panel has had all along. These pin the
// four cells it now carries, plus the no-clutter condition the owner attached
// to the request (「但又不想要畫面太雜亂」).
describe("WorkerDetailPanel — pending launch changes (T-7f28)", () => {
  const CELLS = ["runtime", "model", "effort", "machine"] as const;

  let listMachines: MockInstance<typeof api.listMachines>;
  beforeEach(() => {
    listMachines = vi.spyOn(api, "listMachines");
  });

  /** Settle the panel's GET /api/machines inside act. The machine-move hint is
   * withheld until it lands, so an assertion made before this reads the
   * loading state — and a "no hint" assertion passes vacuously. Only the
   * worker panel lists machines on this route, so the first call is its own. */
  async function machineListLoaded() {
    await waitFor(() => expect(listMachines).toHaveBeenCalled());
    await act(async () => {
      await Promise.all(listMachines.mock.results.map((r) => r.value));
    });
  }

  it("marks each cell whose reported value differs from the configured one", async () => {
    __injectMockTask(mkTask({ id: "t-1" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-1",
        runtime: "codex",
        model: "Opus 4.6",
        effort: "high",
        desiredMachineId: "warden-mbp5",
        actualRuntime: "claude",
        actualModel: "claude-sonnet-4-5",
        actualEffort: "low",
        machine: "",
        actualMachine: "warden-elsewhere",
      }),
    );

    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    expect(
      (await findByTestId("worker-detail-runtime-pending")).textContent,
    ).toContain("Codex");
    expect(
      (await findByTestId("worker-detail-model-pending")).textContent,
    ).toContain("Opus 4.6");
    expect(
      (await findByTestId("worker-detail-effort-pending")).textContent,
    ).toContain("high");
    expect(
      (await findByTestId("worker-detail-machine-pending")).textContent,
    ).toContain("Warden · mbp5");
    // The READOUTS stay on the reported side — the whole point is that the two
    // are legible as different things at the same time.
    expect((await findByTestId("worker-detail-runtime-value")).textContent).toBe(
      "Claude Code",
    );
  });

  it("adds nothing to the panel when every reported value already agrees, neither while the machine list loads nor after", async () => {
    __injectMockTask(mkTask({ id: "t-2" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-2",
        runtime: "claude",
        actualRuntime: "claude",
        model: "opus",
        actualModel: "claude-opus-5-5",
        effort: "high",
        actualEffort: "high",
        // 🔴 The pin is a raw id and `machine` may carry the machine's
        // registry name; a comparison that does not resolve both marks a
        // correctly placed worker as mid-relocation.
        desiredMachineId: "warden-mbp5",
        machine: "Warden · mbp5",
        actualMachine: "warden-mbp5",
      }),
    );
    const releaseMachineList = await holdMachineList();

    const { findByTestId, queryByTestId } = renderOfficeAt(
      "#office/worker/ow-1",
    );
    await findByTestId("worker-detail-task-line-ow-1");
    for (const cell of CELLS) {
      expect(queryByTestId(`worker-detail-${cell}-pending`)).toBeNull();
    }

    await releaseMachineList();
    for (const cell of CELLS) {
      expect(queryByTestId(`worker-detail-${cell}-pending`)).toBeNull();
    }
  });

  it("a worker mid-relocation shows no moving-to hint while the machine list loads, then names the destination by its display name", async () => {
    __setMockMemberOnline("warden-mbp5", true);
    __setMockMemberOnline("m-server-self", true);
    __injectMockTask(mkTask({ id: "t-7" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-7",
        presence: "online",
        desiredMachineId: "warden-mbp5",
        machine: "m-server-self",
        actualMachine: "m-server-self",
      }),
    );
    const releaseMachineList = await holdMachineList();

    const { findByTestId, queryByTestId } = renderOfficeAt("#office/worker/ow-1");
    await findByTestId("worker-detail-task-line-ow-1");
    expect(queryByTestId("worker-detail-machine-pending")).toBeNull();

    await releaseMachineList();
    expect((await findByTestId("worker-detail-machine-pending")).textContent).toBe(
      "→ 要換到 Warden · mbp5",
    );
  });

  it.each([
    ["online", "warden-mbp5", "warden-mbp5", "Warden · mbp5", null],
    ["waking", "warden-mbp5", "m-server-self", "Warden · mbp5", null],
    ["online", "m-server-self", "m-server-self", "This server", "→ 要換到 Warden · mbp5"],
    ["online", "a name since changed", "warden-mbp5", "Warden · mbp5", null],
    ["online", "a machine since removed", "m-removed", "a machine since removed", "→ 要換到 Warden · mbp5"],
    ["waking", "", "warden-mbp5", "—", null],
  ] as const)(
    "a %s worker pinned to warden-mbp5 (no alias), dispatched to %s, last landed on %s: 機器 reads %s, moving-to hint %s",
    async (presence, runningOn, landedOn, cell, movingTo) => {
      __setMockMemberOnline("warden-mbp5", true);
      __setMockMemberOnline("m-server-self", true);
      __injectMockTask(mkTask({ id: "t-4" }));
      __injectMockOutsourceWorker(
        mkWorker({
          id: "ow-1",
          taskId: "t-4",
          presence,
          desiredMachineId: "warden-mbp5",
          machine: runningOn,
          actualMachine: landedOn,
        }),
      );
      const { findByTestId, queryByTestId } = renderOfficeAt("#office/worker/ow-1");
      await findByTestId("worker-detail-machine");
      await machineListLoaded();
      expect((await findByTestId("worker-detail-machine")).textContent).toBe(cell);
      expect(
        queryByTestId("worker-detail-machine-pending")?.textContent ?? null,
      ).toBe(movingTo);
    },
  );

  it("two machines both named box: a worker pinned to one and running on the other shows → 要換到 box", async () => {
    __setMockMemberOnline("warden-mbp5", true);
    __setMockMemberOnline("m-server-self", true);
    await api.patchMachine("warden-mbp5", { displayName: "box" });
    await api.patchMachine("m-server-self", { displayName: "box" });
    __injectMockTask(mkTask({ id: "t-5" }));
    __injectMockOutsourceWorker(
      mkWorker({
        id: "ow-1",
        taskId: "t-5",
        presence: "online",
        desiredMachineId: "warden-mbp5",
        machine: "m-server-self",
        actualMachine: "m-server-self",
      }),
    );
    const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
    await waitFor(async () =>
      expect((await findByTestId("worker-detail-machine")).textContent).toBe("box"),
    );
    expect((await findByTestId("worker-detail-machine-pending")).textContent).toBe(
      "→ 要換到 box",
    );
  });

  it.each([
    [false, "→ 要換到 Warden · mbp5（離線）"],
    [true, "→ 要換到 Warden · mbp5"],
  ] as const)(
    "a worker pinned to warden-mbp5 (machine online: %s) and running elsewhere reads %s — the staff panel's wording",
    async (destinationOnline, movingTo) => {
      // Ticket item 6: the staff panel says the destination is 離線 here, so the
      // outsource panel must say it the same way (and say nothing when it is up).
      __setMockMemberOnline("warden-mbp5", destinationOnline);
      __setMockMemberOnline("m-server-self", true);
      __injectMockTask(mkTask({ id: "t-6" }));
      __injectMockOutsourceWorker(
        mkWorker({
          id: "ow-1",
          taskId: "t-6",
          presence: "online",
          desiredMachineId: "warden-mbp5",
          machine: "m-server-self",
          actualMachine: "m-server-self",
        }),
      );
      const { findByTestId } = renderOfficeAt("#office/worker/ow-1");
      await waitFor(async () =>
        expect((await findByTestId("worker-detail-machine-pending")).textContent).toBe(
          movingTo,
        ),
      );
    },
  );

  it("stays silent when the worker has reported nothing, rather than echoing the settings", async () => {
    // 🔴 The reason this ticket exists. `mkWorker` leaves every actual_* blank —
    // an unreported worker. Marking a pending change here would be a guess, and
    // showing the configured value as the readout (the old behaviour) would be
    // a claim that it is already running.
    __injectMockTask(mkTask({ id: "t-3" }));
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-1", taskId: "t-3", runtime: "codex", model: "Opus 4.6" }),
    );

    const { findByTestId, queryByTestId } = renderOfficeAt(
      "#office/worker/ow-1",
    );
    expect((await findByTestId("worker-detail-runtime-value")).textContent).toBe(
      "—",
    );
    await machineListLoaded();
    for (const cell of CELLS) {
      expect(queryByTestId(`worker-detail-${cell}-pending`)).toBeNull();
    }
  });
});

// ── the resume summary card (T-4595) ────────────────────────────────────────
//
// The owner released ONE member verb to workers — reading a worker's resume
// summary — so the outsource panel now renders the same 履歷摘要 card the staff
// panel does, from the same component.
//
// This test exists because NOTHING else covered the slot: swapping the panel's
// old notHere() placeholder for the real card turned zero tests red. A slot
// whose content no test asserts is a slot that can quietly go back to being
// empty.
//
// 🔴 THE SHELL IS NOT THE PAYLOAD. `mp-resume-body` renders in the ERROR state
// too (ResumeSummaryCard puts `mp-resume-error` INSIDE it), so a test that stops
// at "the container appeared" + "the spy was called with ow-r1" is satisfied by
// a card drawing 讀取喚醒快照失敗 — which is exactly what the mock produced
// before the `ow-` id was let through `findResumeSummaryTarget`. So the
// assertions below reach for the OVERVIEW GRID and the individual stat values,
// and they pin the worker's OWN numbers (its own chat line, its own bound task)
// rather than a shape any snapshot would satisfy.
describe("WorkerDetailPanel · 履歷摘要", () => {
  beforeEach(async () => {
    await api.patchServerSettings({ developerMode: true });
  });

  it("renders the shared resume summary card, and fetches only on expand", async () => {
    __injectMockTask(
      mkTask({
        id: "t-r1",
        taskNo: "T-4595",
        title: "履歷摘要",
        // This worker's OWN task. The mock's task block matches on executorId
        // alone (server parity — dal ListOpenTasksByExecutor filters on
        // executor_id and nothing else), so an executorKind gate reappearing
        // there would empty this list while everything else stayed green.
        executorId: "ow-r1",
      }),
    );
    __injectMockOutsourceWorker(
      mkWorker({ id: "ow-r1", codename: "O-9", taskId: "t-r1", taskTitle: "履歷摘要" }),
    );
    // One inbound line from THIS worker, so chatCount/chatChars are its own and
    // not a number every agent in the mock would share.
    __injectMockChat({
      id: "m-r1",
      from: "ow-r1",
      to: "owner",
      body: "回報",
      ts: Date.now() / 1000 - 30,
      attachments: [],
      replyCardId: null,
    });
    const spy = vi.spyOn(api, "getMemberResumeSummary");

    const { findByTestId, queryByTestId } = renderOfficeAt("#office/worker/ow-r1");
    const toggle = await findByTestId("mp-resume-toggle");

    // Collapsed: the card is there, the request is NOT. This half is the one
    // the staff panel's own comment calls a HARD REQUIREMENT — a panel that
    // pulls a wake snapshot on every open would make opening the panel
    // expensive for every agent in the roster.
    expect(queryByTestId("mp-resume-body")).toBeNull();
    expect(spy).not.toHaveBeenCalled();

    fireEvent.click(toggle);
    await findByTestId("mp-resume-body");
    // Fetched for THIS worker — an id mix-up would show a stranger's snapshot
    // under this worker's name, which reads as truth.
    expect(spy).toHaveBeenCalledWith("ow-r1");

    // The PAYLOAD arrived and was drawn: the overview grid only renders on the
    // success branch, and the error branch renders `mp-resume-error` instead.
    await findByTestId("mp-resume-overview");
    expect(queryByTestId("mp-resume-error")).toBeNull();

    // …and the numbers in it are THIS worker's snapshot, not an empty husk.
    expect((await findByTestId("mp-resume-stat-chatCount")).textContent).toBe("1");
    expect((await findByTestId("mp-resume-stat-tasksReturned")).textContent).toBe("1");
    expect((await findByTestId("mp-resume-stat-tasksOpenTotal")).textContent).toBe("1");
    // The bound task's own row, by its task number — the task block really
    // resolved to the row this worker executes.
    expect((await findByTestId("mp-resume-body")).textContent).toContain("T-4595");

    spy.mockRestore();
  });
});

describe("WorkerDetailPanel · 回呼端點", () => {
  it("creates an endpoint bound to THIS worker and lists it in the worker's own 回呼端點 card", async () => {
    __injectMockTask(mkTask({ id: "t-w1" }));
    __injectMockOutsourceWorker(mkWorker({ id: "ow-w1", taskId: "t-w1", presence: "online" }));
    const spy = vi.spyOn(api, "createWebhook");

    const { findByTestId, getByPlaceholderText } = renderOfficeAt("#office/worker/ow-w1");
    fireEvent.click(await findByTestId("mp-webhook-toggle"));
    fireEvent.click(await findByTestId("mp-webhook-add"));
    fireEvent.change(getByPlaceholderText(zh.mp.webhook.endpointIdPlaceholder), {
      target: { value: "ci-in" },
    });
    fireEvent.click(await findByTestId("mp-webhook-create"));

    await waitFor(() =>
      expect(spy).toHaveBeenCalledWith("ow-w1", {
        endpointId: "ci-in",
        purpose: "",
        platform: "generic",
      }),
    );
    await findByTestId("mp-webhook-stats-ci-in");
  });
});
