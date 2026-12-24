import { useEffect, useState } from "react";
import { useI18n } from "../i18n";
import { CONSOLE_SHELL } from "../consoleShell/mode";
import { shellLinkAction } from "../consoleShell/links";
import "./console-shell.css";

/** Keeps a click on any link in the shell from taking the browser to the station
 * or to a path the static host does not have; says so when it stops one. */
export function ConsoleShellLinks(): JSX.Element | null {
  const { t } = useI18n();
  const [stopped, setStopped] = useState(false);

  useEffect(() => {
    if (!CONSOLE_SHELL) return;
    function onClick(e: MouseEvent) {
      if (e.button === 2) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a) return;
      const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
      switch (shellLinkAction(a, plain)) {
        case "follow":
          return;
        case "download":
          // The plain click is what browserChannel.ts turns into a fetch.
          if (plain) return;
          e.preventDefault();
          a.click();
          return;
        case "handled":
          e.preventDefault();
          return;
        case "hash":
          e.preventDefault();
          window.location.hash = new URL(a.href).hash;
          return;
        case "blocked":
          e.preventDefault();
          setStopped(true);
      }
    }
    // Capture, on the window: a component that stops the event would otherwise
    // let the browser follow the link.
    window.addEventListener("click", onClick, true);
    window.addEventListener("auxclick", onClick, true);
    return () => {
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("auxclick", onClick, true);
    };
  }, []);

  if (!stopped) return null;
  return (
    <div className="console-shell-blocked-link" role="alert">
      <span>{t.consoleShell.linkBlocked}</span>
      <button type="button" className="login__link" onClick={() => setStopped(false)}>
        {t.consoleShell.dismiss}
      </button>
    </div>
  );
}
