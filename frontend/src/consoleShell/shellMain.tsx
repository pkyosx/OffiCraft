// The page a static host serves: which station, joining it, and why its console
// cannot be opened. The console itself is the station's, which the worker
// answers this same address with once the browser has joined (public/sw.js).

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { startChannelGuard, type ChannelGuardResult } from "../channel/browserChannel";
import { ChannelBlockedPage } from "../components/ChannelBlockedPage";
import { ConsoleShellLinkedStation } from "../components/ConsoleShellStation";
import { I18nProvider } from "../i18n";
import { enterConsole } from "./enterConsole";
import { installRequestGuard } from "./requestGuard";
import { watchStationLinks } from "./stationLink";
import "../styles/theme.css";
import "../styles/global.css";

installRequestGuard();

void startChannelGuard()
  .catch((err): ChannelGuardResult => ({ kind: "blocked", reason: "no-control", detail: String(err) }))
  .then(async (guard) => {
    const blocked = guard.kind === "ok" ? await enterConsole() : guard;
    if (!blocked) return;
    watchStationLinks();
    createRoot(document.getElementById("root")!).render(
      <StrictMode>
        <I18nProvider>
          <ChannelBlockedPage reason={blocked.reason} detail={blocked.detail} />
          <ConsoleShellLinkedStation />
        </I18nProvider>
      </StrictMode>,
    );
  });
