import { useState } from "react";
import { useI18n } from "../i18n";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { currentStation, leaveStation } from "../consoleShell/station";
import { ConfirmModal } from "./ConfirmModal";
import "./console-shell.css";

/** Which station this console is connected to, with the way to another one.
 * Nothing on a console the station serves itself: the address bar says it. */
export function ConsoleShellStation(): JSX.Element | null {
  const { t } = useI18n();
  const c = t.consoleShell;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const station = CONSOLE_SHELL ? currentStation() : null;
  if (station === null) return null;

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
    <div className="console-shell-station" data-testid="console-shell-connected">
      <span className="console-shell-station__address">{`${c.connectedTo}${station}`}</span>
      {/* type=button: this also stands inside the sign-in form. */}
      <button type="button" className="login__link" onClick={() => setAsking(true)}>
        {c.changeStation}
      </button>
      {asking && (
        <ConfirmModal
          testId="console-shell-change-confirm"
          danger
          busy={busy}
          error={error}
          cancelLabel={t.channel.cancel}
          confirmLabel={c.changeStation}
          body={<div>{c.changeStationConfirm}</div>}
          onCancel={() => setAsking(false)}
          onConfirm={() => void leave()}
        />
      )}
    </div>
  );
}
