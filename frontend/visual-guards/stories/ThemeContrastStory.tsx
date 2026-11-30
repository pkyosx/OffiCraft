// CT story for the two contrast facts a THEME PACK can break and jsdom cannot
// see, because both are computed colours (color-mix / alpha compositing) read
// off real app CSS (T-081b round 6):
//
//   ① the 頂列 (topbar) OffiCraft wordmark's letters, which take their colour
//      from the home button and sit on --color-topbar-bg.
//   ② the 登入 / 首啟 hint line (.login__hint) and the wordmark's letters on
//      the login card.
//   ③ the 任務 nav tab's due dot, red and amber, on an idle and an active tab,
//      over the built-in icon or a theme's icon image (`tasksIconSrc`).
//   ④ the line under the 狀態 filter's 未結案／已結案 group rows, on its dropdown.
//
// A theme is applied the way the product applies one: --color-* custom
// properties set on documentElement. `light` seeds LIGHT_PACK below, which is
// the palette of a REAL shipped theme pack — the one the T-081b round 6 audit
// measured — copied here verbatim, so the guard reports a shipped-theme fact,
// not a synthetic worst case. Do not "tidy" these values: the moment they are
// hand-tuned, the guard stops measuring anything a user can actually ship.
import { LoginBrand, TopbarBrand } from "../../src/components/BrandLogo";
import { I18nProvider } from "../../src/i18n";
import { TasksIcon } from "../../src/components/icons";
import "../../src/components/login.css";
import "../../src/components/tasks.css";

export const LIGHT_PACK: Record<string, string> = {
  "--color-bg": "#c2d492",
  "--color-card": "#fdfbf1",
  "--color-text": "#33301f",
  "--color-text-strong": "#1e1c10",
  "--color-text-muted": "#403d2c",
  "--color-topbar-bg": "rgba(179, 200, 134, 0.8)",
  "--color-nav-bg": "rgba(215, 207, 164, 0.8)",
  "--color-main-bg": "rgba(241, 234, 209, 0.8)",
  "--color-border": "#b0ae83",
  "--color-accent": "#2b450b",
  "--color-overlay": "#241f0d",
};

export function ThemeContrastStory({ tasksIconSrc }: { tasksIconSrc?: string }) {
  const applyLight = () => {
    for (const [k, v] of Object.entries(LIGHT_PACK))
      document.documentElement.style.setProperty(k, v);
  };
  return (
    <I18nProvider>
      <button data-testid="apply-light" onClick={applyLight}>
        light
      </button>
      <header className="topbar">
        <TopbarBrand onHome={() => {}} />
      </header>
      <nav className="nav-tabs">
        <div className="nav-tabs__seg">
          {(["idle", "active"] as const).flatMap((state) =>
            (["overdue", "soon"] as const).map((tone) => (
              <button
                key={`${state}-${tone}`}
                type="button"
                className={state === "active" ? "nav-tab nav-tab--active" : "nav-tab"}
              >
                <span className="nav-tab__icon-wrap" data-testid={`due-icon-${tone}-${state}`}>
                  {tasksIconSrc ? (
                    <img className="nav-tab__icon-img" src={tasksIconSrc} alt="" width={15} height={15} />
                  ) : (
                    <TasksIcon size={15} />
                  )}
                  <span
                    className={`nav-tab__due-dot nav-tab__due-dot--${tone}`}
                    data-testid={`due-dot-${tone}-${state}`}
                  />
                </span>
                <span>任務</span>
              </button>
            )),
          )}
        </div>
      </nav>
      <div style={{ position: "relative", height: 40 }}>
        <div className="tasks__ms-pop">
          <div className="tasks__ms-sep" data-testid="ms-group-sep" />
        </div>
      </div>
      <div className="login">
        <div className="login__card">
          <LoginBrand />
          <p className="login__hint">提示文字</p>
        </div>
      </div>
    </I18nProvider>
  );
}
