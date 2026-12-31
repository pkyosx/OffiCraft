import {
  Children,
  type FocusEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useI18n } from "../i18n";
import { ASSISTANT_ID } from "../lib/assistant";
import { taskTypeLabel } from "../lib/taskTypeLabel";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { api } from "../api";
import { ApiError, serverMessageOf } from "../api/errors";
import { formatBytes } from "../lib/bytes";
import { formatCost } from "../lib/cost";
import { AssistantNotice } from "./AssistantNotice";
import { ConfirmModal } from "./ConfirmModal";
import { formatDuration } from "../lib/duration";
import { useMembers } from "../hooks/useMembers";
import { useNowSeconds } from "../hooks/useNowSeconds";
import { useMonitoring } from "../hooks/useMonitoring";
import { useMachines } from "../hooks/useMachines";
import { useOutsourceWorkers } from "../hooks/useOutsourceWorkers";
import { useServerSettings } from "../hooks/useServerSettings";
import { browserChannelState } from "../channel/browserChannel";
import type {
  MonMachineView,
  MonAccountView,
  MonSessionView,
  Member,
  MachineView,
  RuntimeUpgradeRuntime,
  UninstallResultView,
  BootstrapResultView,
  CutoverEffect,
  MachineDiskUsageView,
  RuntimeLoginRuntime,
} from "../types";
import type { OutsourceWorkerView } from "../api/adapter";
import {
  joinSessionRuntime,
  findSessionFor,
  isReportingTelemetry,
} from "../lib/runtime";
import { roleSettingsOpener, useHashRoute } from "../lib/hashRoute";
import { Avatar } from "./Avatar";
import { memberDefaultAvatar } from "../lib/avatarKind";
import { DiskUsageBreakdown, DiskUsageCell } from "./DiskUsageCell";
import { InlineEdit } from "./InlineEdit";
import { InstantHint } from "./InstantHint";
import { MemberDetailPanel } from "./MemberDetailPanel";
import { PresenceAvatar } from "./PresenceAvatar";
import { PresenceBadge } from "./PresenceBadge";
import {
  CopyIcon,
  CheckIcon,
  CloseIcon,
  DownloadIcon,
  FileTextIcon,
  KeyIcon,
  LogOutIcon,
  PencilIcon,
  RefreshIcon,
  TrashIcon,
} from "./icons";
import { RuntimeActionMenu } from "./RuntimeActionMenu";
import { RuntimeLoginDialog } from "./RuntimeLoginDialog";
import { RuntimeUpgradeDialog } from "./RuntimeUpgradeDialog";
import { RuntimeLoginWarningMark, WarningMark } from "./RuntimeLoginWarningMark";
import { ChannelLegacyMemberMark, ChannelMachineMark } from "./ChannelMarks";
// The 歸零 pill on the account card is the SAME control as the one on the member
// panel — same look, same danger colour, same size — so it wears the `mp` block's
// class rather than a second copy of those rules under `mon`. Importing the
// sheet here is the repo's convention for borrowing a block (ResumeSummaryCard
// does the same): relying on some other component happening to have imported it
// is what makes a style silently disappear when that component is removed.
import "./member-detail.css";
import "./monitor.css";

