import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { AlertCircleIcon } from "./icons";
import "./console-shell.css";

/** An error on the shell's sign-in pages. `causes` stay folded until asked for. */
export function ConsoleShellNotice({ title, text, causes }: { title?: string; text: ReactNode; causes?: string[] }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return (
    <div className="console-shell-notice" role="alert">
      <AlertCircleIcon size={16} className="console-shell-notice__icon" />
      <div className="console-shell-notice__body">
        {title && <div className="console-shell-notice__title">{title}</div>}
        <div>{text}</div>
        {causes && !open && (
          <button type="button" className="login__link" onClick={() => setOpen(true)}>
            {t.consoleShell.possibleCauses}
          </button>
        )}
        {causes && open && (
          <ul className="console-shell-notice__causes">
            {causes.map((cause) => (
              <li key={cause}>{cause}</li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

export function StationUnreachableNotice() {
  const { t } = useI18n();
  const c = t.consoleShell;
  return (
    <ConsoleShellNotice
      title={c.errorUnreachableTitle}
      text={c.errorUnreachable}
      causes={[c.causeAddress, c.causeNetwork, c.causeNotAllowed]}
    />
  );
}

/** An error of the sign-in form, in the look of the console showing it. */
export function SignInError({ children }: { children: ReactNode }) {
  return CONSOLE_SHELL ? <ConsoleShellNotice text={children} /> : <div className="login__error">{children}</div>;
}
