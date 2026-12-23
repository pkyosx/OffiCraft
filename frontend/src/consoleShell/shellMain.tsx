// The page a static host serves: which station, joining it, and why its console
// cannot be opened. The console itself is the station's, which the worker
// answers this same address with once the browser has joined (public/sw.js).

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { askWorker, startChannelGuard, type ChannelGuardResult } from "../channel/browserChannel";
import { ChannelBlockedPage } from "../components/ChannelBlockedPage";
import { I18nProvider } from "../i18n";
import { installRequestGuard } from "./requestGuard";
import "../styles/theme.css";
import "../styles/global.css";

type Blocked = Extract<ChannelGuardResult, { kind: "blocked" }>;

const ENTERED_KEY = "officraft-console-shell.enteredAt";
const ENTER_AGAIN_MS = 5000;

/** The browser has joined and its channel works, yet this page was loaded: just
 * joined, or loaded past the worker (Shift+reload), where a reload opens the
 * console; or the worker could not use the station's page and says why. Null
 * when it reloads. */
async function enterConsole(): Promise<Blocked | null> {
  const status = await askWorker<{ station_page_error?: string | null }>({ type: "status" }).catch(() => null);
  const refused: Blocked = { kind: "blocked", reason: "layer-failed", detail: status?.station_page_error ?? "" };
  if (refused.detail) return refused;
  try {
    if (Date.now() - Number(sessionStorage.getItem(ENTERED_KEY)) < ENTER_AGAIN_MS) return refused;
    sessionStorage.setItem(ENTERED_KEY, String(Date.now()));
  } catch {
    // Without the time, a reload that keeps ending here would repeat for ever.
    return refused;
  }
  window.location.reload();
  return null;
}

installRequestGuard();

void startChannelGuard()
  .catch((err): ChannelGuardResult => ({ kind: "blocked", reason: "no-control", detail: String(err) }))
  .then(async (guard) => {
    const blocked = guard.kind === "ok" ? await enterConsole() : guard;
    if (!blocked) return;
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <I18nProvider>
          <ChannelBlockedPage reason={blocked.reason} detail={blocked.detail} />
        </I18nProvider>
      </StrictMode>,
    );
  });