export function MonitorPage() {
  const { t, msg } = useI18n();
  const { settings } = useServerSettings();
  const refreshSeconds = settings?.monitoringRefreshSeconds ?? 5;
  const { monitoring, refetch } = useMonitoring({ refreshSeconds });
  // The machine registry (GET /api/machines) is the source for the machines
  // panel identity + online + teardown target — NOT the monitoring telemetry.
  const { machines, refetch: refetchMachines } = useMachines({ refreshSeconds });
  // Inline-rename failure surface (e.g. server 422 on a blank/whitespace name).
  // Never silently swallow the PATCH rejection — show an honest banner.
  const [renameError, setRenameError] = useState<string | null>(null);
  // What 清理 in the 磁碟 menu did, until the owner closes it.
  const [cleanNotice, setCleanNotice] = useState<string | null>(null);
  // 帳號詳情 modal target (T-a9a7): the account whose real identity (key /
  // email / org / cost) is being inspected; null = closed. Same
  // target-state pattern as the uninstall/delete modals below.
  const [detailAccount, setDetailAccount] = useState<MonAccountView | null>(
    null
  );
  // The roster is the join source for a session's effort badge + the member the
  // detail panel needs. subscribeEvents inside each hook reconciles by refetch.
  const { members, loading: membersLoading, error: membersError, refetch: refetchMembers } = useMembers({ showsUnread: false });
  const assistant = members.find((m) => m.id === ASSISTANT_ID);
  async function askDiskCleanup(machine: MachineView) {
    const name = assistant?.name || ASSISTANT_ID;
    const action = msg.monitorDiskCleanAction(machine.displayName);
    let text: string;
    try {
      const outcome = await api.askDiskCleanupAssistant(machine.machineId);
      if (outcome === "sent") text = msg.assistantAskSent(name, action, msg.monitorDiskCleanNext(name));
      else if (outcome === "already_sent") text = msg.assistantAskAlreadySent(name, action, t.monitor.diskUsage.cleanUnchanged);
      else text = msg.assistantAskFailed(outcome);
    } catch (err) {
      text = msg.assistantAskFailed(serverMessageOf(err));
    }
    setCleanNotice(text);
  }
  // Outsource workers (O-xx) are ALSO live AI sessions — they burn context and
  // cost the same way members do (owner report 2026-07-19). This hook supplies
  // their IDENTITY (codename / avatar / bound task) and the row controls; their
  // TELEMETRY columns come from the monitoring `sessions` array below, which
  // now carries a row per worker under its own `ow-` id.
  const outsource = useOutsourceWorkers({ showsUnread: false });
  // The open member-detail rides on the URL hash (#monitor/member/<id>) so a
  // refresh restores it; a stale id self-heals (lookup below misses → list view).
  const [route, setRoute] = useHashRoute();
  const detailId = route.detailId ?? null;
  const setDetailId = (id: string | null) =>
    setRoute({ page: "monitor", detailId: id ?? undefined });

  // §3 AI 會話 column sort. `null` = nobody has picked a column yet, which is
  // the ONLY state that shows the historical 正職在前、外包在後 layout. It is
  // not reachable again by clicking (owner ruling: two states, 升 ↔ 降).
  const [sessionSort, setSessionSort] = useState<SessionSort | null>(null);

  // ── 新增機器 / 上線 (onboard) ── the "+新增機器" add entry sits BELOW the
  // machine table card (the entry is the only frame — never nested
  // inside the card's border); clicking it grows an INLINE editable row
  // (owner-aligned pattern, same as 角色誌's 新增角色定義): one machine-name
  // field — Enter/確認 creates the row, Esc/取消 collapses it back.
  const [onboardAdding, setOnboardAdding] = useState(false);
  const [onboardName, setOnboardName] = useState("");
  const [onboardBusy, setOnboardBusy] = useState(false);
  const [onboardError, setOnboardError] = useState<string | null>(null);
  // IME composition guard (same rule as InlineEdit): an Enter confirming a CJK
  // candidate must not submit the row.
  const onboardComposingRef = useRef(false);

  // ── install (安裝) ── the verb has TWO shapes by row kind, and they are NOT
  // equally dangerous — which is why neither the gating nor the wording is
  // shared between them:
  //   • the server-self row → an in-place bootstrap-on-server (see installSelf).
  //     OFFLINE: run directly, nothing is being replaced. ONLINE: it overwrites
  //     the warden currently in service and every member on that box drops —
  //     irreversible, so it goes through `bootstrapConfirmTarget` first.
  //   • every other (remote) machine → a SINGLE uniform copy-command dialog
  //     (`installTarget`): show the command, run it on that machine. Opening it
  //     fetches the boot command once (a fresh one-time claim code; earlier codes
  //     stay valid until they expire) and installs nothing. No confirm: a
  //     second click that guards nothing only trains the owner to click through
  //     the one above, which does guard something.
  const [installTarget, setInstallTarget] = useState<MachineView | null>(null);
  // The server-self reinstall-over-a-live-warden confirm target; null = closed.
  const [bootstrapConfirmTarget, setBootstrapConfirmTarget] =
    useState<MachineView | null>(null);
  // The in-place bootstrap-on-server result for the server-self row (POST
  // /bootstrap-here): {ok, exitCode, log}; on !ok the `log` (failure reason, e.g.
  // the one-warden guard) is surfaced verbatim — never swallowed. `bootstrapTarget`
  // marks the machine acted on so the result block below the table names it.
  const [bootstrapTarget, setBootstrapTarget] = useState<MachineView | null>(
    null
  );
  const [bootstrapBusy, setBootstrapBusy] = useState(false);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);
  const [bootstrapResult, setBootstrapResult] =
    useState<BootstrapResultView | null>(null);

  // ── uninstall (解除安裝) state ── the "uninstall" verb → POST
  // /api/machines/{id}/uninstall: drive the uninstall RPC to the warden (runs
  // `ocwarden uninstall` on its box). ONLINE-ONLY (an offline machine has nothing
  // to uninstall). A HOST-mutating remote action → confirm first. The record is
  // KEPT (re-installable) — the row does NOT drop; the machine goes offline once
  // the warden reports the receipt. The result carries {dispatched}.
  const [uninstallTarget, setUninstallTarget] = useState<MachineView | null>(
    null
  );
  // Guard: when members are still ACTUALLY ONLINE on the machine, clicking
  // uninstall opens THIS warning dialog first (advise taking them offline)
  // instead of the plain confirm. Proceed runs the same uninstall; a machine
  // whose agents are all offline keeps the direct-to-confirm behavior.
  const [uninstallWarnTarget, setUninstallWarnTarget] =
    useState<MachineView | null>(null);
  const [uninstallBusy, setUninstallBusy] = useState(false);
  const [uninstallError, setUninstallError] = useState<string | null>(null);
  const [uninstallResult, setUninstallResult] = useState<{
    machine: MachineView;
    result: UninstallResultView;
  } | null>(null);

  // ── delete (刪除) state ── the "delete" verb → DELETE /api/machines/{id}: a PURE
  // roster soft-delete (delete ≠ uninstall ≠ stop). It removes the machine record;
  // it does NOT tear the warden off the box (that is uninstall). A destructive
  // action → confirm first; on success the row drops (refetch). The result carries
  // {removed}.
  const [deleteTarget, setDeleteTarget] = useState<MachineView | null>(null);
  const [loginTarget, setLoginTarget] = useState<{
    machine: MachineView;
    runtime: RuntimeLoginRuntime;
    loggedIn: boolean;
  } | null>(null);
  const [upgradeTarget, setUpgradeTarget] = useState<{
    machine: MachineView;
    runtime: RuntimeUpgradeRuntime;
    asked: "install" | "upgrade";
  } | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Live session telemetry is the SAME source the "AI 會話" rows below read.
  const sessions = monitoring?.sessions ?? [];

  const rosterDetail = detailId
    ? members.find((m) => m.id === detailId)
    : undefined;
  // Join the live session's context/cost onto the member so the detail panel
  // shows the SAME value as the session row (same source, never divergent).
  const detail = rosterDetail
    ? joinSessionRuntime(rosterDetail, sessions)
    : undefined;

  // Clicking a session row opens the SAME member-detail panel the office uses,
  // wired to the SAME api mutations (activate/refocus/rename → refetch).
  if (detail) {
    return (
      <MemberDetailPanel
        member={detail}
        onBack={() => setDetailId(null)}
        onOpenRoleSettings={roleSettingsOpener(detail.role)}
        onActivate={async (machineId) => {
          // Return the result (T-7fa1) — the Monitor entry renders the SAME
          // MemberDetailPanel, so it must feed it the same verdict.
          const result = await api.activateMember(detail.id, machineId);
          try {
            await refetchMembers();
          } catch {
            /* the verdict outlives a failed refresh (NIT-4) */
          }
          return result;
        }}
        // 改機器 (placement only): re-pin the member's desired machine and let the
        // server reconcile a live member onto it — NEVER wakes the member (never
        // touches desired_state), unlike onActivate. Mirrors OfficePage's
        // MemberDetailPanel entry; the Monitor entry was the only member-detail
        // surface still missing it. Refetch via THIS page's roster hook
        // (refetchMembers) so the new pin surfaces the same way every other
        // action here reconciles — not OfficePage's own refetch().
        onRelocate={async (machineId) => {
          const result = await api.relocateMember(detail.id, machineId);
          try {
            await refetchMembers();
          } catch {
            /* the verdict outlives a failed refresh (NIT-4) */
          }
          return result;
        }}
        // Graceful stop / cancel-wake (retains the row). Refetch and let
        // server-driven presence surface stopping → stopped. Same stop/force-stop
        // capability the office entry offers — the shared MemberDetailPanel must
        // behave identically no matter which entry opened it.
        onDeactivate={async () => {
          await api.deactivateMember(detail.id);
          // The stop is dispatched; only the refresh can still fail (NIT-4 again).
          try {
            await refetchMembers();
          } catch (e) {
            console.warn(
              "MonitorPage: post-deactivate refetch failed (the stop was sent)",
              e
            );
          }
        }}
        // Force-stop (immediate kill): the LAST rung — the robust STOP goes to
        // the warden now.
        // 加速停止 — the MIDDLE rung of 停止 → 加速停止 → 強制停止. Puts the
        // wind-down that is already open on the server's clock and tells the
        // member; it is NOT a kill, so the member can still finish early.
        onAcceleratedStop={async () => {
          await api.acceleratedStopMember(detail.id);
          // Same rung, same split: the clock is already running server-side.
          try {
            await refetchMembers();
          } catch (e) {
            console.warn(
              "MonitorPage: post-accelerated-stop refetch failed (the stop was sent)",
              e
            );
          }
        }}
        onForceStop={async () => {
          await api.forceStopMember(detail.id);
          // The kill has gone out — a failed refresh must not read as a live member.
          try {
            await refetchMembers();
          } catch (e) {
            console.warn(
              "MonitorPage: post-force-stop refetch failed (the kill was sent)",
              e
            );
          }
        }}
        onRefocus={async () => {
          await api.refocusMember(detail.id);
          // The refocus is delivered whatever the roster read does.
          try {
            await refetchMembers();
          } catch (e) {
            console.warn(
              "MonitorPage: post-refocus refetch failed (the refocus was sent)",
              e
            );
          }
        }}
        // 成本歸零 (T-53, owner-only + irreversible; the panel confirms first).
        // Both refetches: the figure the cockpit renders is folded from the
        // monitoring read, not the roster row, so refetching members alone
        // would leave the old number on screen.
        onResetCost={async () => {
          await api.resetMemberCost(detail.id);
          // Both, and either of them may fail without unmaking the 歸零 above — which
          // is irreversible, so a false failure invites a second confirmation of it.
          try {
            await Promise.all([refetchMembers(), refetch()]);
          } catch (e) {
            console.warn(
              "MonitorPage: post-cost-reset refetch failed (the cost was cleared)",
              e
            );
          }
        }}
        onRename={async (name) => {
          await api.patchMember(detail.id, { name });
          // The name is stored; the roster read only repaints it.
          try {
            await refetchMembers();
          } catch (e) {
            console.warn(
              "MonitorPage: post-rename refetch failed (the name was saved)",
              e
            );
          }
        }}
        onUpdateAvatar={async (file, state) => {
          await api.updateMemberAvatar(detail.id, file, state);
          // The avatar is uploaded whatever the roster read does next.
          try {
            await refetchMembers();
          } catch (e) {
            console.warn(
              "MonitorPage: post-avatar-upload refetch failed (the avatar was saved)",
              e
            );
          }
        }}
        onRemoveAvatar={async (state) => {
          await api.removeMemberAvatar(detail.id, state);
          // And the removal is equally done before this read is sent.
          try {
            await refetchMembers();
          } catch (e) {
            console.warn(
              "MonitorPage: post-avatar-remove refetch failed (the avatar was removed)",
              e
            );
          }
        }}
      />
    );
  }

  const dash = t.monitor.dash;
  // `machines` is the registry (useMachines) — the machines panel's source.
  const accounts = monitoring?.accounts ?? [];
  // Hardware telemetry per host (Monitor §2 fold). We JOIN it onto each registry
  // machine so one row carries identity/online/actions (registry) AND CPU/RAM/
  // POWER (telemetry). The telemetry card's `machine` key IS the host machine-id
  // (the warden's own id, e.g. `m-server-self`) — the SAME value as the registry
  // row's `machineId`. So the join key is `machineId` directly; we do NOT bounce
  // through the warden member's `desiredMachineId` (which is empty for a warden that
  // hosts itself → that stale indirection made every hardware cell show dash).
  // No telemetry for a machine → hardware columns show dash (the row NEVER
  // disappears; regression #1 was the whole hardware block being dropped).
  const monMachines = monitoring?.machines ?? [];
  const hwByHost = new Map(monMachines.map((mm) => [mm.machine, mm]));

  // Roster rows carry machine and account names.
  const rereadRosterNames = () => {
    refetchMembers().catch((e) =>
      console.warn("MonitorPage: post-rename roster read failed (the rename was saved)", e),
    );
  };

  // Rename a machine/account display label: PATCH (by stable id) then refetch
  // monitoring for the fresh label (the PATCH returns a narrow alias, not a row —
  // we never merge it in). On failure (server 422 on blank, etc.) show an honest
  // banner; InlineEdit already blocks empty/unchanged commits client-side.
  const renameMachine = (id: string, next: string) => {
    setRenameError(null);
    api
      .patchMachine(id, { displayName: next })
      .then(() => {
        rereadRosterNames();
        return refetchMachines();
      })
      .catch(() => setRenameError(t.monitor.renameError));
  };
  const renameAccount = (id: string, next: string) => {
    setRenameError(null);
    api
      .patchAccount(id, { displayName: next })
      .then(() => {
        rereadRosterNames();
        return refetch();
      })
      .catch(() => setRenameError(t.monitor.renameError));
  };

  // Collapse the inline onboard row back (Esc / 取消 / after a create).
  const resetOnboardRow = () => {
    setOnboardAdding(false);
    setOnboardName("");
    setOnboardError(null);
  };

  // Add a machine with the name typed in the inline row (blank → keep the row
  // open, nothing created). On success we refetch the registry so the new
  // machine surfaces as a new row (offline until its warden reports in). The
  // onboard result's boot_command is deliberately discarded — it is re-mintable
  // anytime via that row's Install (api.getMachineBootCommand).
  const addMachine = async () => {
    const name = onboardName.trim();
    if (onboardBusy || !name) return;
    setOnboardBusy(true);
    setOnboardError(null);
    try {
      await api.onboardMachine(name);
      // The machine is on the registry from here on. A failed registry read must
      // not land in the catch below as 新增失敗 — the owner would type the same
      // name again and meet the machine they just onboarded.
      try {
        await refetchMachines();
      } catch (e) {
        console.warn(
          "MonitorPage: post-onboard refetch failed (the machine was onboarded)",
          e
        );
      }
      resetOnboardRow();
    } catch {
      setOnboardError(t.monitor.machine.onboardError);
    } finally {
      setOnboardBusy(false);
    }
  };

  // Open the copy-command install dialog for a REMOTE (non-server-self) machine.
  const openInstall = (machine: MachineView) => {
    setInstallTarget(machine);
  };
  const closeInstall = () => {
    setInstallTarget(null);
  };

  // Install the server-self machine IN PLACE → POST bootstrap-here (owner/admin-agent HOST
  // action): the server installs the warden on itself. Run directly on click when
  // the machine is OFFLINE; while it is ONLINE the caller opens a confirm first
  // (bootstrapConfirmTarget) because that overwrites a live warden. A failed install is a REAL result (ok=false + log), NOT a thrown error —
  // only a transport/gate failure lands in catch.
  //
  // T-ba62: the log is KEPT ON SUCCESS TOO. It used to be discarded on the ok
  // branch, on the reasoning that "the row flipping online IS the signal" — but
  // the installer's most important output was a WARNING it emitted while still
  // exiting 0 (claude unresolvable), and that branch threw it away unread. So
  // "installed cleanly" and "installed with a warning that guarantees every
  // spawn will fail" rendered identically: no panel, no log, a green row. The
  // block below now shows both outcomes and labels which one it is; the owner
  // dismisses it.
  const installSelf = async (machine: MachineView) => {
    if (bootstrapBusy) return;
    setBootstrapTarget(machine);
    setBootstrapResult(null);
    setBootstrapError(null);
    setBootstrapBusy(true);
    try {
      const result = await api.bootstrapOnServer(machine.machineId);
      setBootstrapResult(result);
      if (result.ok) {
        // The warden is installed and `result` already says so on screen; the two
        // refreshes are separate and must not divert into the bootstrap catch.
        try {
          await Promise.all([refetchMachines(), refetchMembers()]);
        } catch (e) {
          console.warn(
            "MonitorPage: post-bootstrap refetch failed (the install was dispatched)",
            e
          );
        }
      }
    } catch (e) {
      // Surface the server's error detail (e.g. the 503 "ocwarden binary is
      // not available" reason) — a bare "request failed" hides the actual fix.
      const detail = e instanceof ApiError ? e.serverMessage : "";
      setBootstrapError(
        detail
          ? msg.machineBootstrapErrorDetail(detail)
          : t.monitor.machine.bootstrapError
      );
    } finally {
      setBootstrapBusy(false);
    }
  };

  // Confirm uninstall → POST /api/machines/{id}/uninstall (owner-only remote HOST
  // action): drive the uninstall RPC to the warden. The record is KEPT
  // (re-installable) — the row does NOT drop. A transport/gate failure lands in
  // catch (honest error banner). On success we surface the {dispatched} result and
  // refetch so the machine's online state (→ offline once the warden reports)
  // reconciles by refetch, never by an optimistic guess.
  // The real AI members ACTUALLY ONLINE on a machine right now (owner-decided
  // criterion, same as the server's 409 gate: live presence + observed
  // position — an offline member merely BOUND here via desiredMachineId never
  // counts, so an all-offline machine uninstalls/deletes without a warning).
  // The machine's own warden is excluded — it IS the machine.
  const membersOnMachine = (machineId: string) =>
    members.filter(
      (m) =>
        m.kind === "staff" && m.status === "online" && m.machine === machineId
    );

  // Machine mid-uninstall (①): the warden member still carries the one-shot
  // desired_state="uninstall" intent — the server consumes it (→ "offline")
  // the moment it observes the warden disconnect. Until then the row shows the
  // same in-progress treatment as installing: button re-labelled + disabled;
  // the member-delta refetch flips it back automatically.
  const uninstalling = (machineId: string) =>
    members.find((m) => m.id === machineId)?.desiredState === "uninstall";

  const runUninstall = async (machine: MachineView) => {
    if (uninstallBusy) return;
    setUninstallBusy(true);
    setUninstallError(null);
    try {
      const result = await api.uninstallMachine(machine.machineId);
      setUninstallResult({ machine, result });
      setUninstallTarget(null);
      setUninstallWarnTarget(null);
      // The uninstall RPC is dispatched (and `uninstallResult` is already set), so
      // a failed refresh must not overwrite that with 解除安裝失敗.
      try {
        await Promise.all([refetchMachines(), refetchMembers()]);
      } catch (e) {
        console.warn(
          "MonitorPage: post-uninstall refetch failed (the uninstall was dispatched)",
          e
        );
      }
    } catch {
      setUninstallError(t.monitor.machine.uninstallError);
    } finally {
      setUninstallBusy(false);
    }
  };

  const confirmUninstall = () => {
    if (!uninstallTarget) return;
    void runUninstall(uninstallTarget);
  };

  // Confirm delete → DELETE /api/machines/{id} (owner-only): a PURE roster
  // soft-delete (no warden command). On success the row drops (refetch). A
  // transport/gate failure lands in catch (honest error banner; the row stays).
  const confirmDelete = async () => {
    if (!deleteTarget || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await api.deleteMachine(deleteTarget.machineId);
      setDeleteTarget(null);
      // The row is deleted server-side; a failed refresh would otherwise claim it
      // is still there AND that the delete failed, both untrue.
      try {
        await Promise.all([refetchMachines(), refetchMembers()]);
      } catch (e) {
        console.warn(
          "MonitorPage: post-delete refetch failed (the machine was deleted)",
          e
        );
      }
    } catch {
      setDeleteError(t.monitor.machine.deleteError);
    } finally {
      setDeleteBusy(false);
    }
  };

  // "AI 會話" lists only real AI assistant sessions. A warden is a machine-layer
  // telemetry daemon (a script, not an AI) — its hardware already shows under
  // 機器資訊, so it must NOT appear here as if it were an AI agent (Seth's
  // warden≠LLM rule; the office roster is already filtered the same way in
  // OfficePage). A session with no roster match is left visible (honest: we
  // can't prove it's non-AI).
  //
  // Outsource workers are excluded HERE by their `ow-` id prefix rather than by
  // a roster lookup: their telemetry rides this same array, and the worker lane
  // below already renders them (with identity + controls a bare session row has
  // no way to draw). The prefix is the contract — a worker that happens to be
  // missing from the roster fold must not fall through into this lane and get
  // listed twice.
  //
  // T-14 項目 6 reviewed this filter and DELIBERATELY LEFT IT. It is not a
  // client-side patch over the duplicate `sessions` rows the merged roster read
  // could have produced — that duplicate is gone at the source (the monitoring
  // handler's own driver guard; server-side test
  // TestGetMonitoring_LiveContractorCountsAsOneAgentNotTwo asserts exactly one
  // row per contractor id). This filter answers a DIFFERENT question that is
  // still live: workers legitimately ride this array so the worker lane can
  // join their telemetry, and without the prefix test they would render in BOTH
  // lanes. Deleting it would be a regression with nothing to do with 項目 6.
  const aiSessions = sessions.filter((s) => {
    if (s.id.startsWith("ow-")) return false;
    const m = members.find((x) => x.id === s.id);
    return m?.kind !== "warden" && m?.kind !== "outsource";
  });

  // ── §3 AI 會話 — the two lanes as ONE list ────────────────────────────────
  // The member lane and the outsource lane are merged here so a column sort can
  // interleave them. Merging is NOT interleaving: with no column picked the
  // array is built member-lane-then-worker-lane, each lane in the order it
  // already had (the worker lane's own 任務建立時間 新→舊 sort lives in
  // useOutsourceWorkers and is preserved by construction), so the DEFAULT screen
  // shows the rows in exactly the previous ORDER. Not the previous markup: the
  // headers are now buttons and every row carries data-session-row, so a DOM
  // snapshot of the default screen is NOT unchanged — only the ordering is, and
  // that is what B3 asked for. Only a click reorders anything, and the sort
  // below is stable, so equal cells still fall back to this same order.
  const sessionRows: SessionRowItem[] = [
    ...aiSessions.map((s): SessionRowItem => {
      const roster = members.find((m) => m.id === s.id);
      return {
        key: s.id,
        kind: "member",
        session: s,
        roster,
        cells: memberSessionCells(s, roster),
      };
    }),
    ...outsource.workers.map((w): SessionRowItem => {
      const s = findSessionFor(w.id, sessions);
      return {
        key: w.id,
        kind: "outsource",
        worker: w,
        session: s,
        cells: outsourceSessionCells(w, s),
      };
    }),
  ];
  const orderedSessionRows = sessionSort
    ? [...sessionRows].sort((a, b) => compareSessionRows(a, b, sessionSort))
    : sessionRows;
  // Two-state toggle: a picked column flips 升 ↔ 降 and never returns to the
  // default order. There is deliberately no third click.
  const toggleSessionSort = (col: SessionSortCol) =>
    setSessionSort((prev) =>
      prev?.col === col
        ? { col, dir: prev.dir === "asc" ? "desc" : "asc" }
        : { col, dir: "asc" }
    );

  return (
    <div className="monitor">
      {renameError && <div className="mon-error">{renameError}</div>}
      {/* No 備份健康 card here (T-5e71, owner 2026-08-02): the backup verdict
          moved to 設定 › 系統更新與備份, next to the software update it belongs
          with. */}
      {/* ── §1 帳號資訊 (Accounts) ── */}
      <section className="mon-section">
        <div className="mon-section__title">{t.monitor.accountsTitle}</div>
        {accounts.length === 0 ? (
          <div className="mon-empty">{t.monitor.accountsEmpty}</div>
        ) : (
          <div className="mon-accounts">
            {accounts.map((a) => (
              <AccountCard
                key={`${a.account}@${a.machine}`}
                account={a}
                onRename={(next) => renameAccount(a.account, next)}
                onDetail={() => setDetailAccount(a)}
                // 帳號歸零 (T-53, owner ruling rc-5c5d7c7c6dcd): the account's
                // own figure, cleared without touching any member. Only the
                // monitoring refetch is needed — no roster row changed, which
                // is the whole point of the separation.
                onResetCost={async () => {
                  await api.resetAccountCost(a.account);
                  // The account figure is already cleared — irreversible, and not undone by a
                  // monitoring read that fails afterwards.
                  try {
                    await refetch();
                  } catch (e) {
                    console.warn(
                      "MonitorPage: post-account-cost-reset refetch failed (the cost was cleared)",
                      e
                    );
                  }
                }}
              />
            ))}
          </div>
        )}
        {detailAccount && (
          <AccountDetailModal
            account={detailAccount}
            onClose={() => setDetailAccount(null)}
          />
        )}
      </section>

      {/* ── §2 機器資訊 (Machines) ── */}
      <section className="mon-section">
        {loginTarget && (
          <RuntimeLoginDialog
            machineId={loginTarget.machine.machineId}
            machineName={loginTarget.machine.displayName}
            runtime={loginTarget.runtime}
            loggedIn={loginTarget.loggedIn}
            onClose={() => setLoginTarget(null)}
          />
        )}
        {upgradeTarget && (
          <RuntimeUpgradeDialog
            machineId={upgradeTarget.machine.machineId}
            machineName={upgradeTarget.machine.displayName}
            runtime={upgradeTarget.runtime}
            asked={upgradeTarget.asked}
            onSignIn={() => {
              const { machine, runtime } = upgradeTarget;
              setUpgradeTarget(null);
              // Credentials from an earlier install may still be on the machine.
              const loggedIn = hwByHost.get(machine.machineId)?.runtimeCapabilities?.[runtime]?.loggedIn === true;
              setLoginTarget({ machine, runtime, loggedIn });
            }}
            onClose={() => setUpgradeTarget(null)}
          />
        )}
        <div className="mon-section__head">
          <div className="mon-section__title">{t.monitor.machinesTitle}</div>
        </div>

        {onboardError && <div className="mon-error">{onboardError}</div>}

        <MachinesTable
          machines={machines}
          hwByHost={hwByHost}
          bootstrapBusy={bootstrapBusy}
          uninstalling={uninstalling}
          onRename={renameMachine}
          onLogin={(machine, runtime, loggedIn) => setLoginTarget({ machine, runtime, loggedIn })}
          onUpgrade={(machine, runtime, asked) => setUpgradeTarget({ machine, runtime, asked })}
          onInstall={(m) => {
            if (!m.isSelf) {
              openInstall(m);
              return;
            }
            if (m.online) {
              // Reinstalling over a LIVE warden — confirm first.
              setBootstrapConfirmTarget(m);
              return;
            }
            void installSelf(m);
          }}
          onUninstall={(m) => {
            setUninstallError(null);
            if (membersOnMachine(m.machineId).length > 0) {
              setUninstallWarnTarget(m);
            } else {
              setUninstallTarget(m);
            }
          }}
          onDelete={(m) => {
            setDeleteError(null);
            setDeleteTarget(m);
          }}
          noAssistant={!membersLoading && !membersError && !assistant}
          onCleanDisk={(m) => void askDiskCleanup(m)}
        />

        {/* "+新增機器 / 上線" — a standalone add entry BELOW the machine
         * table card. Owner feedback (M2 acceptance): the entry must be the
         * ONLY frame around the add affordance — as a table row it rendered
         * boxed inside the card's own border (frame-in-frame). 修仙 batch 1:
         * it wears the SHARED `.add-entry` silhouette (centered "+ label",
         * solid low-key neutral frame, no accent green), identical to 角色誌's
         * 新增角色定義. Clicking grows the INLINE editable row in place
         * (owner-aligned pattern): one machine-name field, Enter/確認 creates,
         * Esc/取消 collapses. */}
        <div className="mon-onboard">
          {!onboardAdding ? (
            <button
              type="button"
              id="mon-onboard-entry"
              className="add-entry"
              onClick={() => setOnboardAdding(true)}
            >
              + {t.monitor.machine.onboardEntry}
            </button>
          ) : (
            <div className="mon-onboard-edit" data-testid="mon-onboard-row">
              <input
                className="mon-onboard-edit__input"
                value={onboardName}
                autoFocus
                placeholder={t.monitor.machine.onboardNamePlaceholder}
                aria-label={t.monitor.machine.onboardNamePlaceholder}
                onChange={(e) => setOnboardName(e.target.value)}
                onCompositionStart={() => {
                  onboardComposingRef.current = true;
                }}
                onCompositionEnd={(e) => {
                  onboardComposingRef.current = false;
                  setOnboardName(e.currentTarget.value);
                }}
                onKeyDown={(e) => {
                  if (
                    e.nativeEvent.isComposing ||
                    e.keyCode === 229 ||
                    onboardComposingRef.current
                  ) {
                    return;
                  }
                  if (e.key === "Enter") void addMachine();
                  if (e.key === "Escape") {
                    // Spent here — see InlineEdit: the shared Esc dispatcher
                    // must not also close the surface around this field.
                    e.preventDefault();
                    resetOnboardRow();
                  }
                }}
                data-testid="mon-onboard-name"
              />
              <button
                type="button"
                className="btn btn--ghost"
                disabled={onboardBusy}
                onClick={resetOnboardRow}
              >
                {t.common.cancel}
              </button>
              <button
                type="button"
                className="btn btn--accent-ghost"
                disabled={onboardBusy}
                onClick={() => void addMachine()}
                data-testid="mon-onboard-confirm"
              >
                {onboardBusy
                  ? t.monitor.machine.onboardBusy
                  : t.monitor.machine.onboardConfirm}
              </button>
            </div>
          )}
        </div>

        {/* in-place install RESULT for the server-self row (POST /bootstrap-here):
         * the `log` (surfaced verbatim — never swallowed) in a dismissible block.
         * T-ba62: shown for SUCCESS as well as failure. A successful exit code
         * does not mean a clean install — the installer's warnings ride the same
         * log, and discarding them on the ok branch is what made a warden that
         * refuses every spawn look exactly like a healthy one. */}
        {bootstrapTarget && (bootstrapResult || bootstrapError) && (
          <div className="mon-cmd" data-testid="mon-bootstrap-result-block">
            <div className="mon-cmd__head">
              <span className="mon-cmd__title">
                {t.monitor.machine.installTitle} · {bootstrapTarget.displayName}
              </span>
              <button
                type="button"
                className="btn btn--ghost mon-cmd__close"
                aria-label={t.monitor.machine.close}
                onClick={() => {
                  setBootstrapTarget(null);
                  setBootstrapResult(null);
                  setBootstrapError(null);
                }}
              >
                {t.monitor.machine.close}
              </button>
            </div>
            {bootstrapError && <div className="mon-error">{bootstrapError}</div>}
            {bootstrapResult && (
              <div
                className={
                  bootstrapResult.ok ? "mon-cmd" : "mon-cmd mon-cmd--err"
                }
              >
                <p className="mon-cmd__hint">
                  {bootstrapResult.ok
                    ? t.monitor.machine.bootstrapSucceeded
                    : msg.machineBootstrapFailed(bootstrapResult.exitCode)}
                </p>
                <pre className="mon-log" data-testid="mon-bootstrap-log">
                  {bootstrapResult.log}
                </pre>
              </div>
            )}
          </div>
        )}

        {/* reinstall confirm — server-self row, machine ONLINE. This is the one
         * install shape that actually mutates a host: it overwrites the warden
         * in service and restarts it, and the overwrite cannot be undone.
         * Cancel must leave NOTHING behind — no request, no state.
         * The remote-machine install deliberately does NOT come through here;
         * it renders a command and sends nothing. */}
        {bootstrapConfirmTarget && (
          <div
            className="mon-confirm"
            data-testid="mon-bootstrap-confirm"
            role="dialog"
            aria-modal="true"
          >
            <div className="mon-confirm__box">
              <div className="mon-confirm__title">
                {t.monitor.machine.bootstrapConfirmTitle}
              </div>
              <p className="mon-confirm__body">
                {msg.machineBootstrapConfirmBody(
                  bootstrapConfirmTarget.displayName
                )}
              </p>
              <div className="mon-confirm__actions">
                <button
                  type="button"
                  className="btn btn--ghost"
                  data-testid="mon-bootstrap-cancel-btn"
                  onClick={() => setBootstrapConfirmTarget(null)}
                  disabled={bootstrapBusy}
                >
                  {t.common.cancel}
                </button>
                <button
                  type="button"
                  className="btn btn--danger-ghost"
                  data-testid="mon-bootstrap-confirm-btn"
                  onClick={() => {
                    const target = bootstrapConfirmTarget;
                    setBootstrapConfirmTarget(null);
                    void installSelf(target);
                  }}
                  disabled={bootstrapBusy}
                >
                  {t.monitor.machine.bootstrapConfirm}
                </button>
              </div>
            </div>
          </div>
        )}

        {installTarget && (
          <MachineInstallDialog
            machineId={installTarget.machineId}
            displayName={installTarget.displayName}
            onClose={closeInstall}
          />
        )}

        {/* uninstall guard — members are still bound to this machine. Warn (advise
         * taking them offline first) before the HOST-mutating uninstall; proceed
         * runs the same uninstall, cancel backs out. Machines with no members
         * bound skip straight to the plain confirm below. */}
        {uninstallWarnTarget && (
          <div
            className="mon-confirm"
            data-testid="mon-uninstall-warn"
            role="dialog"
            aria-modal="true"
          >
            <div className="mon-confirm__box">
              <div className="mon-confirm__title">
                {t.monitor.machine.uninstallWarnTitle}
              </div>
              <p className="mon-confirm__body">
                {msg.machineUninstallWarnBody(
                  uninstallWarnTarget.displayName,
                  membersOnMachine(uninstallWarnTarget.machineId).length
                )}
              </p>
              <ul
                className="mon-confirm__members"
                data-testid="mon-uninstall-warn-members"
              >
                {membersOnMachine(uninstallWarnTarget.machineId).map((mem) => (
                  <li key={mem.id}>{mem.name}</li>
                ))}
              </ul>
              {uninstallError && (
                <div className="mon-error">{uninstallError}</div>
              )}
              <div className="mon-confirm__actions">
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => setUninstallWarnTarget(null)}
                  disabled={uninstallBusy}
                >
                  {t.common.cancel}
                </button>
                <button
                  type="button"
                  className="btn btn--danger-ghost"
                  data-testid="mon-uninstall-warn-proceed-btn"
                  onClick={() => void runUninstall(uninstallWarnTarget)}
                  disabled={uninstallBusy}
                >
                  {uninstallBusy
                    ? t.monitor.machine.uninstallBusy
                    : t.monitor.machine.uninstallWarnProceed}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* uninstall confirm (二次確認) — a HOST-mutating remote action */}
        {uninstallTarget && (
          <div
            className="mon-confirm"
            data-testid="mon-uninstall-confirm"
            role="dialog"
            aria-modal="true"
          >
            <div className="mon-confirm__box">
              <div className="mon-confirm__title">
                {t.monitor.machine.uninstallConfirmTitle}
              </div>
              <p className="mon-confirm__body">
                {msg.machineUninstallConfirmBody(
                  uninstallTarget.displayName
                )}
              </p>
              {uninstallError && (
                <div className="mon-error">{uninstallError}</div>
              )}
              <div className="mon-confirm__actions">
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => setUninstallTarget(null)}
                  disabled={uninstallBusy}
                >
                  {t.common.cancel}
                </button>
                <button
                  type="button"
                  className="btn btn--danger-ghost"
                  data-testid="mon-uninstall-confirm-btn"
                  onClick={() => void confirmUninstall()}
                  disabled={uninstallBusy}
                >
                  {uninstallBusy
                    ? t.monitor.machine.uninstallBusy
                    : t.monitor.machine.uninstallConfirm}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* uninstall result — the machine is going offline (dispatched) OR was
         * already offline (nothing dispatched). The record is KEPT either way. */}
        {uninstallResult && (
          <div className="mon-cmd" data-testid="mon-uninstall-result">
            <div className="mon-cmd__head">
              <span className="mon-cmd__title">
                {t.monitor.machine.uninstallResultTitle} ·{" "}
                {uninstallResult.machine.displayName}
              </span>
              <button
                type="button"
                className="btn btn--ghost mon-cmd__close"
                aria-label={t.monitor.machine.close}
                onClick={() => setUninstallResult(null)}
              >
                {t.monitor.machine.close}
              </button>
            </div>
            <p className="mon-cmd__hint" data-testid="mon-uninstall-note">
              {uninstallResult.result.dispatched
                ? t.monitor.machine.uninstallDispatched
                : t.monitor.machine.uninstallAlreadyOffline}
            </p>
          </div>
        )}

        {/* delete confirm (二次確認) — a PURE roster soft-delete (no warden command) */}
        {deleteTarget && (
          <div
            className="mon-confirm"
            data-testid="mon-delete-confirm"
            role="dialog"
            aria-modal="true"
          >
            <div className="mon-confirm__box">
              <div className="mon-confirm__title">
                {t.monitor.machine.deleteConfirmTitle}
              </div>
              <p className="mon-confirm__body">
                {msg.machineDeleteConfirmBody(deleteTarget.displayName)}
              </p>
              {deleteError && <div className="mon-error">{deleteError}</div>}
              <div className="mon-confirm__actions">
                <button
                  type="button"
                  className="btn btn--ghost"
                  onClick={() => setDeleteTarget(null)}
                  disabled={deleteBusy}
                >
                  {t.common.cancel}
                </button>
                <button
                  type="button"
                  className="btn btn--danger-ghost"
                  data-testid="mon-delete-confirm-btn"
                  onClick={() => void confirmDelete()}
                  disabled={deleteBusy}
                >
                  {deleteBusy
                    ? t.monitor.machine.deleteBusy
                    : t.monitor.machine.deleteConfirm}
                </button>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* ── §3 AI 會話 (AI Sessions) ── */}
      <section className="mon-section">
        <div className="mon-section__title">{t.monitor.sessionsTitle}</div>
        <div className="mon-table-wrap">
          <table className="mon-table mon-table--sessions">
            <SessionsTableHead sort={sessionSort} onSort={toggleSessionSort} />
            {/* Outsource workers (O-xx) share this one table — they are live AI
             * sessions too, and since T-135 they share the same ORDER too: one
             * list, sorted as a whole once a column is picked. Both kinds render
             * through the same td shape and the same six display values
             * (`cells`), so a sorted column compares like with like. Each cell
             * falls back to an honest dash when nothing was reported. */}
            <tbody>
              {orderedSessionRows.map((r) =>
                r.kind === "member" ? (
                  <SessionRow
                    key={r.key}
                    session={r.session}
                    roster={r.roster}
                    cells={r.cells}
                    dash={dash}
                    onOpen={() => setDetailId(r.key)}
                  />
                ) : (
                  <OutsourceSessionRow
                    key={r.key}
                    worker={r.worker}
                    // Telemetry columns come from the worker's OWN session row —
                    // joined by id, never from the worker DTO's configured
                    // model/effort (that pair is the launch intent and is always
                    // populated, which is precisely why a missing report was
                    // invisible here for so long).
                    session={r.session}
                    cells={r.cells}
                    dash={dash}
                    // T-cf32: owner ruling — the whole row is clickable, SAME
                    // affordance as the member SessionRow above (no separate
                    // avatar hit-target; that option was shown and declined).
                    // The destination is the office page's EXISTING worker
                    // detail route (#office/worker/<id> — WorkerDetailPanel,
                    // already wired with every mutation there), reused via the
                    // shared setRoute/HashRoute helper — not a hand-built hash
                    // string, and not a duplicate panel embedded here.
                    onOpen={() => setRoute({ page: "office", workerId: r.key })}
                  />
                )
              )}
            </tbody>
          </table>
        </div>
      </section>
      {cleanNotice !== null && <AssistantNotice text={cleanNotice} onClose={() => setCleanNotice(null)} />}
    </div>
  );
}

