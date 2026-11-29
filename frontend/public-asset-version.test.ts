import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  versionHtmlLinks,
  versionManifest,
  versionPublicLinks,
  type ReadPublic,
} from "./public-asset-version";

const MANIFEST = '{"icons":[{"src":"/icon-192.png"}]}';

const HEAD = [
  '<link rel="icon" type="image/svg+xml" href="/logo.svg" />',
  '<link rel="manifest" href="/manifest.webmanifest" />',
  '<link rel="apple-touch-icon" href="/apple-touch-icon.png" />',
  '<link href="https://fonts.googleapis.com/css2?family=X" rel="stylesheet" />',
  '<link rel="preconnect" href="//fonts.gstatic.com" />',
  '<link rel="icon" href="/logo.svg?v=aaaa1111" />',
  '<script type="module" crossorigin src="/assets/index-abc.js"></script>',
].join("\n");

function publicDir(files: Record<string, string>): ReadPublic {
  return (url) => files[url];
}

const ORIGINAL = {
  "/logo.svg": "A",
  "/apple-touch-icon.png": "B",
  "/icon-192.png": "C",
  "/manifest.webmanifest": MANIFEST,
};

describe("versionHtmlLinks", () => {
  it("tags each public link with its content hash and leaves other URLs alone", () => {
    expect(versionHtmlLinks(HEAD, publicDir(ORIGINAL))).toBe(
      [
        '<link rel="icon" type="image/svg+xml" href="/logo.svg?v=559aead0" />',
        '<link rel="manifest" href="/manifest.webmanifest?v=4d1f6aca" />',
        '<link rel="apple-touch-icon" href="/apple-touch-icon.png?v=df7e70e5" />',
        '<link href="https://fonts.googleapis.com/css2?family=X" rel="stylesheet" />',
        '<link rel="preconnect" href="//fonts.gstatic.com" />',
        '<link rel="icon" href="/logo.svg?v=aaaa1111" />',
        '<script type="module" crossorigin src="/assets/index-abc.js"></script>',
      ].join("\n"),
    );
  });

  it("gives a new URL only to the file that changed", () => {
    const changed = versionHtmlLinks(HEAD, publicDir({ ...ORIGINAL, "/logo.svg": "Z" }));
    expect(changed).toContain('href="/logo.svg?v=bbeebd87"');
    expect(changed).toContain("/apple-touch-icon.png?v=df7e70e5");
    expect(changed).toContain("/manifest.webmanifest?v=4d1f6aca");
  });

  it("moves the manifest's URL when only an icon it lists changes", () => {
    const html = versionHtmlLinks(HEAD, publicDir({ ...ORIGINAL, "/icon-192.png": "D" }));
    expect(html).toContain('href="/manifest.webmanifest?v=10307110"');
  });
});

describe("versionManifest", () => {
  it("tags each icon with its content hash", () => {
    expect(JSON.parse(versionManifest(MANIFEST, publicDir(ORIGINAL)))).toEqual({
      icons: [{ src: "/icon-192.png?v=6b23c0d5" }],
    });
  });

  it("refuses an icon that is not in public/", () => {
    expect(() => versionManifest(MANIFEST, publicDir({}))).toThrow(
      "manifest icon /icon-192.png is not in public/",
    );
  });
});

describe("versionPublicLinks", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "oc-public-"));
    writeFileSync(join(dir, "manifest.webmanifest"), MANIFEST);
    writeFileSync(join(dir, "icon-192.png"), "C");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function build() {
    const plugin = versionPublicLinks();
    const hook = (h: unknown) => h as (this: unknown, ...args: unknown[]) => unknown;
    hook(plugin.configResolved).call({}, { publicDir: dir });
    const emitted: unknown[] = [];
    hook(plugin.generateBundle).call({ emitFile: (file: unknown) => emitted.push(file) });
    const html = hook(plugin.transformIndexHtml).call(
      {},
      '<link rel="manifest" href="/manifest.webmanifest" />',
    );
    return { emitted, html };
  }

  it("emits the rewritten manifest and links index.html to that same file", () => {
    const { emitted, html } = build();
    expect(emitted).toEqual([
      {
        type: "asset",
        fileName: "manifest.webmanifest",
        source: '{\n  "icons": [\n    {\n      "src": "/icon-192.png?v=6b23c0d5"\n    }\n  ]\n}\n',
      },
    ]);
    expect(html).toBe('<link rel="manifest" href="/manifest.webmanifest?v=4d1f6aca" />');
  });
});
