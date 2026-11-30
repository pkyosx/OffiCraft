// CT story for the nav tab strip at PHONE widths (T-68f1 · RC3-3).
//
// It mounts the REAL `App` behind the same two providers production wires
// above it (main.tsx's I18nProvider, AuthGate's ReplyCardsProvider) against the
// REAL mock adapter, because the thing under test is the strip's own
// horizontal overflow: how many of the five tabs the sheet's paddings leave
// room for at 320–430. A hand-built strip of five <button>s would measure a
// layout that never ships — the widths come from the real labels, the real
// icons, the real `.nav-tabs`/`.nav-tab` paddings, and the real @media block.
import { useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { ReplyCardsProvider } from "../../src/hooks/useReplyCards";
import App from "../../src/App";
import { api } from "../../src/api";

/** `due` replaces the mock's task count, so the 任務 tab's dot state is fixed;
 * `window.__taskCountServed` turns true once App has read it. */
export function NavTabsNarrowStory({ due }: { due?: "none" | "soon" | "overdue" }) {
  useState(() => {
    if (!due) return;
    api.getTaskCount = async () => {
      (window as unknown as { __taskCountServed: boolean }).__taskCountServed = true;
      return {
        open: 5,
        total: 5,
        overdue: due === "overdue" ? 2 : 0,
        dueSoon: due === "none" ? 0 : 1,
        dueNextChangeTs: null,
      };
    };
  });
  return (
    <I18nProvider>
      <ReplyCardsProvider>
        <App onLogout={() => {}} />
      </ReplyCardsProvider>
    </I18nProvider>
  );
}
