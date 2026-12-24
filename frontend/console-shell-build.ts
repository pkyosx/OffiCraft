// The build published on a static host (GitHub Pages): the first page, where a
// browser joins a station, and the worker that then opens the station's own
// console through the encrypted channel: `npm run build:console-shell`. See
// src/consoleShell/.

import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import type { Plugin } from "vite";
import type { ReadPublic } from "./public-asset-version";

const DEFAULT_BASE = "/OffiCraft/";
/** The root of the published branch: `.nojekyll`, and the page under the part
 * of the base path below the repository's own name. */
const OUT_ROOT = "dist-console-shell";
const CONSOLE_ENTRY = "/src/main.tsx";
const SHELL_ENTRY = "/src/consoleShell/shellMain.tsx";
/** Modules the page never uses, by how their importers name them. */
const LEFT_OUT = /^\.\/(mock|themeFileUrls)$/;
const WORKER_FLAG = "self.OC_CONSOLE_SHELL = true;\n";

export interface ConsoleShellBuild {
  base: string;
  outDir: string;
  /** From outDir to the root of the published branch. */
  rootFromOutDir: string;
}

/** Undefined for the console a station serves. */
export function consoleShellBuild(env: Record<string, string | undefined>): ConsoleShellBuild | undefined {
  if (env.OC_CONSOLE_SHELL !== "true") return undefined;
  const base = env.OC_CONSOLE_SHELL_BASE || DEFAULT_BASE;
  if (!/^\/([A-Za-z0-9._-]+\/)+$/.test(base) || /\/\.{1,2}\//.test(base)) {
    throw new Error(`OC_CONSOLE_SHELL_BASE must look like ${DEFAULT_BASE}, got ${base}`);
  }
  if (env.VITE_OC_TOKEN) throw new Error("VITE_OC_TOKEN is set: a published build would carry an owner token");
  if (env.VITE_USE_MOCK !== "false") throw new Error("the console shell needs VITE_USE_MOCK=false");
  // Vite takes a NODE_ENV it finds instead of its own: React's development copy,
  // with this computer's folder names in it, would be published.
  if (env.NODE_ENV && env.NODE_ENV !== "production") throw new Error(`the console shell needs NODE_ENV=production or none, got ${env.NODE_ENV}`);
  const belowRepository = base.split("/").filter(Boolean).slice(1).join("/");
  return { base, outDir: join(OUT_ROOT, belowRepository), rootFromOutDir: belowRepository.replace(/[^/]+/g, "..") };
}

/** sw.js as the shell ships it, for whoever hashes or writes that file. */
export function readForShell(read: ReadPublic): ReadPublic {
  return (url) => {
    const bytes = read(url);
    return url === "/sw.js" && bytes !== undefined ? WORKER_FLAG + Buffer.from(bytes).toString("utf8") : bytes;
  };
}

/** The manifest's own absolute addresses, moved under `base`. */
export function manifestUnderBase(manifest: string, base: string): string {
  const parsed = JSON.parse(manifest) as { start_url: string; icons: { src: string }[] };
  const under = (url: string) => base + url.replace(/^\//, "");
  parsed.start_url = under(parsed.start_url);
  for (const icon of parsed.icons) icon.src = under(icon.src);
  return JSON.stringify(parsed, null, 2) + "\n";
}

/** 🔴 The host sends no policy of its own. This one keeps the browser from
 * running a script or framing a page that came from anywhere but this build,
 * whatever a later change of the console puts in the document. */
export function withContentPolicy(html: string): string {
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
    ([, code]) => `'sha256-${createHash("sha256").update(code).digest("base64")}'`,
  );
  const policy = [
    `script-src 'self' ${inline.join(" ")}`,
    "worker-src 'self'",
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return html.replace("<head>", () => `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
}

function withShellEntry(html: string): string {
  if (!html.includes(CONSOLE_ENTRY)) throw new Error(`index.html does not load ${CONSOLE_ENTRY}`);
  return html.replace(CONSOLE_ENTRY, SHELL_ENTRY);
}

export function consoleShellPlugin(shell: ConsoleShellBuild): Plugin[] {
  let out = "";
  const build: Plugin = {
    name: "oc-console-shell",
    apply: "build",
    config: () => ({
      // 🔴 Vite would otherwise put every VITE_ value of .env* files in the
      // build, *.local ones included, which git does not show. Set here, where
      // nothing given to Vite overrides it.
      envDir: false,
      resolve: {
        alias: [{ find: LEFT_OUT, replacement: fileURLToPath(new URL("./src/consoleShell/leftOut.ts", import.meta.url)) }],
      },
    }),
    configResolved(config) {
      out = resolve(config.root, config.build.outDir);
      if (!existsSync(join(config.publicDir, "channel/occhannel.wasm.gz"))) {
        throw new Error("the console shell cannot work without the channel client; run npm run build:channel first");
      }
    },
    transformIndexHtml: { order: "post", handler: withContentPolicy },
    closeBundle() {
      const worker = join(out, "sw.js");
      writeFileSync(worker, readForShell(() => readFileSync(worker))("/sw.js")!);
      const manifest = join(out, "manifest.webmanifest");
      writeFileSync(manifest, manifestUnderBase(readFileSync(manifest, "utf8"), shell.base));
      // A station answers /channel/occhannel.wasm from the .gz; a static host
      // serves only the files that are there.
      const wasm = join(out, "channel/occhannel.wasm");
      writeFileSync(wasm, gunzipSync(readFileSync(`${wasm}.gz`)));
      rmSync(`${wasm}.gz`);
      writeFileSync(resolve(out, shell.rootFromOutDir, ".nojekyll"), "");
    },
  };
  return [build, { name: "oc-console-shell-entry", apply: "build", transformIndexHtml: { order: "pre", handler: withShellEntry } }];
}
