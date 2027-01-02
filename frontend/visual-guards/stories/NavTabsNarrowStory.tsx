// CT story for the nav tab strip at PHONE widths (T-68f1 · RC3-3).
//
// It mounts the REAL `App` behind the same two providers production wires
// above it (main.tsx's I18nProvider, AuthGate's ReplyCardsProvider) against the
// REAL mock adapter, because the thing under test is the strip's own
// horizontal overflow: how many of the five tabs the sheet's paddings leave
// room for at 320–430. A hand-built strip of five <button>s would measure a
// layout that never ships — the widths come from the real labels, the real
// icons, the real `.nav-tabs`/`.nav-tab` paddings, and the real @media block.
import { useEffect, useState, type ReactNode } from "react";
import { I18nProvider, useI18n } from "../../src/i18n";
import { ReplyCardsProvider } from "../../src/hooks/useReplyCards";
import App from "../../src/App";
import { api } from "../../src/api";
import { OWNER_IMG } from "./avatarKindImages";

// Select first, save once that id is the active one: saveTheme repaints only
// the theme on screen (see ThemeSeeder in AvatarKindStory.tsx).
function OwnerThemeSeeder({ children }: { children: ReactNode }) {
  const { theme, setTheme, saveTheme } = useI18n();
  useEffect(() => {
    setTheme("owner-pic");
  }, [setTheme]);
  useEffect(() => {
    if (theme !== "owner-pic") return;
    void saveTheme({
      id: "owner-pic",
      name: "Owner",
      colors: { "--color-accent": "#7a5cff" },
      avatars: { owner: OWNER_IMG },
    });
  }, [theme, saveTheme]);
  return <>{children}</>;
}

/** `due` replaces the mock's task count, so the 任務 tab's dot state is fixed;
 * `window.__taskCountServed` turns true once App has read it. `ownerAvatar`
 * wears a theme that carries an Owner image; `personalAvatar` uploads that
 * image as the owner's own avatar instead. `pushContactEmail` is the address
 * the bell needs before it subscribes. */
export function NavTabsNarrowStory({
  due,
  ownerAvatar,
  personalAvatar,
  pushContactEmail,
}: {
  due?: "none" | "soon" | "overdue";
  ownerAvatar?: boolean;
  personalAvatar?: boolean;
  pushContactEmail?: string;
}) {
  useState(() => {
    if (pushContactEmail) void api.patchServerSettings({ pushContactEmail });
  });
  useState(() => {
    if (!personalAvatar) return;
    void fetch(OWNER_IMG)
      .then((r) => r.blob())
      .then((blob) => api.updateOwnerAvatar(new File([blob], "me.png", { type: "image/png" })));
  });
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
        {ownerAvatar ? (
          <OwnerThemeSeeder>
            <App onLogout={() => {}} />
          </OwnerThemeSeeder>
        ) : (
          <App onLogout={() => {}} />
        )}
      </ReplyCardsProvider>
    </I18nProvider>
  );
}
