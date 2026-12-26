import { useI18n } from "../i18n";
import "./login.css";

// Inlined from docs/brand/logo-officraft.svg with its letters in currentColor,
// so one drawing serves every theme; the octopus and headphones keep their own
// colours. It is the same drawing as that file and logo-officraft-dark.svg:
// change one, change all three, and the copy in frontend/frame/index.html.
const LETTERS =
  "M7.00 53.00L7.00 49.75L7.00 46.50L7.00 43.25L7.00 40.00L7.00 36.75L7.00 33.50L7.00 30.25L7.00 27.00L7.00 23.75L7.00 20.50L7.09 18.72L7.36 17.18L7.81 15.88L8.44 14.82L9.25 14.00L10.24 13.42L11.41 13.08L12.76 12.98L14.29 13.12L16.00 13.50M2.00 30.00L3.30 30.00L4.60 30.00L5.90 30.00L7.20 30.00L8.50 30.00L9.80 30.00L11.10 30.00L12.40 30.00L13.70 30.00L15.00 30.00M29.50 53.00L29.50 49.75L29.50 46.50L29.50 43.25L29.50 40.00L29.50 36.75L29.50 33.50L29.50 30.25L29.50 27.00L29.50 23.75L29.50 20.50L29.59 18.72L29.86 17.18L30.31 15.88L30.94 14.82L31.75 14.00L32.74 13.42L33.91 13.08L35.26 12.98L36.79 13.12L38.50 13.50M24.50 30.00L25.80 30.00L27.10 30.00L28.40 30.00L29.70 30.00L31.00 30.00L32.30 30.00L33.60 30.00L34.90 30.00L36.20 30.00L37.50 30.00M50.00 53.00L50.00 50.70L50.00 48.40L50.00 46.10L50.00 43.80L50.00 41.50L50.00 39.20L50.00 36.90L50.00 34.60L50.00 32.30L50.00 30.00M107.00 53.00L107.00 50.70L107.00 48.40L107.00 46.10L107.00 43.80L107.00 41.50L107.00 39.20L107.00 36.90L107.00 34.60L107.00 32.30L107.00 30.00M107.00 38.50L107.37 36.81L107.88 35.32L108.53 34.04L109.32 32.98L110.25 32.12L111.32 31.48L112.53 31.04L113.88 30.82L115.37 30.80L117.00 31.00M145.10 41.50L144.95 43.17L144.52 44.78L143.81 46.30L142.85 47.67L141.67 48.85L140.30 49.81L138.78 50.52L137.17 50.95L135.50 51.10L133.83 50.95L132.22 50.52L130.70 49.81L129.33 48.85L128.15 47.67L127.19 46.30L126.48 44.78L126.05 43.17L125.90 41.50L126.05 39.83L126.48 38.22L127.19 36.70L128.15 35.33L129.33 34.15L130.70 33.19L132.22 32.48L133.83 32.05L135.50 31.90L137.17 32.05L138.78 32.48L140.30 33.19L141.67 34.15L142.85 35.33L143.81 36.70L144.52 38.22L144.95 39.83L145.10 41.50M145.10 30.00L145.10 32.30L145.10 34.60L145.10 36.90L145.10 39.20L145.10 41.50L145.10 43.80L145.10 46.10L145.10 48.40L145.10 50.70L145.10 53.00M160.00 53.00L160.00 49.75L160.00 46.50L160.00 43.25L160.00 40.00L160.00 36.75L160.00 33.50L160.00 30.25L160.00 27.00L160.00 23.75L160.00 20.50L160.09 18.72L160.36 17.18L160.81 15.88L161.44 14.82L162.25 14.00L163.24 13.42L164.41 13.08L165.76 12.98L167.29 13.12L169.00 13.50M155.00 30.00L156.30 30.00L157.60 30.00L158.90 30.00L160.20 30.00L161.50 30.00L162.80 30.00L164.10 30.00L165.40 30.00L166.70 30.00L168.00 30.00M182.50 17.00L182.50 19.90L182.50 22.80L182.50 25.70L182.50 28.60L182.50 31.50L182.50 34.40L182.50 37.30L182.50 40.20L182.50 43.10L182.50 46.00L182.58 47.41L182.82 48.64L183.22 49.69L183.78 50.56L184.50 51.25L185.38 51.76L186.42 52.09L187.62 52.24L188.98 52.21L190.50 52.00M177.50 30.00L178.70 30.00L179.90 30.00L181.10 30.00L182.30 30.00L183.50 30.00L184.70 30.00L185.90 30.00L187.10 30.00L188.30 30.00L189.50 30.00";
const HEADPHONES =
  "M92.21 46.12L89.73 48.01L86.97 49.47L84.00 50.46L80.92 50.95L77.80 50.92L74.72 50.39L71.77 49.36L69.03 47.86L66.58 45.93L64.47 43.62L62.77 41.00L61.52 38.14L60.76 35.11L60.50 32.00L60.76 28.89L61.52 25.86L62.77 23.00L64.47 20.38L66.58 18.07L69.03 16.14L71.77 14.64L74.72 13.61L77.80 13.08L80.92 13.05L84.00 13.54L86.97 14.53L89.73 15.99L92.21 17.88";

export function BrandLogo({ className, label }: { className: string; label?: string }) {
  return (
    <svg
      className={className}
      viewBox="2 9 242 52"
      width="93"
      height="20"
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
      focusable="false"
    >
      <g transform="translate(-9 0)" fill="#f4b4bb">
        <rect x="19" y="43" width="26" height="12" />
        <circle cx="19.3" cy="51" r="4.9" />
        <circle cx="27.8" cy="54.6" r="4.9" />
        <circle cx="36.2" cy="54.6" r="4.9" />
        <circle cx="44.7" cy="51" r="4.9" />
        <path d="M12 30a20 20 0 1 0 40 0a20 20 0 1 0 -40 0Z" />
        <path fill="#231b1e" d="M21.64 34.09a2.18 2.91 0 1 0 4.36 0a2.18 2.91 0 1 0 -4.36 0ZM38.00 34.09a2.18 2.91 0 1 0 4.36 0a2.18 2.91 0 1 0 -4.36 0Z" />
        <path
          fill="none"
          stroke="#d8667b"
          strokeWidth="1.18"
          strokeLinecap="round"
          d="M21.32 39.45L20.68 42.55M23.59 39.45L22.95 42.55M25.86 39.45L25.23 42.55M38.77 39.45L38.14 42.55M41.05 39.45L40.41 42.55M43.32 39.45L42.68 42.55"
        />
      </g>
      <g transform="translate(49 2)" strokeWidth="7" strokeLinecap="round" fill="none">
        <path data-part="letters" stroke="currentColor" strokeLinejoin="round" d={LETTERS} />
        <path stroke="#b9a7e8" d={HEADPHONES} />
        <g fill="#b9a7e8" stroke="none">
          <circle cx="50.00" cy="16.50" r="4.3" />
          <circle cx="92.21" cy="46.12" r="6.2" />
          <circle cx="92.21" cy="17.88" r="6.2" />
        </g>
      </g>
    </svg>
  );
}

export function TopbarBrand({ onHome }: { onHome: () => void }) {
  const { t } = useI18n();
  return (
    <div className="topbar__brand">
      <button
        type="button"
        className="topbar__logo"
        aria-label="OffiCraft"
        title={t.nav.home}
        onClick={onHome}
      >
        <BrandLogo className="brand-logo" />
      </button>
    </div>
  );
}

/** Above the login and first-run cards; its size is `.login__logo` in login.css. */
export function LoginBrand() {
  return <BrandLogo className="login__logo" label="OffiCraft" />;
}