/** Scrolls the machine table's frame so a focused control is not left under
 * the pinned 機器 column, which the browser treats as already in view, or cut
 * by the frame's right edge. CSS scroll-padding cannot do this: the name's
 * menu trigger in the pinned column never leaves the padded edge, so focusing
 * it would scroll the frame, and that scroll closes its menu. */
function revealUnderPinnedColumns(e: FocusEvent<HTMLDivElement>) {
  const wrap = e.currentTarget;
  if (wrap.scrollWidth <= wrap.clientWidth || !(e.target instanceof HTMLElement)) return;
  // Keyboard focus only: a mouse or touch click focuses its button too, and
  // scrolling then would close the panel or menu that click just opened.
  if (!e.target.matches(":focus-visible")) return;
  const cell = e.target.closest("td, th");
  const row = cell?.parentElement;
  if (!cell || !row || !wrap.contains(cell)) return;
  if (cell === row.firstElementChild) return;
  const left = row.firstElementChild!.getBoundingClientRect().right;
  const right = wrap.getBoundingClientRect().left + wrap.clientLeft + wrap.clientWidth;
  const box = e.target.getBoundingClientRect();
  if (box.left < left) wrap.scrollLeft -= left - box.left;
  else if (box.right > right) wrap.scrollLeft += box.right - right;
}

