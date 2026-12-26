import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import { watchFailedReads } from "../lib/failedReads";
import { isHttpStatus, serverMessageOf } from "../api/errors";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import type { RuntimeUpgradeRuntime, RuntimeUpgradeView } from "../types";
import { AlertTriangleIcon, CheckIcon, CloseIcon, TerminalIcon } from "./icons";
import "./confirm-modal.css";
import "./runtime-login.css";

/** A warden that predates the upgrade verb never moves an upgrade past
 * `starting`; this is how long the dialog waits before saying so. */
const RUNTIME_UPGRADE_START_TIMEOUT_MS = 30_000;

// What a warden that can only upgrade claude reports for a codex upgrade.
const RUNTIME_UNSUPPORTED = /^this warden can upgrade only Claude Code, not "codex"/;

// What a warden that cannot install reports when the runtime is missing.
const INSTALL_UNSUPPORTED = /^(Claude Code|Codex) is not installed on this machine$/;

/** A warden installs when the runtime is missing and upgrades when it is not,
 * whatever the machine list showed. Once it has started, `fromVersion` says
 * which it is doing: an install has none. A failure without one tells neither,
 * so `ranInstall` carries what was seen running. */
function isInstall(asked: "install" | "upgrade", ranInstall: boolean, upgrade: RuntimeUpgradeView | null): boolean {
  if (upgrade?.fromVersion != null) return false;
  if (upgrade?.state === "running" || upgrade?.state === "succeeded") return true;
  return ranInstall || asked === "install";
}

type Failure = { kind: "offline" } | { kind: "noResponse" } | { kind: "error"; message: string };

/** Upgrades Claude Code or Codex on one machine through its warden, or runs the
 * official installer when the machine lacks the runtime, and shows the version
 * before and after, or that it was already the latest. There is no cancel: closing the dialog leaves the
 * upgrade running on the machine. */
