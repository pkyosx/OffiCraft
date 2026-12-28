import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "check-css-tokens.mjs");

let root: string;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "css-tokens-"));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

/** Runs the check on a tree of a one-token theme, one stylesheet and, when
 * given, one component that draws `jsx`. */
function check(css: string, jsx = "", file = "sample.css") {
  const src = mkdtempSync(join(root, "src-"));
  mkdirSync(join(src, "styles"));
  writeFileSync(join(src, "styles", "theme.css"), ":root { --font-mono: monospace; }\n");
  mkdirSync(join(src, "components"));
  writeFileSync(join(src, file), css);
  if (jsx) writeFileSync(join(src, "Sample.tsx"), `export const Sample = () => <>${jsx}</>;\n`);
  const run = spawnSync("node", [SCRIPT], { encoding: "utf8", env: { ...process.env, CSS_TOKENS_SRC: src } });
  return { code: run.status, out: run.stdout + run.stderr };
}

describe("check-css-tokens: normal line-height", { timeout: 60_000 }, () => {
  it.each([
    ["a number", ".a { line-height: 1.4; }"],
    ["inherit", ".a { font: inherit; line-height: inherit; }"],
    ["a font shorthand with a line-height", ".a {\n  font:\n    13px/1.5 var(--font-mono);\n}"],
    ["normal on another property", ".a { font-weight: normal; white-space: normal; }"],
    ["normal in a comment", "/* line-height: normal; */"],
  ])("passes %s", (_what, css) => {
    expect(check(css)).toMatchObject({ code: 0 });
  });

  it.each([
    ["written out", "\n.a { line-height: normal; }", "line-height: normal"],
    ["over two lines", "\n.a { line-height:\n normal }", "line-height: normal"],
    ["as the initial value", "\n.a { line-height: initial !important; }", "line-height: initial !important"],
    ["left by a font shorthand", "\n.a { font: 600 13px var(--font-mono); }", "font: 600 13px var(--font-mono)"],
  ])("fails on one %s, naming the line", (_how, css, text) => {
    const { code, out } = check(css);
    expect(code).toBe(1);
    expect(out).toContain(`sample.css:2  ${text}\n`);
  });
});

describe("check-css-tokens: the ⓘ is placed in one stylesheet", { timeout: 60_000 }, () => {
  it("passes its own stylesheet, and other classes elsewhere", () => {
    expect(check(".info-hint { vertical-align: -2px; }", "", "components/info-hint.css")).toMatchObject({ code: 0 });
    expect(check("/* .info-hint */\n.hint { vertical-align: 2px; }")).toMatchObject({ code: 0 });
  });

  it.each([
    [".doc-card__file .info-hint"],
    [".info-hint > svg"],
    [".info-hint__text"],
    ['[data-testid="info-hint"]'],
  ])("fails on %s in a page's stylesheet, naming the line", (selector) => {
    const { code, out } = check(`\n${selector} { vertical-align: 2px; }`);
    expect(code).toBe(1);
    expect(out).toContain(`sample.css:2  ${selector}\n`);
  });
});

describe("check-css-tokens: height on a single-line text field", { timeout: 60_000 }, () => {
  it.each([
    ["min-height", '<input className="f" />', ".f { min-height: 34px; line-height: 1.4; }"],
    ["height: auto", '<input className="f" />', ".f { height: auto; }"],
    ["the field's wrapper and button", '<input className="f" />', ".f-row, .f + button, .f::placeholder { height: 34px; }"],
    ["a menu that shares the field's class", '<input className="f" /><select className="f" />', "select.f { height: 34px; }"],
    ["a menu and a multi-line field", '<select className="f" /><textarea className="f" />', ".f { height: 34px; }"],
    ["a checkbox and a time field", '<input type="checkbox" className="f" /><input className="f" type="time" />', ".f { height: 13px; }"],
  ])("passes %s", (_what, jsx, css) => {
    expect(check(css, jsx)).toMatchObject({ code: 0 });
  });

  it.each([
    ["with no type", '<input className="f" />', ".f"],
    ["of a named type", '<input type="password" className="a f" />', ".f"],
    ["whose type varies", '<input type={shown ? "text" : "password"} className="f" />', ".f"],
    ["with one of several classes", '<input className={`a ${wide ? "f" : ""}`} />', ".f"],
    ["in a longer selector", '<input className="f" />', ".a .b, .row--touch > input.f:focus"],
  ])("fails on a field %s, naming the line", (_which, jsx, selector) => {
    const { code, out } = check(`\n@media (hover: none) {\n  ${selector} { color: red; height: 34px; }\n}`, jsx);
    expect(code).toBe(1);
    expect(out).toContain(`sample.css:3  ${selector} { height: 34px }\n`);
  });
});
