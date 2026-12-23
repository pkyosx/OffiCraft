import { useState } from "react";
import { useI18n } from "../i18n";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { currentStation, leaveStation } from "../consoleShell/station";
import { ConfirmModal } from "./ConfirmModal";
import { GlobeIcon } from "./icons";
import "./console-shell.css";

/** The host of the station this console is connected to. Null on a console the
 * station serves itself: the address bar says it. */
export function shellStationHost(): string | null {
  const station = CONSOLE_SHELL ? currentStation() : null;
  return station === null ? null : new URL(station).host;
}

/** On the sign-in pages: the station, with the way to another one. */
export function ConsoleShellStation(): JSX.Element | null {
  const { t } = useI18n();
  const c = t.consoleShell;
  const [asking, setAsking] = useState(false);
  const host = shellStationHost();
  if (host === null) return null;
  return (
    <>
      <div className="console-shell-station" data-testid="console-shell-connected">
        <GlobeIcon size={16} className="console-shell-station__icon" />
        <span className="console-shell-station__host">{host}</span>
        {/* type=button: this also stands inside the sign-in form. */}
        <button type="button" className="login__link" aria-label={c.changeStation} onClick={() => setAsking(true)}>
          {c.changeStationShort}
        </button>
      </div>
      {asking && <ConsoleShellChangeStation onClose={() => setAsking(false)} />}
    </>
  );
}

export function ConsoleShellChangeStation({ onClose }: { onClose: () => void }): JSX.Element {
  const { t } = useI18n();
  const c = t.consoleShell;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function leave() {
    setBusy(true);
    setError(null);
    try {
      await leaveStation();
      window.location.reload();
    } catch (err) {
      setError(`${c.errorNotKept}${t.channel.requestTechnicalDetail}${String(err)}`);
      setBusy(false);
    }
  }

  return (
    <ConfirmModal
      testId="console-shell-change-confirm"
      danger
      busy={busy}
      error={error}
      cancelLabel={t.channel.cancel}
      confirmLabel={c.changeStation}
      body={<div>{c.changeStationConfirm}</div>}
      onCancel={onClose}
      onConfirm={() => void leave()}
    />
  );
}
