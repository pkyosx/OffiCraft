import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "check-native-title.mjs");

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "native-title-"));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Runs the check on a tree of one file that holds `jsx`. */
function check(jsx: string) {
  const src = mkdtempSync(join(root, "src-"));
  writeFileSync(join(src, "Sample.tsx"), `export const Sample = () => (\n  ${jsx}\n);\n`);
  const run = spawnSync("node", [SCRIPT], { encoding: "utf8", env: { ...process.env, NATIVE_TITLE_SRC: src } });
  return { code: run.status, out: run.stdout + run.stderr };
}

describe("check-native-title", { timeout: 60_000 }, () => {
  it("passes a data-hint, a component's own title prop and an iframe's name", () => {
    expect(check('<Card title="a"><b data-hint="b" /><iframe title="c" {...{ title: "d" }} /></Card>')).toEqual({
      code: 0,
      out: "[native-title] ok — 1 data-hint, no native title\n",
    });
  });

  it.each([
    ["an attribute", '<b data-hint="b" title="a" />', 'title="a"'],
    ["a spread object", '<b data-hint="b" {...(x ? { title: "a" } : {})} />', 'title: "a"'],
    ["a setAttribute call", '<b data-hint="b" ref={(el) => el.setAttribute("title", "a")} />', 'el.setAttribute("title", "a")'],
    ["an svg title", '<svg data-hint="b"><title>a</title></svg>', "<title>"],
  ])("fails on a title given as %s, naming the line and data-hint", (_how, jsx, text) => {
    const { code, out } = check(jsx);
    expect(code).toBe(1);
    expect(out).toContain(`Sample.tsx:2  ${text}\n`);
    expect(out).toContain("Write data-hint instead of title");
  });

  it("fails when it finds no hint at all", () => {
    const { code, out } = check("<b />");
    expect(code).toBe(1);
    expect(out).toContain("no data-hint found");
  });
});
