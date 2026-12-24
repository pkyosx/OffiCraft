// @vitest-environment node
// The files the static-host build writes, from a real `vite build` with a
// stand-in for the channel client, which needs Go to build.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it } from "vitest";

const BASE = "/repo/console/";
const FRONTEND = __dirname;
const ENV_FILES = [".env", ".env.local", ".env.production", ".env.production.local"];
let work: string;
let out: string;
const text = (name: string) => readFileSync(join(out, name), "utf8");
const inPublic = (name: string) => readFileSync(join(work, "public", name));

beforeAll(() => {
  work = mkdtempSync(join(tmpdir(), "console-shell-output-"));
  const publicDir = join(work, "public");
  cpSync(join(FRONTEND, "public"), publicDir, { recursive: true, filter: (f) => !f.endsWith("/public/channel") });
  mkdirSync(join(publicDir, "channel"));
  writeFileSync(join(publicDir, "channel/occhannel.wasm.gz"), gzipSync("the channel client"));
  writeFileSync(join(publicDir, "channel/build.js"), "build");
  writeFileSync(join(publicDir, "channel/wasm_exec.js"), "exec");
  out = join(work, "branch/console");
  const envDir = join(work, "env");
  mkdirSync(envDir);
  for (const name of ENV_FILES) writeFileSync(join(envDir, name), `VITE_OC_TOKEN=token-from-${name}\n`);
  // The checkout's own env files are not touched: these stand in for them.
  const inline = { root: FRONTEND, envDir, logLevel: "error", publicDir, build: { outDir: out } };
  // Its own process: the build refuses vitest's NODE_ENV.
  execFileSync(
    process.execPath,
    ["--input-type=module", "-e", `import { build } from "vite"; await build(${JSON.stringify(inline)});`],
    {
      cwd: FRONTEND,
      stdio: ["ignore", "ignore", "inherit"],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, OC_CONSOLE_SHELL: "true", OC_CONSOLE_SHELL_BASE: BASE, VITE_USE_MOCK: "false" },
    },
  );
}, 120_000);

afterAll(() => rmSync(work, { recursive: true, force: true }));

it("holds the page, the worker and the channel client, and none of the console's themes", () => {
  const files = readdirSync(join(work, "branch"), { recursive: true, encoding: "utf8" })
    .filter((f) => statSync(join(work, "branch", f)).isFile())
    .map((f) => f.replace(/-[\w-]{8}\.(js|css)$/, "-HASH.$1"))
    .sort();
  expect(files).toEqual([
    ".nojekyll",
    "console/apple-touch-icon.png",
    "console/assets/index-HASH.css",
    "console/assets/index-HASH.js",
    "console/channel/build.js",
    "console/channel/occhannel.wasm",
    "console/channel/wasm_exec.js",
    "console/icon-192.png",
    "console/icon-512.png",
    "console/index.html",
    "console/logo.svg",
    "console/manifest.webmanifest",
    "console/sw.js",
  ]);
  expect(text("channel/occhannel.wasm")).toBe("the channel client");
});

it("holds nothing from an env file, also one git ignores", () => {
  const files = readdirSync(out, { recursive: true, encoding: "utf8" }).filter((f) => statSync(join(out, f)).isFile());
  expect(files.filter((f) => readFileSync(join(out, f)).includes("token-from-"))).toEqual([]);
});

it("besides the web fonts the page loads only files of this build, and its policy allows each inline script", () => {
  const html = text("index.html");
  const addresses = [...html.matchAll(/ (?:src|href)="([^"]+)"/g)]
    .map(([, url]) => url)
    .filter((url) => !/^https:\/\/fonts\.(googleapis|gstatic)\.com(\/|$)/.test(url));
  expect(addresses.length).toBeGreaterThan(3);
  for (const url of addresses) {
    expect(url.startsWith(BASE)).toBe(true);
    expect(existsSync(join(out, url.slice(BASE.length).split("?")[0]))).toBe(true);
  }
  const inline = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(([, code]) => code);
  const allowed = [...html.matchAll(/'sha256-([^']+)'/g)].map(([, hash]) => hash);
  expect(inline).toHaveLength(1);
  expect(allowed).toEqual(inline.map((code) => createHash("sha256").update(code).digest("base64")));
});

it("the worker is the station's worker, switched to the static host, at an address that changes with its files", () => {
  const worker = `self.OC_CONSOLE_SHELL = true;\n${inPublic("sw.js")}`;
  expect(text("sw.js")).toBe(worker);
  const revision = createHash("sha256");
  for (const [url, bytes] of [["/sw.js", worker], ["/channel/build.js", "build"], ["/channel/wasm_exec.js", "exec"]]) {
    revision.update(`${url}\0present\0${bytes}\0`);
  }
  const script = readdirSync(join(out, "assets")).find((f) => f.endsWith(".js"))!;
  expect(text(`assets/${script}`)).toContain(`sw.js?rev=${revision.digest("hex").slice(0, 16)}`);
});

it("the manifest starts the page and names icons that are there", () => {
  const manifest = JSON.parse(text("manifest.webmanifest")) as { start_url: string; icons: { src: string }[] };
  expect(manifest.start_url).toBe(BASE);
  expect(manifest.icons.map(({ src }) => src.replace(/\?v=[0-9a-f]{8}$/, ""))).toEqual([`${BASE}icon-192.png`, `${BASE}icon-512.png`]);
});
