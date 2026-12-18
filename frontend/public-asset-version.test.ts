import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  serviceWorkerRevision,
  serviceWorkerRevisionDefine,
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

describe("serviceWorkerRevision", () => {
  const files = { "/sw.js": "SW", "/channel/build.js": "BUILD", "/channel/wasm_exec.js": "EXEC" };
  const rev = (f: Record<string, string>) => serviceWorkerRevision(publicDir(f));

  it("moves when any file the worker runs changes, and only then", () => {
    const base = rev(files);
    expect(base).toMatch(/^[0-9a-f]{16}$/);
    expect(rev({ ...files })).toBe(base);
    expect(rev({ ...files, "/sw.js": "SW2" })).not.toBe(base);
    expect(rev({ ...files, "/channel/build.js": "BUILD2" })).not.toBe(base);
    expect(rev({ ...files, "/channel/wasm_exec.js": "EXEC2" })).not.toBe(base);
    expect(rev({ ...files, "/logo.svg": "X" })).toBe(base);
  });

  it("a build without the channel client differs from one with it", () => {
    expect(rev({ "/sw.js": "SW" })).not.toBe(rev(files));
  });
});

describe("serviceWorkerRevisionDefine", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "oc-sw-rev-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  function defined(config: Record<string, unknown>, override?: string): unknown {
    const hook = serviceWorkerRevisionDefine(override).config as unknown as (c: Record<string, unknown>) => { define: Record<string, string> };
    return JSON.parse(hook(config).define.__OC_SW_REV__);
  }

  it("defines __OC_SW_REV__ as the revision of the files in the public dir", () => {
    mkdirSync(join(dir, "public", "channel"), { recursive: true });
    writeFileSync(join(dir, "public", "sw.js"), "SW");
    writeFileSync(join(dir, "public", "channel", "build.js"), "BUILD");
    writeFileSync(join(dir, "public", "channel", "wasm_exec.js"), "EXEC");
    const want = serviceWorkerRevision(publicDir({ "/sw.js": "SW", "/channel/build.js": "BUILD", "/channel/wasm_exec.js": "EXEC" }));
    expect(defined({ root: dir })).toBe(want);
    expect(defined({ root: "/elsewhere" }, join(dir, "public"))).toBe(want);
    writeFileSync(join(dir, "public", "channel", "build.js"), "BUILD2");
    expect(defined({ root: dir })).not.toBe(want);
  });
});
