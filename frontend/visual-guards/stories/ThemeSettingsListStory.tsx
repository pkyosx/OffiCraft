// CT story: the 設定 › 主題管理 list view in its REAL layout + REAL app CSS,
// used by guards jsdom cannot reach:
//   * the GROUP HEADINGS (內建 / 自訂) must clear WCAG AA (≥4.5:1) — a
//     computed-colour fact (the colour resolves through color-mix()) invisible
//     to jsdom, and since the per-row chips were dropped the headings are the
//     only thing marking which kind a row is.
//   * the built-in rows and a custom row must line up their trailing
//     action column at every width (the built-in row's download is active while
//     its edit/delete icons are inert placeholders) — a layout fact jsdom's
//     zero-geometry engine cannot assert.
//
// The custom theme is seeded the SAME way production does it (T-83ef): write
// the theme through its own resource (PUT /api/themes/{id}), leave
// display_theme naming the built-in, then mint a token so I18nProvider's
// reconcile lists the themes and the 自訂 group appears (no test-only
// backdoor). The bundle carries a `wording` overlay ON PURPOSE — the wording
// MECHANISM stays, but the row must render no badge of any kind.
//
// ⚠️ What the LIST renders is one line per theme — id and name — and that is
// all this guard needs; the colours below never reach the screen here (the row
// would have to be exported or edited to fetch them). `displayTheme` names a
// built-in (`builtin`, office by default) so every --color-* token resolves to
// that built-in's shipped value — the contrast we ship.
//
// Wrapped in `.app__main` to reproduce the real ancestor chain (the 22px
// gutters that a bare mount would omit — see frontend/AGENTS.md).
import { I18nProvider } from "../../src/i18n";
import { mockApi } from "../../src/api/mock";
import { setToken } from "../../src/api/auth";
import { ThemeSettings } from "../../src/components/ThemeSettings";
import type { ThemeBundle } from "../../src/lib/themeBundle";

const AURORA: ThemeBundle = {
  id: "aurora",
  name: "Aurora",
  colors: { "--color-accent": "#123456" },
  wording: { zh: { "share.button": "分享出去" } },
};

export function ThemeSettingsListStory({ builtin = "office" }: { builtin?: string }) {
  const seed = async () => {
    await mockApi.putTheme(AURORA);
    await mockApi.putThemeSet({
      id: "evening",
      name: { zh: "傍晚到深夜的長名稱套組", en: "Evening into late night" },
      dayParts: [
        { start: "08:00", theme: "office-light" },
        { start: "21:00", theme: "aurora" },
      ],
    });
    await mockApi.patchServerSettings({ displayTheme: builtin, displayThemeSchedule: [] });
    setToken("ct-owner-token");
  };
  return (
    <div>
      <button data-testid="seed" onClick={seed}>
        seed
      </button>
      <I18nProvider>
        <div className="app__main">
          <ThemeSettings crumbs={[{ label: "設定" }]} />
        </div>
      </I18nProvider>
    </div>
  );
}