/** Whether a horizontally scrolling frame has content scrolled away on its
 * left and hidden on its right, kept current through scrolling, resizing and
 * content changes. */
function useScrollEdges(ref: RefObject<HTMLElement>, content: unknown) {
  const [edges, setEdges] = useState({ left: false, right: false });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => {
      const left = el.scrollLeft > 0;
      const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
      setEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    measure();
    el.addEventListener("scroll", measure, { passive: true });
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener("scroll", measure);
      ro?.disconnect();
    };
  }, [ref, content]);
  return edges;
}

/** Sizes the 機器資訊 table's content-dependent columns on desktop, as CSS
 * variables monitor.css reads:
 * - `--mon-claude-width` / `--mon-codex-width`: what the widest cell of that
 *   column needs to hold its version, marks and chevron on one line (the CSS
 *   never goes below 150px). Each column is measured on its own.
 * - `--mon-machine-width`: what the widest 機器 cell needs to hold its items
 *   on one line, capped at the CSS's `--mon-machine-max` (a longer name
 *   wraps); at least `--mon-rename-min` while a rename field is open.
 * - `--mon-machines-min-width`: the other columns' own widths
 *   (`--mon-col-base`, before their share of a wider frame) plus 機器's,
 *   applied as the table's min-width.
 * Measured rather than written into the CSS because the 機器 cell holds a
 * user-chosen name and the runtime cells carry however many marks the
 * machines report. While a rename field is open, the 機器 cell's content is
 * not measured (the last value stands) but the runtime columns still are.
 * The runtime cells do not wrap (nowrap) and the names are measured at their
 * max-content width, so no width measured here depends on a column width set
 * here, and the measurement cannot feed back into itself. */
