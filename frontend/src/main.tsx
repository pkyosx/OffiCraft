import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { I18nProvider } from "./i18n";
import { AuthGate } from "./AuthGate";
import { DiffPage } from "./components/DiffPage";
import { McpConsentPage } from "./components/McpConsentPage";
import { diffRouteFromLocation } from "./lib/diffLink";
import { mcpConsentFromLocation } from "./lib/mcpConsentLink";
import { httpsRedirectTarget } from "./lib/httpsRedirect";
import { ChannelBlockedPage } from "./components/ChannelBlockedPage";
import {
  installAutoJoin,
  resolveChannelRequired,
  startChannelGuard,
  subscribeChannelBroken,
  subscribeChannelRequired,
  type ChannelGuardResult,
} from "./channel/browserChannel";
import { setCredentialRoute } from "./channel/channelCredential";
import { ConsoleShellLinks } from "./components/ConsoleShellLinks";
import { ConsoleShellLinkedStation } from "./components/ConsoleShellStation";
import { CONSOLE_SHELL } from "./consoleShell/mode";
import { installRequestGuard } from "./consoleShell/requestGuard";
import { claimStationStorage } from "./consoleShell/station";
import { watchStationLinks } from "./consoleShell/stationLink";
import "./styles/theme.css";
import "./styles/global.css";

// PATH-LEVEL ROUTES. Everything else the cockpit navigates to
// lives in the URL HASH (lib/hashRoute.ts) — which is exactly why a comparison
// could not: a hash never reaches the server, so it can carry no signature and
// no unauthenticated page could be built on one. `/diff?before=…&after=…` is a
// real path (the SPA shell is already served for it — server/ocserverd/spa.go's
// catch-all takes any extension-free non-/api path), read ONCE here at boot.
// A refresh re-reads it and lands on the same comparison; Back leaves the page,
// as it does for any other address the reader typed or was sent.
//
// 🔴 THE SIGNED FLAVOUR MUST NOT MEET THE AUTH WALL. A ?sig= link is opened by
// someone with no session at all — that is its whole purpose — so it is mounted
// AHEAD of AuthGate, not inside it: the wall would probe /api/auth/status and
// put a login form in front of a page whose credential is in its own url.
// Without a signature the url is the internal flavour and does need a session,
// so it goes through the wall like everything else and the comparison becomes
// the authenticated view instead of the studio.
const diffRoute = diffRouteFromLocation();

// An AI tool opens this path to ask for access (server/ocserverd/api_mcp_oauth.go
// names it), so it is a real path too. Only the owner may answer: inside the wall.
const mcpConsent = mcpConsentFromLocation();

if (CONSOLE_SHELL) {
  installRequestGuard();
  claimStationStorage();
}

// Rendering on a remote http page would put the login wall on screen and could
// redeem a one-time ?login= code over plain http. prePaint has normally already
// started this replace; repeating it keeps a failed pre-paint from leaving a
// blank page.
const httpsTarget = httpsRedirectTarget(window.location);
if (httpsTarget !== null) {
  window.location.replace(httpsTarget);
} else {
  const root = createRoot(document.getElementById("root")!);
  const render = (guard: ChannelGuardResult) => {
    // The page that replaces the console mounts the same providers, which would
    // otherwise read the station with the credential this browser still holds.
    if (guard.kind === "blocked") setCredentialRoute("none");
    // A signed comparison needs no sign-in, and the station answers its read on
    // a direct connection in enforce mode, so a browser that has not joined
    // still sees it. The route above stays "none": a credential this browser
    // still holds must not leave beside it.
    const signedDiffWithoutJoin =
      guard.kind === "blocked" && guard.reason === "enforce-not-joined" && diffRoute?.sig !== undefined;
    root.render(
      <StrictMode>
        <I18nProvider>
          {signedDiffWithoutJoin ? (
            <DiffPage params={diffRoute} />
          ) : guard.kind === "blocked" ? (
            <ChannelBlockedPage reason={guard.reason} detail={guard.detail} />
          ) : mcpConsent !== null ? (
            <AuthGate authed={<McpConsentPage request={mcpConsent} />} />
          ) : diffRoute === null ? (
            <AuthGate />
          ) : diffRoute.sig !== undefined ? (
            <DiffPage params={diffRoute} />
          ) : (
            <AuthGate authed={<DiffPage params={diffRoute} />} />
          )}
          <ConsoleShellLinks />
          <ConsoleShellLinkedStation />
        </I18nProvider>
      </StrictMode>
    );
  };
  // The console must not send anything before a joined browser is confirmed to
  // be under its encrypting service worker.
  void startChannelGuard()
    .catch((err): ChannelGuardResult => ({ kind: "blocked", reason: "no-control", detail: String(err) }))
    .then((guard) => {
      if (CONSOLE_SHELL) watchStationLinks();
      render(guard);
      if (guard.kind === "ok") {
        installAutoJoin();
        subscribeChannelRequired((joinedKnown) => {
          void resolveChannelRequired(joinedKnown).then((next) => {
            if (next) render(next);
          });
        });
        subscribeChannelBroken((reason, detail) => render({ kind: "blocked", reason, detail }));
      }
    });
}
