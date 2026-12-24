import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Plugin } from "vite";

/** Bytes of the public/ file served at `urlPath`, or undefined when none is. */
export type ReadPublic = (urlPath: string) => Uint8Array | string | undefined;

const MANIFEST = "/manifest.webmanifest";

function versioned(url: string, bytes: Uint8Array | string): string {
  return `${url}?v=${createHash("sha256").update(bytes).digest("hex").slice(0, 8)}`;
}

export function versionManifest(manifest: string, read: ReadPublic): string {
  const parsed = JSON.parse(manifest) as { icons?: { src?: unknown }[] };
  for (const icon of parsed.icons ?? []) {
    if (typeof icon.src !== "string" || !icon.src.startsWith("/")) continue;
    const bytes = read(icon.src);
    if (bytes === undefined) throw new Error(`manifest icon ${icon.src} is not in public/`);
    icon.src = versioned(icon.src, bytes);
  }
  return JSON.stringify(parsed, null, 2) + "\n";
}

/** Appends `?v=<content hash>` to every `<link href>` that names a public/
 * file. The manifest is hashed as it is emitted, icon versions included, so a
 * changed icon also moves the manifest's URL. The bare URLs keep working: the
 * files stay where they were. */
export function versionHtmlLinks(html: string, read: ReadPublic): string {
  return html.replace(/<link\b[^>]*>/g, (tag) =>
    tag.replace(/\bhref="(\/[^"?#/][^"?#]*)"/, (attr, url: string) => {
      const bytes = read(url);
      if (bytes === undefined) return attr;
      const served = url === MANIFEST ? versionManifest(String(bytes), read) : bytes;
      return `href="${versioned(url, served)}"`;
    }),
  );
}

function publicReader(dir: () => string): ReadPublic {
  return (url) => {
    const publicDir = dir();
    if (!publicDir) return undefined;
    const path = join(publicDir, url);
    try {
      return statSync(path).isFile() ? readFileSync(path) : undefined;
    } catch {
      return undefined;
    }
  };
}

/** Every file whose bytes the service worker runs: sw.js and the two scripts it
 * imports. /channel/build.js carries the hash of the wasm and wasm_exec.js, so a
 * new channel client changes it too. */
export const SERVICE_WORKER_FILES = ["/sw.js", "/channel/build.js", "/channel/wasm_exec.js"] as const;

/** The worker's revision: a hash of SERVICE_WORKER_FILES as they ship. A file
 * that is not there (a build without the channel client) counts as absent. */
export function serviceWorkerRevision(read: ReadPublic): string {
  const hash = createHash("sha256");
  for (const url of SERVICE_WORKER_FILES) {
    const bytes = read(url);
    hash.update(`${url}\0${bytes === undefined ? "absent" : "present"}\0`);
    if (bytes !== undefined) hash.update(bytes);
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 16);
}

/** Defines `__OC_SW_REV__` (serviceWorkerRevision) for the page, which registers
 * the worker at `/sw.js?rev=<it>` (SW_URL in src/channel/browserChannel.ts).
 *
 * 🔴 Why the URL has to move: the CDN in front of a station rewrites the
 * server's `Cache-Control: no-cache` on /sw.js to a 4 h TTL and caches it, so
 * the browser's update check at a fixed URL keeps getting the previous
 * release's worker. A URL the CDN has never seen reaches the server, and
 * register() at a changed URL runs a real update. Hashing the files (not a git
 * sha) moves the URL exactly when the worker's bytes change; package.json runs
 * build:channel before vite, so public/channel/ is there by now. Every mode
 * (build, dev, vitest, the Playwright CT harness) needs it: the page reads it
 * unconditionally. A config whose root is not frontend/ passes the public dir;
 * a build that changes a worker file as it writes it passes that change. */
export function serviceWorkerRevisionDefine(
  publicDirOverride?: string,
  asShipped: (read: ReadPublic) => ReadPublic = (read) => read,
): Plugin {
  return {
    name: "oc-service-worker-revision",
    config(config) {
      const root = resolve(config.root ?? process.cwd());
      const publicDir =
        publicDirOverride ??
        (typeof config.publicDir === "string" ? resolve(root, config.publicDir) : resolve(root, "public"));
      return { define: { __OC_SW_REV__: JSON.stringify(serviceWorkerRevision(asShipped(publicReader(() => publicDir)))) } };
    },
  };
}

export function versionPublicLinks(): Plugin {
  let publicDir = "";
  const read = publicReader(() => publicDir);
  return {
    name: "oc-version-public-links",
    apply: "build",
    configResolved(config) {
      publicDir = config.publicDir;
    },
    transformIndexHtml: (html) => versionHtmlLinks(html, read),
    generateBundle() {
      const manifest = read(MANIFEST);
      if (manifest === undefined) return;
      this.emitFile({
        type: "asset",
        fileName: MANIFEST.slice(1),
        source: versionManifest(String(manifest), read),
      });
    },
  };
}