function useMachineColumnWidths(
  tableRef: RefObject<HTMLTableElement>,
  wrapRef: RefObject<HTMLElement>,
  machines: unknown,
  // The runtime marks come from telemetry, which changes without `machines`.
  telemetry: string,
) {
  // What the widest 機器 cell needed when last measured with no rename field
  // open; kept across effect runs because a field can stay open through them.
  const machineNeed = useRef(0);
  useLayoutEffect(() => {
    const table = tableRef.current;
    if (!table) return;
    const setVar = (name: string, value: string) => {
      if (table.style.getPropertyValue(name) !== value) table.style.setProperty(name, value);
    };
    const padding = (td: Element) => {
      const cs = getComputedStyle(td);
      return parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    };
    // The widest cell of a runtime column. The menu's trigger sits in a
    // `.runtime-menu` box whose width already nets out the trigger's negative
    // margins, so the cell's one child's box is what the content takes.
    const runtimeNeed = (selector: string) => {
      let need = 0;
      for (const td of Array.from(table.querySelectorAll<HTMLElement>(selector))) {
        const child = td.firstElementChild;
        if (!child) continue;
        need = Math.max(need, child.getBoundingClientRect().width + padding(td));
      }
      return need;
    };
    const measure = () => {
      const names = Array.from(table.querySelectorAll<HTMLElement>(".mon-machine-name"));
      // With no machine left, a width kept from the last one would make the
      // empty-state row scroll sideways for nothing.
      if (names.length === 0) {
        for (const v of ["--mon-machines-min-width", "--mon-machine-width", "--mon-claude-width", "--mon-codex-width"]) {
          table.style.removeProperty(v);
        }
        return;
      }
      const heads = Array.from(table.tHead?.rows[0]?.cells ?? []);
      if (heads.length < 2) return;
      // jsdom (no layout) and the phone card mode (header hidden) measure 0;
      // keep whatever is set, which the card mode's CSS does not apply.
      if (heads[1].getBoundingClientRect().width === 0) return;
      const claude = runtimeNeed(".mon-runtime-cell--claude");
      const codex = runtimeNeed(".mon-runtime-cell--codex");
      if (claude > 0) setVar("--mon-claude-width", `${Math.ceil(claude)}px`);
      if (codex > 0) setVar("--mon-codex-width", `${Math.ceil(codex)}px`);
      // Read after the runtime widths are set, so the sum includes them.
      const bases = Array.from(table.querySelectorAll("col:not(.mon-col--machine)")).map((col) =>
        getComputedStyle(col).getPropertyValue("--mon-col-base").trim()
      );
      // A browser without @property hands the base back unresolved
      // ("max(150px, 163px)"); the header widths less the share of spare
      // width the CSS gave each (--mon-spare, from the last minimum) stand in.
      const lastMin = parseFloat(table.style.getPropertyValue("--mon-machines-min-width"));
      const frame = wrapRef.current?.clientWidth ?? 0;
      const lastSpare = lastMin > 0 ? Math.max(0, frame - lastMin) : 0;
      const fixed = bases.every((b) => /^[\d.]+px$/.test(b))
        ? bases.reduce((sum, b) => sum + parseFloat(b), 0)
        : heads.slice(1).reduce((sum, th) => sum + th.getBoundingClientRect().width, 0) - lastSpare;
      // A rename field fits whatever width the cell has (flex: 1, min-width:
      // 0), but reports its default input size; measuring it would widen the
      // table for as long as the field is open. Keep the last width instead.
      const renaming = table.querySelector(".inline-edit--editing") !== null;
      let machine = renaming ? machineNeed.current : 0;
      for (const name of renaming ? [] : names) {
        const td = name.closest("td");
        if (!td) continue;
        // At max-content the items lay out as on one line whatever the
        // column's width, so a name wrapped under the cap still reports its
        // one-line need. Summed per item, not read off the row, which is as
        // wide as the cell.
        name.style.setProperty("width", "max-content");
        const items = Array.from(name.children) as HTMLElement[];
        const gap = parseFloat(getComputedStyle(name).columnGap) || 0;
        const used =
          items.reduce((sum, el) => sum + el.getBoundingClientRect().width, 0) +
          gap * Math.max(0, items.length - 1);
        name.style.removeProperty("width");
        machine = Math.max(machine, used + padding(td));
      }
      if (fixed === 0 || machine === 0) return;
      machineNeed.current = machine;
      const cs = getComputedStyle(table);
      const cap = parseFloat(cs.getPropertyValue("--mon-machine-max")) || Infinity;
      // 機器 fits its name, so an open rename field would get only the
      // name's width (a few characters for a short name); while one is open
      // the column takes at least the CSS's --mon-rename-min from the others.
      const floor = renaming ? parseFloat(cs.getPropertyValue("--mon-rename-min")) || 0 : 0;
      const machineWidth = Math.ceil(Math.max(Math.min(machine, cap), floor));
      setVar("--mon-machine-width", `${machineWidth}px`);
      setVar("--mon-machines-min-width", `${Math.ceil(fixed) + machineWidth}px`);
    };
    measure();
    // A rename, a web font arriving, a language switch, or the window crossing
    // the phone breakpoint (card mode lays the cells out differently) changes a
    // width without re-rendering this table.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (wrapRef.current) ro?.observe(wrapRef.current);
    const watched = table.querySelectorAll(".mon-machine-name > *, .mon-runtime-cell > *");
    for (const el of Array.from(watched)) ro?.observe(el);
    let live = true;
    document.fonts?.ready.then(() => live && measure());
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, [tableRef, wrapRef, machines, telemetry]);
}

/** The 機器資訊 table. Exported so the layout guard can mount it with
 * hand-built rows (visual-guards/monitor-machines-layout.ct.spec.tsx). */
export function MachinesTable({
  machines,
  hwByHost,
  bootstrapBusy,
  uninstalling,
  onRename,
  onLogin,
  onUpgrade,
  onInstall,
  onUninstall,
  onDelete,
  noAssistant,
  onCleanDisk,
}: {
  machines: MachineView[];
  hwByHost: Map<string, MonMachineView>;
  bootstrapBusy: boolean;
  uninstalling: (machineId: string) => boolean;
  onRename: (machineId: string, next: string) => void | Promise<void>;
  onLogin: (machine: MachineView, runtime: RuntimeLoginRuntime, loggedIn: boolean) => void;
  onUpgrade: (machine: MachineView, runtime: RuntimeUpgradeRuntime, asked: "install" | "upgrade") => void;
  onInstall: (machine: MachineView) => void;
  onUninstall: (machine: MachineView) => void;
  onDelete: (machine: MachineView) => void;
  noAssistant: boolean;
  onCleanDisk: (machine: MachineView) => void;
}) {
  const { t } = useI18n();
  const dash = t.monitor.dash;
  const wrapRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const edges = useScrollEdges(wrapRef, machines);
  // What the runtime cells print, as a string: the page rebuilds hwByHost on
  // every render, and re-measuring for an equal map would be wasted layout.
  const runtimeContent = JSON.stringify(
    machines.map((m) => {
      const hw = hwByHost.get(m.machineId);
      return [hw?.runtimeCapabilities ?? null, hw?.runtimeCapabilitiesStale ?? null];
    })
  );
  useMachineColumnWidths(tableRef, wrapRef, machines, runtimeContent);
  const [detailId, setDetailId] = useState<string | null>(null);
  const detailMachine = machines.find((m) => m.machineId === detailId);
  return (
    <>
    <div
      className={
        "mon-table-frame" +
        (edges.left ? " mon-table-frame--more-left" : "") +
        (edges.right ? " mon-table-frame--more-right" : "")
      }
    >
    <div ref={wrapRef} className="mon-table-wrap mon-table-wrap--machines" onFocus={revealUnderPinnedColumns}>
      <table ref={tableRef} className="mon-table mon-table--machines">
        {/* Set widths for every column after 機器 (monitor.css), so a mark in
         * one cell never moves the others. */}
        <colgroup>
          <col className="mon-col--machine" />
          <col className="mon-col--claude" />
          <col className="mon-col--codex" />
          <col className="mon-col--pct" />
          <col className="mon-col--pct" />
          <col className="mon-col--power" />
          <col className="mon-col--disk" />
        </colgroup>
        <thead>
          <tr>
            {/* 機器 + 狀態 are ONE column: the online dot is the row's
             * other identity fact, an honest passthrough of `online`. */}
            <th className="mon-table__left">{t.monitor.machineCol.machine}</th>
            <th className="mon-table__left">{t.monitor.machineCol.claude}</th>
            <th className="mon-table__left">{t.monitor.machineCol.codex}</th>
            <th>{t.monitor.machineCol.cpu}</th>
            <th>{t.monitor.machineCol.ram}</th>
            <th>{t.monitor.machineCol.power}</th>
            <th>{t.monitor.diskUsage.column}</th>
          </tr>
        </thead>
        <tbody>
          {machines.length === 0 ? (
            <tr>
              <td className="mon-table__left mon-muted" colSpan={7}>
                {t.monitor.machine.machinesEmpty}
              </td>
            </tr>
          ) : (
            machines.map((m) => {
              // Join hardware telemetry by this machine's own id (see
              // hwByHost above — its key IS the host machine-id). Undefined
              // when the machine reported no telemetry → hardware cells fall
              // back to dash, row stays.
              const hw = hwByHost.get(m.machineId);
              return (
              <tr key={m.machineId}>
                <td
                  className="mon-table__left"
                  data-label={t.monitor.machineCol.machine}
                >
                  <div className="mon-machine-name">
                    <MachineOnlineDot online={m.online} />
                    <MachineNameMenu
                      machine={m}
                      bootstrapBusy={bootstrapBusy}
                      uninstalling={uninstalling(m.machineId)}
                      onDetail={() => setDetailId(m.machineId)}
                      onRename={(next) => onRename(m.machineId, next)}
                      onInstall={() => onInstall(m)}
                      onUninstall={() => onUninstall(m)}
                      onDelete={() => onDelete(m)}
                    />
                    <CutoverEffectMark effect={m.cutoverEffect} />
                    <ChannelMachineMark machineId={m.machineId} online={m.online} />
                  </div>
                </td>
                {/* Per-runtime version columns (T-674d), replacing the old
                 * ✓/✗ Runtimes digest. Both cells read the SAME capability
                 * map the digest read — nothing new is collected, and no
                 * version is ever synthesized.
                 *
                 * Claude additionally falls back to the registry's own
                 * `claude_version` (its long-standing source, T-97ee/T-7c5b)
                 * when the machine has no capability entry — that keeps the
                 * column's meaning exactly as it was for older wardens.
                 * Codex has no such registry field, so its ONLY source is
                 * the capability map; absent means unknown, and the cell
                 * says so rather than inventing a number.
                 *
                 * The digest's ✗ states stay words, because for Codex they
                 * are the only on-screen explanation for a worker parked
                 * on machine_unavailable: "not installed" always (MARKED
                 * when the probe is not fresh, since telemetry is never
                 * cleared on disconnect); "signed out" only on fresh
                 * telemetry — stale telemetry carries no login state
                 * (owner ruling). */}
                <td
                  className="mon-table__left mon-runtime-cell mon-runtime-cell--claude"
                  data-label={t.monitor.machineCol.claude}
                  data-testid="mon-claude-version"
                >
                  <RuntimeVersionTrigger
                    runtime="claude"
                    capability={hw?.runtimeCapabilities?.claude}
                    fallbackVersion={m.claudeVersion}
                    stale={hw?.runtimeCapabilitiesStale}
                    onLogin={() =>
                      onLogin(m, "claude", hw?.runtimeCapabilities?.claude?.loggedIn === true)
                    }
                    onUpgrade={(asked) => onUpgrade(m, "claude", asked)}
                  />
                </td>
                <td
                  className="mon-table__left mon-runtime-cell mon-runtime-cell--codex"
                  data-label={t.monitor.machineCol.codex}
                  data-testid="mon-codex-version"
                >
                  <RuntimeVersionTrigger
                    runtime="codex"
                    capability={hw?.runtimeCapabilities?.codex}
                    fallbackVersion={null}
                    stale={hw?.runtimeCapabilitiesStale}
                    onLogin={() =>
                      onLogin(m, "codex", hw?.runtimeCapabilities?.codex?.loggedIn === true)
                    }
                    onUpgrade={(asked) => onUpgrade(m, "codex", asked)}
                  />
                </td>
                {/* Hardware telemetry (joined by host). Honest dash when the
                 * host reported no telemetry — never a fabricated number.
                 *
                 * The dash alone is NOT enough (T-b36a): the server also
                 * withholds the numbers of an EXPIRED sample, so "this box
                 * has never reported hardware" and "it reported, then went
                 * dark an hour ago" both land here as three dashes — and
                 * only the second is something an operator can act on. When
                 * the server says the sample is stale, the dash is marked
                 * with its reason (same mon-stale marker the runtime
                 * readiness cell uses; one visual vocabulary for one
                 * freshness rule). `hardwareStale === true` and nothing
                 * else: false is a live sample whose probe simply had no
                 * answer, null is a box that never measured.
                 *
                 * And a THIRD blank (T-aad2), which the two above cannot
                 * describe: the probe DID report, with a value the server
                 * cannot read. That used to be pixel-identical to "never
                 * measured", so a warden whose CPU reading turned into a
                 * string looked exactly like a machine with no such probe.
                 * `hardwareInvalid` names the keys per cell, so one broken
                 * probe marks its own cell and leaves its siblings alone.
                 * Separate mark from stale on purpose: "nobody has looked
                 * lately" and "the reporter is broken" are different jobs
                 * for whoever is reading this screen. */}
                <td data-label={t.monitor.machineCol.cpu} data-testid="mon-cpu">
                  <CellLine value={<span>{pctText(hw?.cpuPct ?? null, dash)}</span>}>
                    {hw?.hardwareStale === true && <HardwareStaleMark />}
                    {badHardware(hw, "cpu_pct") && <HardwareBadMark />}
                  </CellLine>
                </td>
                <td data-label={t.monitor.machineCol.ram} data-testid="mon-ram">
                  <CellLine value={<span>{pctText(hw?.ramPct ?? null, dash)}</span>}>
                    {hw?.hardwareStale === true && <HardwareStaleMark />}
                    {badHardware(hw, "ram_pct") && <HardwareBadMark />}
                  </CellLine>
                </td>
                <td data-label={t.monitor.machineCol.power} data-testid="mon-power">
                  <CellLine
                    value={<span>{powerText(hw ? hw.acPower : null, hw?.batteryPct ?? null, dash)}</span>}
                  >
                    {hw?.hardwareStale === true && <HardwareStaleMark />}
                    {(badHardware(hw, "ac_power") || badHardware(hw, "battery_pct")) && (
                      <HardwareBadMark />
                    )}
                  </CellLine>
                </td>
                <td data-label={t.monitor.diskUsage.column} data-testid="mon-disk">
                  <DiskUsageCell
                    usage={hw?.diskUsage}
                    online={m.online}
                    noAssistant={noAssistant}
                    onOpen={() => setDetailId(m.machineId)}
                    onClean={() => onCleanDisk(m)}
                  />
                </td>
              </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
    </div>
    {detailMachine && (
      <MachineDetailModal
        machine={detailMachine}
        usage={hwByHost.get(detailMachine.machineId)?.diskUsage}
        onClose={() => setDetailId(null)}
      />
    )}
    </>
  );
}

/** The machine's name as the trigger of its operations menu, the same menu
 * the Claude and Codex versions open. 詳情 opens the machine's detail dialog;
 * 改名稱 turns the name into the rename field in place; the other verbs keep
 * their own confirm dialogs, opened by the page:
 *   install   → server-self: in-place bootstrap-on-server — run directly
 *               while offline, but confirm first while ONLINE (it overwrites
 *               the live warden); other machines: a copy-command dialog.
 *   uninstall → POST /uninstall. ONLINE-ONLY — an offline machine has nothing
 *               to uninstall (disabled + reason).
 *   delete    → DELETE /machines/{id} (roster soft-delete); disabled on the
 *               server-self row, which cannot be deleted. */
function MachineNameMenu({
  machine: m,
  bootstrapBusy,
  uninstalling,
  onDetail,
  onRename,
  onInstall,
  onUninstall,
  onDelete,
}: {
  machine: MachineView;
  bootstrapBusy: boolean;
  uninstalling: boolean;
  onDetail: () => void;
  onRename: (next: string) => void | Promise<void>;
  onInstall: () => void;
  onUninstall: () => void;
  onDelete: () => void;
}) {
  const { t } = useI18n();
  const [renaming, setRenaming] = useState(false);
  const boxRef = useRef<HTMLSpanElement>(null);
  const wasRenaming = useRef(false);
  // The trigger is gone while the field is open; once it is back, focus
  // returns to it, as it does after any other item of this menu.
  useEffect(() => {
    if (wasRenaming.current && !renaming) {
      boxRef.current?.querySelector<HTMLElement>("[aria-haspopup='menu']")?.focus();
    }
    wasRenaming.current = renaming;
  }, [renaming]);
  const nameClass = `mon-table__strong${m.isSelf ? " mon-self-name" : ""}`;
  return (
    <span ref={boxRef} className="mon-machine-name__menu">
      {renaming ? (
        <InlineEdit
          value={m.displayName}
          onCommit={(next) => void onRename(next)}
          ariaLabel={t.monitor.renameMachine}
          placeholder={t.monitor.renamePlaceholder}
          openOnMount
          onClose={() => setRenaming(false)}
        />
      ) : (
        <RuntimeActionMenu
          label={t.monitor.machine.actionsMenu(m.displayName)}
          testIdPrefix="mon-machine"
          items={[
            {
              key: "detail",
              testId: "mon-detail-btn",
              label: t.monitor.machine.detail,
              icon: <FileTextIcon size={14} />,
              onSelect: onDetail,
            },
            {
              key: "rename",
              testId: "mon-rename-btn",
              label: t.monitor.machine.rename,
              icon: <PencilIcon size={14} />,
              onSelect: () => setRenaming(true),
            },
            {
              key: "install",
              testId: "mon-install-btn",
              // Online ⇒ this machine HAS a warden talking to the station, so this
              // reinstalls over it. Offline is NOT the negation: the server keeps no
              // "was this ever installed" field, so an installed-but-powered-off
              // machine is indistinguishable from one that never was. Owner ruling:
              // use online as the proxy anyway — the ACTION is identical either
              // way (`install --force`), only the word differs.
              label:
                m.isSelf && bootstrapBusy
                  ? t.monitor.machine.bootstrapBusy
                  : m.online
                    ? t.monitor.machine.reinstall
                    : t.monitor.machine.install,
              icon: <DownloadIcon size={14} />,
              disabled: (m.isSelf && bootstrapBusy) || uninstalling,
              disabledReason: uninstalling ? t.monitor.machine.installUninstallingHint : undefined,
              onSelect: onInstall,
            },
            {
              // Mid-uninstall (intent still pending on the warden) the item wears the
              // same in-progress treatment as install, until the server consumes the
              // one-shot intent on the warden's disconnect.
              key: "uninstall",
              testId: "mon-uninstall-btn",
              label: uninstalling
                ? t.monitor.machine.uninstallInProgress
                : t.monitor.machine.uninstall,
              icon: <LogOutIcon size={14} />,
              disabled: !m.online || uninstalling,
              disabledReason: !m.online ? t.monitor.machine.uninstallOfflineHint : undefined,
              onSelect: onUninstall,
            },
            {
              // The server-self row is not deletable; the item stays, disabled, so
              // every row's menu reads the same.
              key: "delete",
              testId: "mon-delete-btn",
              label: t.monitor.machine.deleteMachine,
              icon: <TrashIcon size={14} />,
              danger: true,
              disabled: m.isSelf,
              disabledReason: m.isSelf ? t.monitor.machine.deleteSelfHint : undefined,
              onSelect: () => {
                if (!m.isSelf) onDelete();
              },
            },
          ]}
        >
          {(chevron) => {
            const [head, tail] = splitLastCharacter(m.displayName);
            return (
              <span className={nameClass}>
                {head}
                <span className="mon-machine-name__tail">
                  {tail}
                  {chevron}
                </span>
              </span>
            );
          }}
        </RuntimeActionMenu>
      )}
    </span>
  );
}

type GraphemeSegmenter = new (
  locales?: string,
  options?: { granularity: "grapheme" }
) => { segment: (input: string) => Iterable<{ segment: string }> };

/** The name without its last character, and that character (a grapheme, so
 * an emoji or a letter with its combining marks stays whole). Trailing
 * whitespace goes with it. */
function splitLastCharacter(name: string): [string, string] {
  const core = name.trimEnd();
  if (core === "") return ["", name];
  const Segmenter = (Intl as unknown as { Segmenter?: GraphemeSegmenter }).Segmenter;
  const last = Segmenter
    ? Array.from(new Segmenter(undefined, { granularity: "grapheme" }).segment(core)).pop()!.segment
    : Array.from(core).pop()!;
  const cut = core.length - last.length;
  return [name.slice(0, cut), name.slice(cut)];
}

/** The machine's online state as a dot alone, the way the roster shows a
 * member's presence: the word appears on hover or focus, and a click or tap
 * pins it, which is the only way to read it on a phone. The machine table is
 * not member presence, so it keeps its own two-state colours and labels and
 * shares only the hint mechanism with LifecycleDot. */
function MachineOnlineDot({ online }: { online: boolean }) {
  const { t } = useI18n();
  const label = online ? t.monitor.machine.online : t.monitor.machine.offline;
  return (
    <InstantHint
      hint={label}
      className={`status-dot mon-online-dot status-dot--${online ? "online" : "offline"}`}
      role="img"
      aria-label={label}
      data-testid="mon-machine-online"
    />
  );
}

/** The cutover verdict beside the online dot: the members' warning
 * exclamation for "not_effective", nothing for the other three states. The dot
 * stays online/offline only.
 *
 * ⚠️ A proven "not_effective" must always leave a visible mark. When every state
 * rendered nothing, a machine whose cutover had not taken effect looked healthy
 * for hours. "unproven" and null are silent on purpose: they are the absence of
 * a verdict, and the reader can do nothing with them.
 *
 * The hint says how to make it take effect: the member sessions live in one
 * tmux server per machine, which only exits once none of them is left, so
 * restarting members one at a time keeps the old server. */
function CutoverEffectMark({ effect }: { effect: CutoverEffect }) {
  const { t } = useI18n();
  if (effect !== "not_effective") return null;
  return (
    <WarningMark
      hint={t.monitor.machine.cutoverNotInEffectHint}
      testId="mon-cutover-warning"
    />
  );
}

// ⚠️ Must equal the autoCompactWindow that cli/ocwarden/spawn.go
// (buildStatuslineSettings) launches every Claude member with; if the two part,
// every Claude member's context cell carries the warning.
const EXPECTED_AUTO_COMPACT_WINDOW = 1_000_000;

/** The warning beside a Claude member's context percentage whose denominator is not
 * the window members are launched with, so the percentage (and the handover thresholds
 * read against it) measures a different conversation length. */
function AutoCompactWindowMark({
  window,
  runtime,
}: {
  window: number | null;
  runtime: "claude" | "codex" | "";
}) {
  const { msg } = useI18n();
  if (
    window == null ||
    runtime === "codex" ||
    Math.abs(window - EXPECTED_AUTO_COMPACT_WINDOW) <= EXPECTED_AUTO_COMPACT_WINDOW * 0.1
  ) {
    return null;
  }
  return (
    <>
      {" "}
      <WarningMark
        hint={msg.monitorAutoCompactWindowHint(window, EXPECTED_AUTO_COMPACT_WINDOW)}
        testId="mon-auto-compact-window-warning"
      />
    </>
  );
}

/** The marker that turns a blank hardware cell into a STATEMENT: the number is
 * missing because the sample expired, not because this machine has never been
 * measured. It is the same `mon-stale` chip the runtime-readiness cell uses —
 * one freshness rule on the wire, one way of saying "old" on screen. */
function HardwareStaleMark() {
  const { t } = useI18n();
  return (
    <span
      className="mon-stale"
      data-testid="mon-hardware-stale"
      data-hint={t.monitor.machine.hardwareStaleHint}
      aria-description={t.monitor.machine.hardwareStaleHint}
    >
      {t.monitor.machine.hardwareStale}
    </span>
  );
}

/** Whether this machine reported `key` with a value the server could not read.
 * Undefined hardware (a host with no telemetry row at all) is not a defect —
 * it is the "never measured" case, which is precisely what this mark must not
 * be confused with. */
function badHardware(hw: MonMachineView | undefined, key: string): boolean {
  return hw?.hardwareInvalid?.includes(key) === true;
}

/** The marker for a cell that is blank because the reported value was
 * UNREADABLE, not because it is old and not because it was never taken. It is
 * deliberately not the `mon-stale` chip: the two blanks have different causes
 * and different fixes (go look at that machine's warden, vs nobody has probed
 * it lately), and collapsing them back into one chip would re-create exactly
 * the ambiguity this field was added to remove. */
function HardwareBadMark() {
  const { t } = useI18n();
  return (
    <span
      className="mon-stale mon-bad"
      data-testid="mon-hardware-bad"
      data-hint={t.monitor.machine.hardwareBadHint}
      aria-description={t.monitor.machine.hardwareBadHint}
    >
      {t.monitor.machine.hardwareBad}
    </span>
  );
}

/** The action menu shows only beside a runtime the cell reads as installed:
 * a version, or "installed" without one. */
function runtimeShownInstalled(
  capability:
    | { installed: boolean | null; version: string | null }
    | undefined,
  fallbackVersion: string | null
): boolean {
  if (!capability) return fallbackVersion != null;
  if (capability.installed === false) return false;
  return !(capability.installed == null && capability.version == null);
}

type RuntimeCapability = {
  installed: boolean | null;
  loggedIn: boolean | null;
  version: string | null;
  belowNotifyMinimum?: boolean | null;
};

/** A runtime's cell content, made the trigger of its action menu: sign-in and
 * upgrade where the runtime is shown as installed, install where the machine
 * reported it missing. A cell that says neither stays plain text. */
function RuntimeVersionTrigger({
  runtime,
  capability,
  fallbackVersion,
  stale,
  onLogin,
  onUpgrade,
}: {
  runtime: "claude" | "codex";
  capability?: RuntimeCapability;
  fallbackVersion: string | null;
  stale: boolean | null | undefined;
  onLogin: () => void;
  onUpgrade: (asked: "install" | "upgrade") => void;
}) {
  const { t } = useI18n();
  const testIdPrefix = `mon-${runtime}`;
  const cell = (
    <RuntimeVersionCell
      capability={capability}
      fallbackVersion={fallbackVersion}
      stale={stale}
      testIdPrefix={testIdPrefix}
    />
  );
  if (capability?.installed === false) {
    return (
      <RuntimeActionMenu
        label={[t.monitor.machineCol[runtime], t.monitor.machine.runtimeNotInstalled, t.monitor.runtimeLogin.menuLabel].join(" ")}
        testIdPrefix={testIdPrefix}
        items={[
          {
            key: "install",
            label: runtime === "codex" ? t.monitor.runtimeInstall.codexTitle : t.monitor.runtimeInstall.title,
            icon: <DownloadIcon size={14} />,
            onSelect: () => onUpgrade("install"),
          },
        ]}
      >
        {cell}
      </RuntimeActionMenu>
    );
  }
  if (!runtimeShownInstalled(capability, fallbackVersion)) return cell;
  const version = capability ? capability.version : fallbackVersion;
  const label = [t.monitor.machineCol[runtime], version, t.monitor.runtimeLogin.menuLabel]
    .filter(Boolean)
    .join(" ");
  return (
    <RuntimeActionMenu
      label={label}
      testIdPrefix={testIdPrefix}
      items={[
        {
          key: "login",
          label: t.monitor.runtimeLogin.login,
          icon: <KeyIcon size={14} />,
          onSelect: onLogin,
        },
        {
          key: "upgrade",
          label: runtime === "codex" ? t.monitor.runtimeUpgrade.codexUpgrade : t.monitor.runtimeUpgrade.upgrade,
          icon: <DownloadIcon size={14} />,
          onSelect: () => onUpgrade("upgrade"),
        },
      ]}
    >
      {cell}
    </RuntimeActionMenu>
  );
}

/** One runtime's cell in the machine table (T-674d) — the per-runtime version
 * columns that replaced the single ✓/✗ Runtimes digest.
 *
 * Reads the SAME capability map the digest read; nothing new is collected and
 * no version is ever synthesized. A Codex `installed:false` or `loggedIn:false`
 * is the reason placement refuses this machine and a worker sits stamped
 * `machine_unavailable`, and this cell is the only place that reason appears
 * on screen, so it is spelled out as a word rather than an absent version (an
 * empty cell would wrongly read as "we don't know"). `installed:false` is
 * always shown (marked when not fresh); `loggedIn:false` only as the
 * fresh-telemetry chip below.
 *
 * The four honest outcomes, in order:
 *   never reported     → dash, titled "never probed"
 *   installed:false    → "not installed"
 *   version present    → the version verbatim
 *   installed, no ver. → "installed" (the probe answered, without a number)
 * followed by a 未登入 chip whenever the cell shows a version or "installed"
 * and fresh telemetry reports signed out — an installed, up-to-date,
 * logged-out runtime is exactly the case the operator needs to see.
 * A 版本太舊 chip follows a version the warden reports as older than the
 * notification mod needs; unlike 未登入 it also shows on stale telemetry,
 * because it qualifies the version printed beside it, which stays on screen.
 * Only Claude reports it today (the server keeps `below_notify_minimum` for
 * claude alone); the cell does not check the runtime, so the Claude and Codex
 * columns render the same capability fields the same way.
 * ⚠️ Signed in and unknown (no login state reported) both show nothing after
 * the version: owner ruling, do not re-add a mark for either.
 * ⚠️ Owner ruling: stale telemetry carries no login state, so no 未登入 then.
 * ⚠️ Owner ruling: the chip has no hover hint; the word and its column say
 * it all.
 *
 * `fallbackVersion` exists only for Claude: the machine registry has carried
 * its own `claude_version` since T-97ee/T-7c5b, and an older warden reports
 * that without a capability map. Using it keeps the Claude column meaning
 * exactly what it meant before this change. Codex has no such registry field,
 * so it passes null and an absent capability stays an honest unknown.
 *
 * Freshness follows the same rule as the digest (T-b36a): capability telemetry
 * is never cleared on disconnect, so anything sourced from it is MARKED unless
 * the server says it is fresh (`stale === false`). The registry fallback is not
 * telemetry and carries no mark. */
function RuntimeVersionCell({
  capability,
  fallbackVersion,
  stale,
  testIdPrefix,
}: {
  capability?: RuntimeCapability;
  fallbackVersion: string | null;
  stale: boolean | null | undefined;
  testIdPrefix: string;
}) {
  const { t } = useI18n();
  const dash = t.monitor.dash;
  const m = t.monitor.machine;

  // No capability entry at all. Claude may still have the registry version;
  // anything else is the honest "never probed" dash — never a guess.
  if (!capability) {
    return fallbackVersion != null ? (
      <span>{fallbackVersion}</span>
    ) : (
      <span data-hint={m.runtimeUnknown} aria-description={m.runtimeUnknown}>{dash}</span>
    );
  }

  const staleMark = stale !== false && (
    <span
      className="mon-stale"
      data-testid={`${testIdPrefix}-stale`}
      data-hint={m.runtimeStaleHint}
      aria-description={m.runtimeStaleHint}
    >
      {m.runtimeStale}
    </span>
  );

  // A reported false is an ANSWER: say it, do not leave the cell blank.
  if (capability.installed === false) {
    return (
      <CellLine
        value={
          <span className="mon-muted" data-hint={m.runtimeNotInstalledHint} aria-description={m.runtimeNotInstalledHint}>
            {m.runtimeNotInstalled}
          </span>
        }
      >
        {staleMark}
      </CellLine>
    );
  }

  // installed === null with no version is "the probe told us nothing".
  if (capability.installed == null && capability.version == null) {
    return <span data-hint={m.runtimeUnknown} aria-description={m.runtimeUnknown}>{dash}</span>;
  }

  return (
    <CellLine
      value={
        capability.version != null ? (
          <span>{capability.version}</span>
        ) : (
          <span className="mon-muted" data-hint={m.runtimeNoVersionHint} aria-description={m.runtimeNoVersionHint}>
            {m.runtimeNoVersion}
          </span>
        )
      }
    >
      {capability.version != null && capability.belowNotifyMinimum === true && (
        <span className="mon-stale mon-bad" data-testid={`${testIdPrefix}-too-old`}>
          {m.runtimeTooOld}
        </span>
      )}
      {capability.loggedIn === false && stale === false && (
        <span className="mon-stale mon-bad" data-testid={`${testIdPrefix}-logged-out`}>
          {m.runtimeLoggedOut}
        </span>
      )}
      {staleMark}
    </CellLine>
  );
}

/** A machine-table value with its marks (版本太舊, 未登入, 過期, …) on the same
 * line after it. The hardware columns are wide enough for the most their cells
 * carry; the Claude and Codex columns grow to their widest line
 * (useMachineColumnWidths). */
function CellLine({ value, children }: { value: ReactNode; children?: ReactNode }) {
  const marks = Children.toArray(children);
  return (
    <span className="mon-cell-line">
      {value}
      {marks.length > 0 && <span className="mon-cell-marks">{marks}</span>}
    </span>
  );
}

/** The effort chip of one AI-session row, and the guard that keeps its blank
 * honest.
 *
 * Three outcomes, deliberately three:
 *   reported          → the value, in the usual `mon-badge` pill
 *   nothing reporting → nothing at all (the row's other columns are dashes too;
 *                       a marker here would be noise)
 *   reporting, absent → a `mon-stale` chip holding the dash
 *
 * The third is the whole point. An agent that is online and landing context% /
 * cost / account but never sends `effort` looked EXACTLY like one that has not
 * started reporting — both were an empty badge slot — and that is how a missing
 * field survived unnoticed for months. The chip is the same quiet muted-outline
 * marker the machine table already uses to say "this blank has a reason"
 * (`mon-stale`, T-b36a), NOT the alarming `mon-bad` tint: nothing is broken on
 * the operator's side, a value is simply owed and absent. */
function EffortBadge({
  effort,
  reporting,
  dash,
}: {
  effort: string;
  reporting: boolean;
  dash: string;
}) {
  const { t } = useI18n();
  if (effort) return <span className="mon-badge">{effort}</span>;
  if (!reporting) return null;
  return (
    <span
      className="mon-stale"
      data-testid="mon-effort-missing"
      data-hint={t.mp.effort}
      aria-description={t.mp.effort}
    >
      {dash}
    </span>
  );
}

/** Format a percentage, honest "—" when the source is null (never fabricated). */
function pctText(v: number | null, dash: string): string {
  return v != null ? `${Math.round(v)}%` : dash;
}

function contextText(
  pct: number | null,
  runtime: "claude" | "codex" | "",
  window: number | null,
  compactions: number | null,
  dash: string,
  limitLabel: (window: number) => string,
  compactionLabel: (n: number) => string
): string {
  const text = pctText(pct, dash);
  if (runtime !== "codex") return text;
  const limit = window != null ? ` · ${limitLabel(window)}` : "";
  const count = compactions != null ? ` (${compactionLabel(compactions)})` : "";
  return `${text}${limit}${count}`;
}

/** Power state for a machine row: AC (🔌) vs battery (🔋), with the battery
 * level appended when known. Honest "—" when no power source was reported. */
function powerText(
  acPower: boolean | null,
  batteryPct: number | null,
  dash: string
): string {
  if (acPower == null) return dash;
  const icon = acPower ? "🔌" : "🔋";
  return batteryPct != null ? `${icon} ${batteryPct}%` : icon;
}

type InstallOs = "mac" | "linux" | "windows";
const INSTALL_OSES: InstallOs[] = ["mac", "linux", "windows"];

/** One command the user is meant to paste: the command box, its icon-only
 * button beside it, and a message line under the box. Every command in the
 * 安裝機器 dialog goes through this one layout, so on every OS tab the boxes are
 * the same width with their edges lined up and the buttons are the same size.
 * The message line is always mounted and only its text changes: a live region
 * that arrives already holding its words is not announced by most screen
 * readers. */
function CommandBox({
  text,
  expired = false,
  codeTestId,
  message,
  srMessage = "",
  children,
}: {
  text: string;
  expired?: boolean;
  codeTestId?: string;
  message: string;
  /** Read out but not shown: a success is already the button's check mark. */
  srMessage?: string;
  children: ReactNode;
}) {
  return (
    <div className="mon-install__cmd-line">
      <div className="mon-install__cmd-body">
        <code
          className={`mon-install__cmd-text${expired ? " mon-install__cmd--expired" : ""}`}
          data-testid={codeTestId}
        >
          {text}
        </code>
        {children}
      </div>
      <div className="mon-install__cmd-msg" role="status">
        {message ? (
          <span className="mon-install__cmd-msg-text">{message}</span>
        ) : srMessage ? (
          <span className="mon-install__sr-text">{srMessage}</span>
        ) : null}
      </div>
    </div>
  );
}

function CommandIconButton({
  label,
  testId,
  disabled,
  onClick,
  children,
}: {
  label: string;
  testId?: string;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className="btn btn--ghost mon-install__cmd-icon"
      aria-label={label}
      data-hint={label}
      data-testid={testId}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

type CopyResult = "idle" | "copied" | "failed";

/** The last copy's result, shown for a while and then cleared. One state, not
 * a copied flag plus a failed flag, so a check mark and a failure never show
 * together; each new result restarts the clock instead of being cut short by
 * the previous one's timer. */
function useCopyResult() {
  const [result, setResult] = useState<CopyResult>("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const show = useCallback((next: CopyResult, ms: number) => {
    window.clearTimeout(timer.current);
    setResult(next);
    timer.current = window.setTimeout(() => setResult("idle"), ms);
  }, []);
  const reset = useCallback(() => {
    window.clearTimeout(timer.current);
    setResult("idle");
  }, []);
  return { result, show, reset };
}

/** A fixed command (no expiry) with its own copy button. */
function CopyableCommand({ command }: { command: string }) {
  const { t } = useI18n();
  const m = t.monitor.machine;
  const { result: state, show } = useCopyResult();
  async function copy() {
    try {
      await navigator.clipboard.writeText(command);
      show("copied", 1600);
    } catch {
      show("failed", 1600);
    }
  }
  return (
    <CommandBox
      text={command}
      message={state === "failed" ? m.copyCmdError : ""}
      srMessage={state === "copied" ? m.copied : ""}
    >
      <CommandIconButton
        label={state === "copied" ? m.copied : m.copy}
        onClick={() => void copy()}
      >
        {state === "copied" ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
      </CommandIconButton>
    </CommandBox>
  );
}

/** The 安裝機器 dialog for a remote machine: per-OS where-to-paste guidance
 * ending with the machine's own boot command. The boot command is fetched ONCE
 * when the dialog mounts and its copy button copies exactly that displayed
 * string — re-fetching on copy would mint a second claim code and hand the user
 * a command different from the one on screen. It carries only the one-time
 * claim code (never the warden token) and is never logged. */
export function MachineInstallDialog({
  machineId,
  displayName,
  onClose,
}: {
  machineId: string;
  displayName: string;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const m = t.monitor.machine;
  const [os, setOs] = useState<InstallOs>("mac");
  const [command, setCommand] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const [fetchFailed, setFetchFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [expired, setExpired] = useState(false);
  const { result: copyResult, show: showCopyResult, reset: resetCopyResult } =
    useCopyResult();
  // A copy still waiting on the clipboard when the command is regenerated must
  // not put its check mark or error next to the new command.
  const attemptRef = useRef(attempt);
  // Background tabs and a sleeping laptop delay timers, so the deadline itself
  // is what decides expiry; the timer only makes it show up on time.
  const expiresAt = useRef<number | null>(null);
  const checkExpired = () => {
    const past = expiresAt.current != null && Date.now() >= expiresAt.current;
    if (past) setExpired(true);
    return past;
  };

  useEffect(() => {
    let live = true;
    let expiryTimer: number | undefined;
    expiresAt.current = null;
    setCommand(null);
    setExpired(false);
    setFetchFailed(false);
    attemptRef.current = attempt;
    resetCopyResult();
    // A browser on the encrypted channel gets the command that pins the station
    // key and the warden hash; the old one stays for browsers off the channel
    // (enforce off only: with enforce on, nothing else reaches the station).
    let viaChannel = false;
    browserChannelState()
      .then(
        (s) => s.state === "active",
        () => false,
      )
      .then((onChannel) => {
        viaChannel = onChannel;
        return onChannel ? api.getMachineInstallCommand(machineId) : api.getMachineBootCommand(machineId);
      })
      .then(
      (c) => {
        if (!live) return;
        setPinned(viaChannel);
        expiresAt.current = Date.now() + c.expiresInSecs * 1000;
        setCommand(c.command);
        expiryTimer = window.setTimeout(() => setExpired(true), c.expiresInSecs * 1000);
      },
      () => {
        if (live) setFetchFailed(true);
      }
    );
    return () => {
      live = false;
      window.clearTimeout(expiryTimer);
    };
  }, [machineId, attempt, resetCopyResult]);
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") checkExpired();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);
  const regenerate = () => setAttempt((n) => n + 1);

  async function copyBoot() {
    if (command == null || expired || checkExpired()) return;
    const forAttempt = attempt;
    let ok = true;
    try {
      await navigator.clipboard.writeText(command);
    } catch {
      ok = false;
    }
    if (attemptRef.current !== forAttempt) return;
    if (ok) showCopyResult("copied", 1600);
    else showCopyResult("failed", 2400);
  }

  const osLabel: Record<InstallOs, string> = {
    mac: m.installOsMac,
    linux: m.installOsLinux,
    windows: m.installOsWindows,
  };
  const pasteHint: Record<InstallOs, string> = {
    mac: m.installPasteMac,
    linux: m.installPasteLinux,
    windows: m.installPasteWindows,
  };
  const bootMessage = fetchFailed
    ? m.copyBootCmdError
    : expired
      ? m.installCmdExpired
      : copyResult === "failed"
        ? m.copyBootCmdCopyError
        : "";
  const copied = copyResult === "copied";

  return (
    <div
      className="mon-confirm"
      data-testid="mon-install-dialog"
      role="dialog"
      aria-modal="true"
    >
      <div className="mon-confirm__box mon-confirm__box--accent mon-install__box">
        <div className="mon-cmd__head">
          <span className="mon-confirm__title">
            {m.installTitle} · {displayName}
          </span>
          <button
            type="button"
            className="btn btn--ghost mon-cmd__close"
            aria-label={m.close}
            onClick={onClose}
          >
            {m.close}
          </button>
        </div>
        <div
          className="mon-install__tabs"
          role="tablist"
          aria-label={m.installOsLabel}
        >
          {INSTALL_OSES.map((o) => (
            <button
              key={o}
              type="button"
              role="tab"
              id={`mon-install-tab-${o}`}
              aria-selected={os === o}
              aria-controls="mon-install-steps"
              data-testid={`mon-install-tab-${o}`}
              className={`mon-install__tab${
                os === o ? " mon-install__tab--active" : ""
              }`}
              onClick={() => setOs(o)}
            >
              {osLabel[o]}
            </button>
          ))}
        </div>
        <div
          className="mon-install__steps"
          id="mon-install-steps"
          role="tabpanel"
          aria-labelledby={`mon-install-tab-${os}`}
          data-testid="mon-install-steps"
        >
          <p className="mon-install__step-sub">{m.installRequirements}</p>
          {os === "windows" && (
            <div className="mon-install__step" data-testid="mon-install-wsl">
              <div className="mon-install__step-title">{m.installWslTitle}</div>
              <div className="mon-install__step-sub">{m.installWslInstall}</div>
              <CopyableCommand command="wsl --install -d Ubuntu" />
              <div className="mon-install__step-sub">{m.installWslReboot}</div>
            </div>
          )}
          <div className="mon-install__step">
            <div className="mon-install__step-title" data-testid="mon-install-paste-hint">
              {pasteHint[os]}
            </div>
            <CommandBox
              text={fetchFailed ? "" : (command ?? m.installCmdLoading)}
              expired={expired}
              codeTestId="mon-boot-cmd"
              message={bootMessage}
              srMessage={copied ? m.copied : ""}
            >
              {fetchFailed || expired ? (
                <CommandIconButton
                  label={m.installCmdRegenerate}
                  testId="mon-copy-boot-cmd-btn"
                  onClick={regenerate}
                >
                  <RefreshIcon size={14} />
                </CommandIconButton>
              ) : (
                <CommandIconButton
                  label={copied ? m.copied : m.copy}
                  testId="mon-copy-boot-cmd-btn"
                  disabled={command == null}
                  onClick={() => void copyBoot()}
                >
                  {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                </CommandIconButton>
              )}
            </CommandBox>
          </div>
        </div>
        <p className="mon-install__note">{m.installCmdOneTime}</p>
        {pinned && (
          <p className="mon-install__note" data-testid="mon-install-pinned">
            {m.installCmdPinned}
          </p>
        )}
      </div>
    </div>
  );
}

// ── §3 AI 會話 — the sortable columns ────────────────────────────────────────
type SessionSortCol =
  | "member"
  | "machine"
  | "account"
  | "model"
  | "context"
  | "estCost";
type SessionSort = { col: SessionSortCol; dir: "asc" | "desc" };

/** The six values the AI-session table actually PUTS ON SCREEN for one row.
 *
 * Why this type exists: the two lanes reach those six values by different
 * routes (the 成員 cell genuinely differs — roster name vs the outsource
 * codename — and the other five read the same `MonSessionView` through `session`
 * vs `session?`). Deriving them ONCE here and handing the same object to both
 * the sort comparator and the row's own JSX is what stops a column from being
 * ordered by one ruler and rendered by another. A row component must render
 * these fields, never re-reach for the underlying DTO — that is the whole
 * protection, and it is structural rather than a convention to remember.
 *
 * Empty string / null mean "this cell shows the dash"; the comparator sinks
 * those to the bottom in BOTH directions.
 *
 * `context` and `estCost` carry the NUMBER the cell's text is a rendering of
 * (`contextText(pct, …)` and `formatCost(total)` are pure functions of it), so
 * the column orders by magnitude — 100% above 42%, not below it as the printed
 * strings would sort. */
export type SessionCells = {
  /** The row's main identity line. */
  member: string;
  machine: string;
  account: string;
  model: string;
  /** The percentage `contextText` prints; null ⇒ dash. */
  context: number | null;
  /** live + banked; null ⇒ dash (BOTH sources absent). */
  estCost: number | null;
};

type SessionRowItem =
  | {
      key: string;
      kind: "member";
      session: MonSessionView;
      roster: Member | undefined;
      cells: SessionCells;
    }
  | {
      key: string;
      kind: "outsource";
      worker: OutsourceWorkerView;
      session: MonSessionView | undefined;
      cells: SessionCells;
    };

function totalSessionCost(s: MonSessionView | undefined): number | null {
  // Cumulative cost = live + banked, aligned with the detail panel est.$
  // (MemberDetailPanel). On the edge-triggered live→banked pop at ended
  // sessions the live cost moves into bankedCost, so summing keeps an idle
  // row's total instead of blinking to "—". Honest: dash only when BOTH are
  // null (no source at all); live/banked never overlap (no double-count).
  return s?.cost == null && s?.bankedCost == null
    ? null
    : (s?.cost ?? 0) + (s?.bankedCost ?? 0);
}

function memberSessionCells(
  session: MonSessionView,
  roster: Member | undefined
): SessionCells {
  return {
    member: roster?.name ?? session.name,
    machine: session.machine,
    account: session.account,
    model: session.model,
    context: session.contextPct,
    estCost: totalSessionCost(session),
  };
}

function outsourceSessionCells(
  worker: OutsourceWorkerView,
  session: MonSessionView | undefined
): SessionCells {
  return {
    member: worker.codename,
    // 機器 / 帳號 come off the SESSION, exactly like the member row. The worker
    // DTO's own machine is the spawn DISPATCH TARGET (server projectWorker
    // prefers it over the observed host), i.e. where the worker was SENT — an
    // intent, on a surface the owner ruled must show reported state.
    machine: session?.machine ?? "",
    account: session?.account ?? "",
    model: session?.model ?? "",
    context: session?.contextPct ?? null,
    estCost: totalSessionCost(session),
  };
}

function compareSessionRows(
  a: SessionRowItem,
  b: SessionRowItem,
  sort: SessionSort
): number {
  const av = a.cells[sort.col];
  const bv = b.cells[sort.col];
  // A cell showing the dash has no place on the scale, so it sinks to the
  // bottom of BOTH directions rather than flipping to the top under 降冪.
  const aMissing = av == null || av === "";
  const bMissing = bv == null || bv === "";
  if (aMissing || bMissing) return aMissing && bMissing ? 0 : aMissing ? 1 : -1;
  const base =
    typeof av === "number" && typeof bv === "number"
      ? av - bv
      : String(av).localeCompare(String(bv), undefined, {
          numeric: true,
          sensitivity: "base",
        });
  return sort.dir === "asc" ? base : -base;
}

/** One sortable column header. The control is a real `<button>` so Tab reaches
 * it and Enter/Space fire it without a hand-rolled key handler; `aria-sort`
 * lives on the `<th>`, where assistive tech looks for it. */
function SessionSortHeader({
  col,
  label,
  left,
  sort,
  onSort,
}: {
  col: SessionSortCol;
  label: string;
  left?: boolean;
  sort: SessionSort | null;
  onSort: (col: SessionSortCol) => void;
}) {
  const active = sort?.col === col;
  return (
    <th
      className={left ? "mon-table__left" : undefined}
      aria-sort={
        active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"
      }
    >
      <button
        type="button"
        className="mon-sort"
        data-testid={`mon-sort-${col}`}
        onClick={() => onSort(col)}
      >
        <span>{label}</span>
        <span className="mon-sort__arrow" aria-hidden="true">
          {active ? (sort.dir === "asc" ? "▲" : "▼") : ""}
        </span>
      </button>
    </th>
  );
}

/** The §3 table's header row. Extracted and EXPORTED so the visual guard mounts
 * the REAL header instead of a hand-copied one: the guard measures the table's
 * horizontal overflow, and a copy of the thead cannot see a change to the
 * header's own min-content width (e.g. the sort arrow slot, T-135). */
export function SessionsTableHead({
  sort,
  onSort,
}: {
  sort: SessionSort | null;
  onSort: (col: SessionSortCol) => void;
}) {
  const { t } = useI18n();
  return (
    <thead>
      <tr>
        <SessionSortHeader
          col="member"
          label={t.monitor.sessionCol.member}
          left
          sort={sort}
          onSort={onSort}
        />
        <SessionSortHeader
          col="machine"
          label={t.monitor.sessionCol.machine}
          left
          sort={sort}
          onSort={onSort}
        />
        <SessionSortHeader
          col="account"
          label={t.monitor.sessionCol.account}
          left
          sort={sort}
          onSort={onSort}
        />
        <SessionSortHeader
          col="model"
          label={t.monitor.sessionCol.model}
          left
          sort={sort}
          onSort={onSort}
        />
        <SessionSortHeader
          col="context"
          label={`🧠 ${t.monitor.sessionCol.context}`}
          sort={sort}
          onSort={onSort}
        />
        <SessionSortHeader
          col="estCost"
          label={`💲 ${t.monitor.sessionCol.estCost}`}
          sort={sort}
          onSort={onSort}
        />
      </tr>
    </thead>
  );
}

/** One session row. The member cell prefers the roster member (real name /
 * status / lastSeen); the click-through only appears when a roster match exists.
 * The effort badge shows the REAL live effort self-reported from the session's
 * telemetry (NOT the roster's owner-intent member.effort) — dash when unreported.
 *
 * Every printed column comes from `cells` (see SessionCells): the same object
 * the sort comparator ranked this row by. */
export function SessionRow({
  session,
  roster,
  cells,
  dash,
  onOpen,
}: {
  session: MonSessionView;
  roster: Member | undefined;
  cells: SessionCells;
  dash: string;
  onOpen: () => void;
}) {
  const { t, msg } = useI18n();

  const roleKey = roster?.role ?? session.role;
  // REAL live effort from the session's telemetry (self-reported statusLine);
  // "" → no badge (honest dash, never the roster owner-intent fallback).
  const effort = session.effort;

  // i18n label for a known seed key; a CUSTOM role falls back to the roster
  // member's server-resolved title (roleName), then the raw key.
  const roleLabel =
    (t.office.role as Record<string, string>)[roleKey] ??
    (roster?.roleName || roleKey);

  return (
    <tr
      // Marks a row of the §3 table REGARDLESS of lane, so a guard can count
      // the merged list. The outsource lane keeps its own `mon-outsource-row`
      // testid (one `data-testid` per node), hence a separate attribute rather
      // than a second testid.
      data-session-row=""
      className={roster ? "mon-row--clickable" : undefined}
      onClick={roster ? onOpen : undefined}
      role={roster ? "button" : undefined}
      tabIndex={roster ? 0 : undefined}
      onKeyDown={
        roster
          ? (e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                onOpen();
              }
            }
          : undefined
      }
    >
      <td className="mon-table__left" data-label={t.monitor.sessionCol.member}>
        <div className="mon-member">
          {/* No roster match → session-only data has no lifecycle (no real
           * presence to show): no dot, role only. */}
          {roster ? (
            <PresenceAvatar presence={roster.lifecycle}>
              <Avatar size={34} {...memberDefaultAvatar(roster)} />
            </PresenceAvatar>
          ) : (
            <Avatar size={34} kind="staff" />
          )}
          <div className="mon-member__body">
            <div className="mon-member__name">{cells.member}</div>
            <div className="mon-member__sub">
              {roster ? (
                <PresenceBadge member={roster} dot={false} />
              ) : (
                <span>{roleLabel}</span>
              )}
            </div>
          </div>
        </div>
      </td>
      <td className="mon-table__left" data-label={t.monitor.sessionCol.machine}>
        {cells.machine || dash}
      </td>
      {/* account tag joined onto the session wire (toMonSession) — honest dash
       * when the member never reported one */}
      <td
        className={`mon-table__left${cells.account ? "" : " mon-muted"}`}
        data-label={t.monitor.sessionCol.account}
      >
        {cells.account || dash}
      </td>
      <td className="mon-table__left" data-label={t.monitor.sessionCol.model}>
        <span className="mon-model">{cells.model || dash}</span>
        <EffortBadge
          effort={effort}
          reporting={isReportingTelemetry(session)}
          dash={dash}
        />
      </td>
      <td data-label={t.monitor.sessionCol.context}>
        {contextText(cells.context, session.runtime, session.autoCompactWindow, session.compactionCount, dash, msg.monitorContextLimit, t.mp.compactionCount)}
        <AutoCompactWindowMark window={session.autoCompactWindow} runtime={session.runtime} />
      </td>
      <td data-label={t.monitor.sessionCol.estCost}>
        {cells.estCost != null ? formatCost(cells.estCost) : dash}
      </td>
    </tr>
  );
}

/** One outsource-worker session row. Shares the SessionRow td shape so the two
 * kinds read as a single list. The member cell shows the codename over its
 * task context (title → type → 任務編號) so the reader can tell WHAT the
 * worker is doing; every runtime column falls back to an honest dash
 * when the worker never reported it.
 *
 * The row IS clickable (T-cf32; owner ruling — same whole-row affordance as
 * SessionRow above, no separate avatar hit-target). This note used to say the
 * opposite ("non-clickable — a worker has no detail entry, a fake click
 * target would be dishonest"); that premise is now STALE, not current fact —
 * `WorkerDetailPanel` (frontend/src/components/WorkerDetailPanel.tsx) and its
 * route (`#office/worker/<id>`, hashRoute.ts) have existed since T-ba6b/
 * T-f190 and OfficePage's OutsourcePanel already opens them. `onOpen` (passed
 * by the caller) routes there — a REAL, already-existing destination, not an
 * invented one, so the honesty concern the old comment raised still holds; it
 * is just satisfied a different way than the member row (which stays on
 * Monitor's own `#monitor/member/<id>`; there is no monitor-scoped worker
 * route, so this one crosses to the office page that owns the panel instead
 * of duplicating it here). */
export function OutsourceSessionRow({
  worker,
  session,
  cells,
  dash,
  onOpen,
}: {
  worker: OutsourceWorkerView;
  /** The worker's own row in the unified `sessions` array (joined by `ow-` id).
   * `undefined` = it has reported no telemetry at all. */
  session?: MonSessionView;
  /** The six printed values (see SessionCells) — the same object this row was
   * sorted by, so the column cannot rank one thing and print another. */
  cells: SessionCells;
  dash: string;
  onOpen: () => void;
}) {
  const { t, msg } = useI18n();

  // Task context for the sub-line: the bound task's title first, then its type
  // label (the type key when the name is empty), then the task number — honest
  // dash when none resolved. Not a sortable column.
  const context =
    worker.taskTitle ||
    taskTypeLabel(t, worker.taskTypeKey ?? "", worker.taskTypeName ?? "") ||
    worker.taskNo ||
    dash;

  return (
    <tr
      className="mon-row--clickable"
      onClick={onOpen}
      role="button"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen();
        }
      }}
      data-testid="mon-outsource-row"
      data-session-row=""
    >
      <td className="mon-table__left" data-label={t.monitor.sessionCol.member}>
        <div className="mon-member">
          <PresenceAvatar presence={worker.presence}>
            <Avatar size={34} {...memberDefaultAvatar(worker)} />
          </PresenceAvatar>
          <div className="mon-member__body">
            <div className="mon-member__name">{cells.member || dash}</div>
            <div className="mon-member__sub">
              <RuntimeLoginWarningMark
                warnings={worker.runtimeLoginWarnings}
                modelCallWarnings={worker.modelCallWarnings}
              />
              <ChannelLegacyMemberMark memberId={worker.id} machineId={worker.desiredMachineId} />
              <span>{context}</span>
            </div>
          </div>
        </div>
      </td>
      {/* 機器 / 帳號 come off the SESSION, exactly like the member row above.
        * The worker DTO's own machine is the spawn DISPATCH TARGET (server
        * projectWorker prefers it over the observed host), i.e. where the
        * worker was SENT — an intent, on a surface the owner ruled must show
        * reported state. Owner accepted the cost explicitly: a just-dispatched
        * worker that has not connected yet shows a dash here rather than the
        * machine it was aimed at. */}
      <td className="mon-table__left" data-label={t.monitor.sessionCol.machine}>
        {cells.machine || dash}
      </td>
      <td
        className={`mon-table__left${cells.account ? "" : " mon-muted"}`}
        data-label={t.monitor.sessionCol.account}
      >
        {cells.account || dash}
      </td>
      <td className="mon-table__left" data-label={t.monitor.sessionCol.model}>
        <span className="mon-model">{cells.model || dash}</span>
        <EffortBadge
          effort={session?.effort ?? ""}
          reporting={isReportingTelemetry(session)}
          dash={dash}
        />
      </td>
      <td data-label={t.monitor.sessionCol.context}>
        {contextText(cells.context, session?.runtime ?? "", session?.autoCompactWindow ?? null, session?.compactionCount ?? null, dash, msg.monitorContextLimit, t.mp.compactionCount)}
        <AutoCompactWindowMark window={session?.autoCompactWindow ?? null} runtime={session?.runtime ?? ""} />
      </td>
      <td data-label={t.monitor.sessionCol.estCost}>
        {cells.estCost != null ? formatCost(cells.estCost) : dash}
      </td>
    </tr>
  );
}

/** One account usage card (Monitor §1). Shape-complete for the warden slice; in
 * M1 accounts is empty so this never renders. Every metric is honest — "—" when
 * the source is null. */
/** Exported for the CT visual guard (the pill's placement inside the cost line
 * and the confirm's coverage are real-browser questions). */
export function AccountCard({
  account,
  onRename,
  onDetail,
  onResetCost,
}: {
  account: MonAccountView;
  onRename: (next: string) => void;
  onDetail: () => void;
  onResetCost: () => Promise<void>;
}) {
  const { t, msg } = useI18n();
  const now = useNowSeconds();
  const dash = t.monitor.dash;
  const overheated = account.sevenDay?.overheated === true;
  const costText = account.cost != null ? formatCost(account.cost) : dash;
  // 帳號歸零 is IRREVERSIBLE — nothing is retained server-side and there is no
  // undo route — so the click never fires it. The confirm is the whole safety
  // mechanism, exactly as on the member panel.
  const [costResetOpen, setCostResetOpen] = useState(false);
  const [costResetPending, setCostResetPending] = useState(false);
  const [costResetError, setCostResetError] = useState<string | null>(null);

  async function handleCostReset() {
    setCostResetPending(true);
    setCostResetError(null);
    try {
      await onResetCost();
      setCostResetOpen(false);
    } catch {
      // Keep the modal open and say so: a reset that silently failed looks
      // exactly like one that worked — the card renders the dash either way.
      setCostResetError(t.monitor.costResetError);
    } finally {
      setCostResetPending(false);
    }
  }

  return (
    <div className="mon-acct">
      <div className="mon-acct__head">
        <div className="mon-acct__id">
          <span
            className={`status-dot ${
              overheated ? "status-dot--offline mon-dot--hot" : "status-dot--online"
            }`}
            aria-hidden
          />
          {/* display_name is editable; the PATCH target is the stable id
           * (account.account, wired via onRename at the call site) */}
          <InlineEdit
            value={account.displayName}
            onCommit={onRename}
            ariaLabel={t.monitor.renameAccount}
            placeholder={t.monitor.renamePlaceholder}
            displayClassName="mon-acct__name"
          />
          {/* 機器名 chip removed (T-cb1f): it read the SAME MonAccountView.machine
           * string the 帳號詳情 modal's 使用機器 row renders, so the modal is a
           * strict superset — single- or multi-machine, the text was identical.
           * Zero information lost; the card head stays for identity + rename. */}
          {/* 詳情 entry (T-a9a7) — a dedicated small button, NOT a whole-card
           * onClick (the head already hosts the InlineEdit rename click). */}
          <button
            type="button"
            className="mon-acct__detailbtn"
            onClick={onDetail}
            data-testid="mon-acct-detail-open"
          >
            {t.monitor.detail.open}
          </button>
        </div>
        <div className="mon-acct__cost">
          {t.monitor.estimate} {costText}
          <button
            type="button"
            className="mp-cost-reset"
            data-testid="mon-acct-cost-reset"
            // Nothing accumulated ⇒ nothing to destroy. The condition is the
            // SAME one the figure renders the dash for, so the button and the
            // value can never disagree.
            disabled={costResetPending || account.cost == null}
            data-hint={t.monitor.costResetHint}
            aria-description={t.monitor.costResetHint}
            onClick={() => setCostResetOpen(true)}
          >
            {t.monitor.costReset}
          </button>
        </div>
      </div>
      {costResetOpen && (
        <ConfirmModal
          testId="mon-acct-cost-reset-confirm"
          confirmTestId="mon-acct-cost-reset-confirm-btn"
          body={msg.accountCostResetConfirmBody(costText)}
          error={costResetError}
          cancelLabel={t.common.cancel}
          confirmLabel={t.monitor.costResetConfirm}
          busy={costResetPending}
          danger
          onCancel={() => {
            setCostResetOpen(false);
            setCostResetError(null);
          }}
          onConfirm={() => void handleCostReset()}
        />
      )}

      {account.limitReached && (
        <div className="mon-acct__limit" data-testid="mon-acct-limit-reached">
          {msg.monitorLimitReached(account.limitReached.resetsAt, now)}
        </div>
      )}

      <UsageBar
        label={t.monitor.fiveHour}
        usagePct={account.fiveHour?.usagePct ?? null}
        timePct={account.fiveHour?.timePct ?? null}
        measuredAt={account.fiveHour?.measuredAt ?? null}
        overheated={false}
        dash={dash}
        usageLabel={t.monitor.usage}
        timeLabel={t.monitor.time}
        overheatedLabel={t.monitor.overheated}
        measuredAgo={msg.monitorMeasuredAgo}
      />
      <UsageBar
        label={t.monitor.sevenDay}
        usagePct={account.sevenDay?.usagePct ?? null}
        timePct={account.sevenDay?.timePct ?? null}
        measuredAt={account.sevenDay?.measuredAt ?? null}
        overheated={overheated}
        dash={dash}
        usageLabel={t.monitor.usage}
        timeLabel={t.monitor.time}
        overheatedLabel={t.monitor.overheated}
        measuredAgo={msg.monitorMeasuredAgo}
      />
    </div>
  );
}

/** Split the stable account key "<account identifier>/<orgUuid>" at the LAST "/" — the
 * reporter (contextreport.readClaudeAccount, T-f694) makes the second dimension
 * the org uuid OR absent, so a bare account identifier (no "/") yields orgUuid null.
 * Exported for unit tests. */
export function splitAccountKey(key: string): {
  accountIdentifier: string;
  orgUuid: string | null;
} {
  const i = key.lastIndexOf("/");
  if (i < 0) return { accountIdentifier: key, orgUuid: null };
  return { accountIdentifier: key.slice(0, i), orgUuid: key.slice(i + 1) };
}

/** Parse the reporter label "<base>(<org>)" (contextreport.readClaudeAccountLabel
 * fixed contract: base — email, or displayName fallback — first, org name as
 * the TRAILING parenthesis; no parenthesis → no org). Exported for unit tests. */
export function parseAccountLabel(label: string): {
  base: string;
  org: string | null;
} {
  if (label.endsWith(")")) {
    const i = label.lastIndexOf("(");
    if (i > 0) {
      return { base: label.slice(0, i), org: label.slice(i + 1, -1) };
    }
  }
  return { base: label, org: null };
}

/** 帳號詳情 modal (T-a9a7) — the real identity behind one claude account row:
 * key 全文 / account identifier / org UUID 維度 / email / org / 回報標籤原文 / 機器 / 成本.
 * email+org derive ONLY from the owner-only accountLabel (null → honest "—",
 * never guessed from displayName). Same dim-overlay + card language as
 * MemberDetailPanel's 事件統計 window; closes via ✕, Esc, or the backdrop. */
function AccountDetailModal({
  account,
  onClose,
}: {
  account: MonAccountView;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const dash = t.monitor.dash;
  const rootRef = useRef<HTMLDivElement>(null);
  useEscapeLayer(onClose, rootRef);

  const { accountIdentifier, orgUuid } = splitAccountKey(account.account);
  const label =
    account.accountLabel != null ? parseAccountLabel(account.accountLabel) : null;

  const rows: { key: string; label: string; value: string; code?: boolean }[] = [
    { key: "key", label: t.monitor.detail.accountKey, value: account.account, code: true },
    { key: "account", label: t.monitor.detail.accountIdentifier, value: accountIdentifier || dash, code: true },
    {
      key: "orgUuid",
      label: t.monitor.detail.orgUuid,
      value: orgUuid ?? dash,
      code: orgUuid != null,
    },
    { key: "email", label: t.monitor.detail.email, value: label?.base || dash },
    { key: "org", label: t.monitor.detail.org, value: label?.org || dash },
    {
      key: "label",
      label: t.monitor.detail.labelRaw,
      value: account.accountLabel ?? dash,
    },
    {
      key: "machines",
      label: t.monitor.detail.machines,
      value: account.machine || dash,
    },
    {
      key: "cost",
      label: t.monitor.detail.estCost,
      value: account.cost != null ? formatCost(account.cost) : dash,
    },
  ];

  return (
    <div
      ref={rootRef}
      className="mon-detailmodal"
      role="dialog"
      aria-modal="true"
      aria-label={t.monitor.detail.title}
      data-testid="mon-acct-detail-modal"
      onClick={onClose}
    >
      <div className="mon-detailbox" onClick={(e) => e.stopPropagation()}>
        <div className="mon-detailhead">
          <span className="mon-detailtitle">{t.monitor.detail.title}</span>
          <code className="mon-detailchip">{account.displayName}</code>
          <span className="mon-detailspacer" />
          <button
            type="button"
            className="mon-detailclose"
            aria-label={t.monitor.detail.close}
            onClick={onClose}
            data-testid="mon-acct-detail-close"
          >
            <CloseIcon size={15} />
          </button>
        </div>
        <div className="mon-detailgrid" data-testid="mon-acct-detail-body">
          {rows.map((row) => (
            <div className="mon-detailrow" key={row.key}>
              <span className="mon-detaillabel">{row.label}</span>
              {row.code && row.value !== dash ? (
                <code className="mon-detailvalue mon-detailvalue--code">
                  {row.value}
                </code>
              ) : (
                <span className="mon-detailvalue">{row.value}</span>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 機器詳情: the machine's name, its full id and its OffiCraft disk usage with
 * the breakdown. The same shell as the account detail, closing the same ways. */
function MachineDetailModal({
  machine: m,
  usage,
  onClose,
}: {
  machine: MachineView;
  usage: MachineDiskUsageView | null | undefined;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const rootRef = useRef<HTMLDivElement>(null);
  useEscapeLayer(onClose, rootRef);
  const total = !usage
    ? t.monitor.diskUsage.notMeasured
    : usage.totalBytes === null
      ? t.monitor.dash
      : formatBytes(usage.totalBytes);

  return (
    <div
      ref={rootRef}
      className="mon-detailmodal"
      role="dialog"
      aria-modal="true"
      aria-label={t.monitor.machine.detailTitle}
      data-testid="mon-machine-detail-modal"
      onClick={onClose}
    >
      <div className="mon-detailbox" onClick={(e) => e.stopPropagation()}>
        <div className="mon-detailhead">
          <span className="mon-detailtitle mon-detailtitle--name" data-testid="mon-machine-detail-name">
            {m.displayName}
          </span>
          <button
            type="button"
            className="mon-detailclose"
            aria-label={t.monitor.detail.close}
            onClick={onClose}
            data-testid="mon-machine-detail-close"
          >
            <CloseIcon size={15} />
          </button>
        </div>
        <div className="mon-detailgrid">
          <div className="mon-detailrow">
            <span className="mon-detaillabel">{t.monitor.machine.machineId}</span>
            <code className="mon-detailvalue mon-detailvalue--code" data-testid="mon-machine-detail-id">
              {m.machineId}
            </code>
          </div>
          <div className="mon-detailrow">
            <span className="mon-detaillabel">{t.monitor.diskUsage.total}</span>
            <span className="mon-detailvalue" data-testid="mon-machine-detail-total">
              {total}
            </span>
          </div>
        </div>
        {usage && <DiskUsageBreakdown usage={usage} />}
      </div>
    </div>
  );
}

/** One usage window: a "用量 X% · 時間 Y%" label + a progress bar (fill = usage,
 * marker = time). Red when the window is overheated. */
function UsageBar({
  label,
  usagePct,
  timePct,
  measuredAt,
  overheated,
  dash,
  usageLabel,
  timeLabel,
  overheatedLabel,
  measuredAgo,
}: {
  label: string;
  usagePct: number | null;
  timePct: number | null;
  measuredAt: number | null;
  overheated: boolean;
  dash: string;
  usageLabel: string;
  timeLabel: string;
  overheatedLabel: string;
  measuredAgo: (age: string) => string;
}) {
  const usageText = usagePct != null ? `${usagePct}%` : dash;
  const timeText = timePct != null ? `${timePct}%` : dash;
  // The age rides ALONGSIDE the usage number, always, whenever the BE supplied
  // one — not only past some staleness threshold (T-3b90). A label that only
  // appears once a number has gone stale is itself only correct at the moment
  // you happen to look: the owner who closed this tab on day one and reopens
  // it on day three must be able to read the number's age off the card the
  // same way, and a threshold this side of the wire would be a second home for
  // a rule the BE already owns. No stamp → say nothing rather than imply "now".
  const ageText =
    usagePct != null && measuredAt != null
      ? measuredAgo(formatDuration(Math.max(0, Date.now() / 1000 - measuredAt)))
      : null;
  const fillW = usagePct != null ? Math.min(100, Math.max(0, usagePct)) : 0;
  const markerL = timePct != null ? Math.min(100, Math.max(0, timePct)) : null;

  return (
    <div className="mon-usage">
      <div className="mon-usage__label">
        <span className="mon-usage__window">{label}</span>
        <span className="mon-usage__stats">
          · {usageLabel} {usageText}
          {ageText && (
            <span className="mon-usage__age" data-testid="mon-usage-age">
              {" "}
              ({ageText})
            </span>
          )}{" "}
          · {timeLabel} {timeText}
          {overheated && (
            <span className="mon-usage__hot"> · {overheatedLabel}</span>
          )}
        </span>
      </div>
      <div className="mon-usage__track">
        <div
          className={`mon-usage__fill${overheated ? " mon-usage__fill--hot" : ""}`}
          style={{ width: `${fillW}%` }}
        />
        {markerL != null && (
          <div className="mon-usage__marker" style={{ left: `${markerL}%` }} />
        )}
      </div>
    </div>
  );
}
