import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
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

export function versionPublicLinks(): Plugin {
  let publicDir = "";
  const read: ReadPublic = (url) => {
    if (!publicDir) return undefined;
    const path = join(publicDir, url);
    try {
      return statSync(path).isFile() ? readFileSync(path) : undefined;
    } catch {
      return undefined;
    }
  };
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
