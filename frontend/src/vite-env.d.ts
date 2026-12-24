/// <reference types="vite/client" />

// Raw-text imports of the repo-root seed files — the single source of truth for
// the mock adapter (see api/seeds.ts). vite/client also declares `*?raw`; this
// narrower declaration makes the seed wiring self-documenting and independent
// of that.
declare module "*.md?raw" {
  const src: string;
  export default src;
}

interface ImportMetaEnv {
  /** "false" swaps the api client to the real backend (httpApi); anything else
   * (unset / "true") keeps the mock adapter. See api/index.ts. */
  readonly VITE_USE_MOCK?: string;
  /** Build-time owner-JWT injection fallback for gated routes (localStorage
   * `oc_token` takes precedence). See api/http.ts. */
  readonly VITE_OC_TOKEN?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** The service worker's revision, a hash of the files it runs; defined at build
 * by serviceWorkerRevisionDefine (public-asset-version.ts). Read it as SW_URL. */
declare const __OC_SW_REV__: string;

/** Defined by vite.config.ts for `vite` and `vite build` only. Read it as
 * CONSOLE_SHELL (consoleShell/mode.ts). */
declare const __OC_CONSOLE_SHELL__: boolean;
