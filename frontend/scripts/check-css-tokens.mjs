#!/usr/bin/env node
// T-16a1 P1 — CSS colour-token lint (the geometry that keeps the theme layer
// whole). A theme = re-valuing the semantic tokens in styles/theme.css; that
// only works if every theme-surface colour flows THROUGH a token. So component
// CSS must never hard-code a raw colour literal (#hex / rgb() / rgba() / hsl()):
// a hard-coded colour is invisible to the theme switch and to user-defined
// themes, and it is exactly how a new theme sprouts un-restyled patches.
//
// This lint scans frontend/src/**/*.css EXCEPT the token layer itself
// (styles/theme.css, where the literals legitimately live) and fails on any raw
// colour literal outside a /* comment */. The house pattern for a tokenised
// colour-with-alpha is `color-mix(in srgb, var(--token) N%, transparent)` — that
// carries no literal and passes. Fix a violation by adding/rerouting through a
// semantic token in theme.css, never by silencing it here.
//
// ALLOWLIST is intentionally empty: P1 migrated the whole surface. A genuinely
// theme-invariant exception must be added here WITH a one-line justification —
// treat every addition as debt, not as an escape hatch.
//
// It also fails on a `normal` line-height anywhere, written out or left by a
// `font` shorthand that names no line-height. On a form control it undoes the
// rule in styles/global.css and puts Chinese text about 1px low. Which selectors
// reach a form control cannot be read from the CSS, and nothing else needs it.
//
// Two more rules keep icons and text level, which no layout guard checks on
// every page:
//  - only components/info-hint.css may select the ⓘ (`.info-hint…`), so no page
//    can move it;
//  - a single-line text field takes `min-height`, not `height`: a `height` makes
//    browsers ignore its line-height and draws Chinese text about 1px low. The
//    fields are the classes written on an `<input>` in the .tsx files. It cannot
//    see a class handed in by a prop, a style attribute, or a selector that
//    names no class of the field (`.box input`).

import ts from "typescript";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";

// Re-points the scanned tree, for check-css-tokens.test.ts.
const SRC = process.env.CSS_TOKENS_SRC ?? join(dirname(fileURLToPath(import.meta.url)), "..", "src");

// The one file where raw colour literals are the point (token definitions).
const EXCLUDE = new Set(["styles/theme.css"]);

// { file: "<src-relative path>", line: <n>, reason: "<why invariant>" } — empty.
const ALLOWLIST = [];

// Raw colour literals a theme switch cannot reach.
//  - #rgb / #rgba / #rrggbb / #rrggbbaa hex
//  - rgb()/rgba()/hsl()/hsla() functional notation
// color-mix(... var(--x) N% ...) carries none of these and is fine.
const HEX = /#[0-9a-fA-F]{3,8}\b/;
const FUNC = /\b(?:rgba?|hsla?)\s*\(/;

/** Strip /* *​/ comments while preserving line count, so reported line numbers
 *  match the source. Returns the comment-stripped text line-for-line. */
function stripComments(text) {
  let out = "";
  let inComment = false;
  for (let i = 0; i < text.length; i++) {
    if (inComment) {
      if (text[i] === "*" && text[i + 1] === "/") {
        inComment = false;
        i++;
      } else if (text[i] === "\n") {
        out += "\n"; // keep newlines so line numbers stay aligned
      }
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      inComment = true;
      i++;
      continue;
    }
    out += text[i];
  }
  return out;
}

function collect(dir, wanted, acc) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) collect(full, wanted, acc);
    else if (wanted.test(name)) acc.push(full);
  }
  return acc;
}

// Input types that draw no typed text of their own, or only digits.
const NOT_TEXT = new Set(["button", "checkbox", "color", "date", "datetime-local", "file", "hidden", "image", "month", "radio", "range", "reset", "submit", "time", "week"]);

/** Every class an attribute's value can hold, whichever branch it takes. */
function classesIn(node) {
  const own = ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) ? node.text.split(/\s+/).filter(Boolean) : [];
  const nested = [];
  ts.forEachChild(node, (child) => void nested.push(...classesIn(child)));
  return [...own, ...nested];
}

/** The classes written on the app's single-line text fields. */
function textFieldClasses() {
  const classes = new Set();
  for (const file of collect(SRC, /(?<!\.test)\.tsx$/, [])) {
    const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const visit = (node) => {
      if ((ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) && node.tagName.getText() === "input") {
        const value = (name) => node.attributes.properties.find((p) => ts.isJsxAttribute(p) && p.name.getText() === name)?.initializer;
        const type = value("type");
        const isText = !(type && ts.isStringLiteral(type) && NOT_TEXT.has(type.text));
        const className = value("className");
        if (isText && className) classesIn(className).forEach((c) => classes.add(c));
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return classes;
}

/** Whether a selector's last element can be a text field: it has one of the
 * fields' classes, and no tag or pseudo-element that makes it something else. */
function selectsTextField(selector, fields) {
  const subject = selector.trim().split(/[\s>+~]+/).pop();
  const tag = subject.match(/^[a-z][\w-]*/i)?.[0];
  if ((tag && tag !== "input") || subject.includes("::")) return false;
  return [...subject.matchAll(/\.([\w-]+)/g)].some(([, c]) => fields.has(c));
}

// Tokens actually defined in the theme layer. A `var(--x)` with NO fallback
// pointing at a name absent here is a DEAD declaration (invalid at compute time
// → the property silently drops to its initial value) — the exact class of bug
// a raw-literal scan can't see. Only the no-fallback form is flagged; a
// `var(--x, <fallback>)` is intentional and still renders, so it is left alone.
const themeText = readFileSync(join(SRC, "styles", "theme.css"), "utf8");
const DEFINED = new Set(
  [...themeText.matchAll(/(--(?:color|radius|font)-[a-z0-9-]+)\s*:/g)].map((m) => m[1])
);
// var(--token) with the closing paren right after the name = no fallback.
const VAR_NO_FALLBACK = /var\(\s*(--(?:color|radius|font)-[a-z0-9-]+)\s*\)/g;

const NORMAL_LINE_HEIGHT = /(?<![\w-])(?:line-height\s*:\s*(?:normal|initial|revert(?:-layer)?)\b|font\s*:(?!\s*(?:inherit|unset)\b)[^;}/]*(?=[;}]))[^;}]*/g;