export function RuntimeUpgradeDialog({
  machineId,
  machineName,
  runtime,
  asked,
  onSignIn,
  onClose,
}: {
  machineId: string;
  machineName: string;
  runtime: RuntimeUpgradeRuntime;
  /** What the machine list offered. */
  asked: "install" | "upgrade";
  onSignIn: () => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const codex = runtime === "codex";
  const [attempt, setAttempt] = useState(0);
  const [upgrade, setUpgrade] = useState<RuntimeUpgradeView | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const upgradeRef = useRef<RuntimeUpgradeView | null>(null);
  upgradeRef.current = upgrade;
  const ranInstallRef = useRef(false);
  const installing = isInstall(asked, ranInstallRef.current, upgrade);
  if (upgrade?.state === "running") ranInstallRef.current = installing;
  const m = t.monitor.runtimeUpgrade;
  const i = t.monitor.runtimeInstall;
  const w = installing ? i : m;
  const title = codex ? w.codexTitle : w.title;
  const startRefused = asked === "install" ? i.startRefused : m.startRefused;
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let alive = true;
    setUpgrade(null);
    setFailure(null);
    api
      .startRuntimeUpgrade(machineId, runtime)
      .then((next) => {
        if (alive) setUpgrade(next);
      })
      .catch((e) => {
        if (!alive) return;
        setFailure(
          isHttpStatus(e, 409)
            ? { kind: "offline" }
            : { kind: "error", message: isHttpStatus(e, 422) ? startRefused : serverMessageOf(e) || String(e) }
        );
      });
    return () => {
      alive = false;
    };
  }, [machineId, runtime, attempt]);

  useEffect(() => {
    const reads = watchFailedReads(() => refetch());
    const refetch = () => {
      const current = upgradeRef.current;
      if (!current) return;
      reads
        .land(api.getRuntimeUpgrade(machineId, current.upgradeId), (next) => {
          if (upgradeRef.current?.upgradeId === next.upgradeId) setUpgrade(next);
        })
        .catch((e) => console.warn("RuntimeUpgradeDialog: refetch failed", e));
    };
    const unsubscribe = api.subscribeEvents((topic) => {
      if (topic === "runtime_upgrade") refetch();
    });
    return () => {
      reads.stop();
      unsubscribe();
    };
  }, [machineId]);

  const stillStarting = failure === null && (upgrade === null || upgrade.state === "starting");
  useEffect(() => {
    if (!stillStarting) return;
    const timer = window.setTimeout(() => setFailure({ kind: "noResponse" }), RUNTIME_UPGRADE_START_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [stillStarting, machineId, runtime, attempt]);

  const close = useCallback(() => onClose(), [onClose]);
  useEscapeLayer(close, rootRef);

  let body: React.ReactNode;
  let ended = true;
  if (failure?.kind === "offline") {
    body = (
      <Status tone="bad">
        <p className="runtime-login__line runtime-login__line--bad" data-testid="runtime-upgrade-offline">
          {machineName}
          {w.offlineTail}
        </p>
      </Status>
    );
  } else if (failure?.kind === "noResponse") {
    body = (
      <Status tone="bad">
        <div data-testid="runtime-upgrade-no-response">
          <p className="runtime-login__line runtime-login__line--bad">
            {machineName}
            {w.noResponseTail}
          </p>
          <p className="runtime-login__hint">{codex ? w.codexNoResponseCauses : w.noResponseCauses}</p>
        </div>
      </Status>
    );
  } else if (failure?.kind === "error") {
    body = (
      <Status tone="bad">
        <p className="runtime-login__line runtime-login__line--bad" data-testid="runtime-upgrade-failed">
          {w.failedLead}
          {failure.message}
        </p>
      </Status>
    );
  } else if (upgrade === null || upgrade.state === "starting") {
    ended = false;
    body = (
      <Status tone="busy">
        <p className="runtime-login__line" data-testid="runtime-upgrade-preparing">
          {w.preparingLead}
          {machineName}
          {w.preparingTail}
        </p>
      </Status>
    );
  } else if (upgrade.state === "succeeded" && installing) {
    body = (
      <Status tone="good">
        <p className="runtime-login__line runtime-login__line--good" data-testid="runtime-upgrade-succeeded">
          {i.succeededLead}
          {upgrade.toVersion ?? t.monitor.dash}
        </p>
        <p className="runtime-login__hint">{codex ? i.codexSignInHint : i.signInHint}</p>
      </Status>
    );
  } else if (upgrade.state === "succeeded" && upgrade.toVersion === upgrade.fromVersion) {
    body = (
      <Status tone="good">
        <p className="runtime-login__line runtime-login__line--good" data-testid="runtime-upgrade-latest">
          {m.latestLead}
          {upgrade.toVersion}
          {m.latestTail}
        </p>
      </Status>
    );
  } else if (upgrade.state === "succeeded") {
    body = (
      <Status tone="good">
        <p className="runtime-login__line runtime-login__line--good" data-testid="runtime-upgrade-succeeded">
          {m.succeededLead}
          {upgrade.fromVersion ?? t.monitor.dash}
          {m.arrow}
          {upgrade.toVersion ?? t.monitor.dash}
        </p>
        <p className="runtime-login__hint">{m.runningMembersHint}</p>
      </Status>
    );
  } else if (
    upgrade.state === "failed" &&
    (RUNTIME_UNSUPPORTED.test(upgrade.reason ?? "") || (installing && INSTALL_UNSUPPORTED.test(upgrade.reason ?? "")))
  ) {
    body = (
      <Status tone="bad">
        <p className="runtime-login__line runtime-login__line--bad" data-testid="runtime-upgrade-unsupported">
          {codex ? w.codexNoResponseCauses : w.noResponseCauses}
        </p>
      </Status>
    );
  } else if (upgrade.state === "failed") {
    body = (
      <Status tone="bad">
        <div data-testid="runtime-upgrade-failed">
          <p className="runtime-login__line runtime-login__line--bad">{w.failedHeading}</p>
          {upgrade.reason && (
            <p className="runtime-login__cli" data-testid="runtime-upgrade-reason">
              {m.reasonLead}
              {upgrade.reason}
            </p>
          )}
        </div>
      </Status>
    );
  } else if (upgrade.state === "expired") {
    body = (
      <Status tone="bad">
        <p className="runtime-login__line runtime-login__line--bad" data-testid="runtime-upgrade-failed">
          {w.expired}
        </p>
      </Status>
    );
  } else {
    // `running`, and any state this build does not know: still in flight.
    ended = false;
    body = (
      <Status tone="busy">
        <p className="runtime-login__line" data-testid="runtime-upgrade-running">
          {w.running}
        </p>
        {installing && <p className="runtime-login__hint">{i.runningHint}</p>}
        {upgrade.fromVersion && (
          <p className="runtime-login__hint" data-testid="runtime-upgrade-from">
            {m.fromLead}
            {upgrade.fromVersion}
          </p>
        )}
      </Status>
    );
  }

  const succeeded = failure === null && upgrade?.state === "succeeded";
  return (
    <div
      ref={rootRef}
      className="confirm-modal"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      data-testid="runtime-upgrade-dialog"
    >
      <div className="confirm-modal__box runtime-login__box">
        <div className="runtime-login__head">
          <span className="runtime-login__mark" aria-hidden="true">
            <TerminalIcon size={17} />
          </span>
          <div className="runtime-login__head-text">
            <div className="runtime-login__title">{title}</div>
            <p className="runtime-login__subtitle" data-testid="runtime-upgrade-subtitle">
              {machineName}
            </p>
          </div>
          <button
            type="button"
            className="runtime-login__close"
            aria-label={m.close}
            data-testid="runtime-upgrade-close"
            onClick={close}
          >
            <CloseIcon size={16} />
          </button>
        </div>
        <div className="confirm-modal__body">{body}</div>
        {ended && !succeeded && (
          <div className="confirm-modal__actions">
            <button
              type="button"
              className="confirm-modal__btn confirm-modal__btn--accent"
              data-testid="runtime-upgrade-restart"
              onClick={() => setAttempt((a) => a + 1)}
            >
              {w.restart}
            </button>
          </div>
        )}
        {succeeded && installing && (
          <div className="confirm-modal__actions">
            <button
              type="button"
              className="confirm-modal__btn confirm-modal__btn--accent"
              data-testid="runtime-install-sign-in"
              onClick={onSignIn}
            >
              {codex ? i.codexSignIn : i.signIn}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

function Status({ tone, children }: { tone: "busy" | "good" | "bad"; children: React.ReactNode }) {
  return (
    <div className={`runtime-login__status runtime-login__status--${tone}`}>
      <span className="runtime-login__status-mark" aria-hidden="true">
        {tone === "busy" ? (
          <span className="runtime-login__spinner" />
        ) : tone === "good" ? (
          <CheckIcon size={15} />
        ) : (
          <AlertTriangleIcon size={15} />
        )}
      </span>
      <div className="runtime-login__status-text">{children}</div>
    </div>
  );
}
