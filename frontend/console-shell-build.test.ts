import { describe, expect, it } from "vitest";
import { consoleShellBuild, manifestUnderBase, readForShell, withContentPolicy } from "./console-shell-build";

const ON = { OC_CONSOLE_SHELL: "true", VITE_USE_MOCK: "false" };

describe("consoleShellBuild", () => {
  it.each([
    ["a station's console", { VITE_USE_MOCK: "false", OC_CONSOLE_SHELL_BASE: "/x/" }, undefined],
    ["the default path", ON, { base: "/OffiCraft/", outDir: "dist-console-shell", rootFromOutDir: "" }],
    ["another path", { ...ON, OC_CONSOLE_SHELL_BASE: "/repo/a/b/" }, { base: "/repo/a/b/", outDir: "dist-console-shell/a/b", rootFromOutDir: "../.." }],
    ["a repository's root", { ...ON, OC_CONSOLE_SHELL_BASE: "/repo/" }, { base: "/repo/", outDir: "dist-console-shell", rootFromOutDir: "" }],
    ["a production build", { ...ON, NODE_ENV: "production" }, { base: "/OffiCraft/", outDir: "dist-console-shell", rootFromOutDir: "" }],
  ])("%s", (_what, env, build) => {
    expect(consoleShellBuild(env)).toEqual(build);
  });

  it.each([
    ["no trailing slash", { ...ON, OC_CONSOLE_SHELL_BASE: "/repo/console" }, "OC_CONSOLE_SHELL_BASE must look like /OffiCraft/, got /repo/console"],
    ["a path that climbs", { ...ON, OC_CONSOLE_SHELL_BASE: "/repo/../x/" }, "OC_CONSOLE_SHELL_BASE must look like /OffiCraft/, got /repo/../x/"],
    ["an owner token to embed", { ...ON, VITE_OC_TOKEN: "t" }, "VITE_OC_TOKEN is set: a published build would carry an owner token"],
    ["a development build", { ...ON, NODE_ENV: "development" }, "the console shell needs NODE_ENV=production or none, got development"],
    ["mock data", { OC_CONSOLE_SHELL: "true" }, "the console shell needs VITE_USE_MOCK=false"],
  ])("refuses %s", (_what, env, message) => {
    expect(() => consoleShellBuild(env)).toThrow(message);
  });
});

it("readForShell marks the worker and nothing else", () => {
  const read = readForShell((url) => (url === "/absent" ? undefined : `bytes of ${url}`));
  expect(["/sw.js", "/channel/build.js", "/absent"].map(read)).toEqual([
    "self.OC_CONSOLE_SHELL = true;\nbytes of /sw.js",
    "bytes of /channel/build.js",
    undefined,
  ]);
});

it("manifestUnderBase moves the start page and the icons", () => {
  const manifest = JSON.stringify({ name: "OffiCraft", start_url: "/", icons: [{ src: "/icon-192.png?v=1", sizes: "192x192" }] });
  expect(JSON.parse(manifestUnderBase(manifest, "/repo/console/"))).toEqual({
    name: "OffiCraft",
    start_url: "/repo/console/",
    icons: [{ src: "/repo/console/icon-192.png?v=1", sizes: "192x192" }],
  });
});

it("withContentPolicy allows this build's own scripts and no frame", () => {
  // The hash is `printf 'let a = 1;' | openssl dgst -sha256 -binary | base64`.
  expect(withContentPolicy("<html><head><script>let a = 1;</script></head></html>")).toBe(
    "<html><head>\n    <meta http-equiv=\"Content-Security-Policy\" content=\"script-src 'self' 'sha256-xY6QKfH9PRsQnLz56nj6MBwiK5oHg+im1Jkpdp1x/Ck='; " +
      "worker-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'\" />" +
      "<script>let a = 1;</script></head></html>",
  );
});