const INFO_HINT_CSS = "components/info-hint.css";
const RULE = /([^{};]+)\{([^{}]*)\}/g;
const FIXED_HEIGHT = /(?<![\w-])(?:height|block-size)\s*:(?!\s*(?:auto|initial|unset|revert(?:-layer)?)\b)[^;}]+/;
const TEXT_FIELDS = textFieldClasses();

const literals = [];
const deadRefs = [];
const normalLineHeights = [];
const movedInfoHints = [];
const fixedFieldHeights = [];
for (const file of collect(SRC, /\.css$/, [])) {
  const rel = relative(SRC, file).split("\\").join("/");
  if (EXCLUDE.has(rel)) continue;
  const stripped = stripComments(readFileSync(file, "utf8"));
  for (const m of stripped.matchAll(NORMAL_LINE_HEIGHT)) {
    const lineNo = stripped.slice(0, m.index).split("\n").length;
    normalLineHeights.push({ rel, lineNo, text: m[0].replace(/\s+/g, " ").trim() });
  }
  for (const m of stripped.matchAll(RULE)) {
    const selector = m[1].trim();
    const lineNo = stripped.slice(0, m.index + m[1].indexOf(selector)).split("\n").length;
    const at = { rel, lineNo, text: selector.replace(/\s+/g, " ") };
    if (rel !== INFO_HINT_CSS && selector.includes("info-hint")) movedInfoHints.push(at);
    const height = m[2].match(FIXED_HEIGHT)?.[0].replace(/\s+/g, " ").trim();
    if (height && selector.split(",").some((s) => selectsTextField(s, TEXT_FIELDS))) {
      fixedFieldHeights.push({ ...at, text: `${at.text} { ${height} }` });
    }
  }
  stripped.split("\n").forEach((line, idx) => {
    const lineNo = idx + 1;
    if ((HEX.test(line) || FUNC.test(line)) &&
        !ALLOWLIST.some((a) => a.file === rel && a.line === lineNo)) {
      literals.push({ rel, lineNo, text: line.trim() });
    }
    for (const m of line.matchAll(VAR_NO_FALLBACK)) {
      if (!DEFINED.has(m[1])) deadRefs.push({ rel, lineNo, token: m[1], text: line.trim() });
    }
  });
}

if (literals.length || deadRefs.length || normalLineHeights.length || movedInfoHints.length || fixedFieldHeights.length) {
  if (literals.length) {
    console.error(
      `\n[css-tokens] ${literals.length} raw colour literal(s) outside the token layer ` +
        `(styles/theme.css). Route the colour through a semantic token in theme.css ` +
        `(or color-mix(in srgb, var(--token) N%, transparent) for alpha):\n`
    );
    for (const v of literals) console.error(`  ${v.rel}:${v.lineNo}  ${v.text}`);
  }
  if (deadRefs.length) {
    console.error(
      `\n[css-tokens] ${deadRefs.length} var(--token) reference(s) to a token NOT defined in ` +
        `styles/theme.css and with no fallback (dead declaration — drops to initial). ` +
        `Define the token in theme.css or point at an existing one:\n`
    );
    for (const v of deadRefs) console.error(`  ${v.rel}:${v.lineNo}  ${v.token}   ${v.text}`);
  }
  if (normalLineHeights.length) {
    console.error(
      `\n[css-tokens] ${normalLineHeights.length} \`normal\` line-height(s), which put Chinese text ` +
        `about 1px low in a button or field. Leave line-height out to inherit the page's, or give ` +
        `a number (in a \`font\` shorthand: \`13px/1.5 …\`):\n`
    );
    for (const v of normalLineHeights) console.error(`  ${v.rel}:${v.lineNo}  ${v.text}`);
  }
  if (movedInfoHints.length) {
    console.error(
      `\n[css-tokens] ${movedInfoHints.length} rule(s) for the ⓘ outside ${INFO_HINT_CSS}, which alone ` +
        `places it level with its title. Change it there, for every page:\n`
    );
    for (const v of movedInfoHints) console.error(`  ${v.rel}:${v.lineNo}  ${v.text}`);
  }
  if (fixedFieldHeights.length) {
    console.error(
      `\n[css-tokens] ${fixedFieldHeights.length} \`height\`(s) on a single-line text field, which put ` +
        `Chinese text about 1px low. Use \`min-height\`; for a menu with the same class, name the ` +
        `tag (\`select.…\`):\n`
    );
    for (const v of fixedFieldHeights) console.error(`  ${v.rel}:${v.lineNo}  ${v.text}`);
  }
  console.error("");
  process.exit(1);
}

console.log("[css-tokens] ok — no raw colour literals, no dead token refs outside the token layer, no normal line-height, no ⓘ placed by a page, no fixed height on a text field.");
