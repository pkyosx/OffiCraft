#!/usr/bin/env node
// A hover hint in the app is `data-hint`, never a native `title`: the browser
// holds a `title` back for about a second and draws it in its own style, while
// HintLayer shows `data-hint` at once. The type checker accepts both, and jsdom
// draws neither, so only a rule on the source can tell them apart.
//
// Reads the JSX syntax tree, because `<DocCard title>` (a component's own prop)
// and `<button title>` (the DOM attribute) look the same to a text search.
//
// ⚠️ It cannot see a `title` inside a variable spread onto an element
// (`<div {...rest}>`), nor `element.title = …` or `createElement(tag, { title })`.
//
// Run: `npm run lint:native-title`.

import ts from "typescript";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Re-points the scanned tree, for check-native-title.test.ts.
const SRC = process.env.NATIVE_TITLE_SRC
  ? resolve(process.env.NATIVE_TITLE_SRC)
  : resolve(dirname(fileURLToPath(import.meta.url)), "..", "src");

function productSources(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return productSources(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

/** An iframe's `title` is its accessible name, and it has no other. */
const drawsTitleAsHint = (tag) => /^[a-z]/.test(tag) && !tag.includes(".") && tag !== "iframe";

const isTitle = (name) => (ts.isStringLiteralLike(name) || ts.isIdentifier(name)) && name.text === "title";

/** The `title` keys of the object literals written inside a spread, such as
 * `{...(clickable ? { title: label } : {})}`. */
function titleKeys(node) {
  if (ts.isParenthesizedExpression(node)) return titleKeys(node.expression);
  if (ts.isConditionalExpression(node)) return [...titleKeys(node.whenTrue), ...titleKeys(node.whenFalse)];
  if (ts.isBinaryExpression(node)) return [...titleKeys(node.left), ...titleKeys(node.right)];
  if (!ts.isObjectLiteralExpression(node)) return [];
  return node.properties.filter((property) => property.name && isTitle(property.name));
}

function setsTitleAttribute(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "setAttribute" &&
    node.arguments.length > 0 &&
    ts.isStringLiteralLike(node.arguments[0]) &&
    node.arguments[0].text === "title"
  );
}

const found = [];
let hints = 0;

for (const file of productSources(SRC)) {
  const kind = file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, kind);
  const report = (node) => {
    const { line } = source.getLineAndCharacterOfPosition(node.getStart());
    found.push(`${relative(SRC, file)}:${line + 1}  ${node.getText().replace(/\s+/g, " ").slice(0, 80)}`);
  };
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText();
      if (tag === "title") report(node);
      for (const attribute of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(attribute)) {
          if (drawsTitleAsHint(tag)) titleKeys(attribute.expression).forEach(report);
        } else if (attribute.name.getText() === "data-hint") {
          hints++;
        } else if (attribute.name.getText() === "title" && drawsTitleAsHint(tag)) {
          report(attribute);
        }
      }
    }
    if (setsTitleAttribute(node)) report(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
}

if (found.length > 0) {
  console.error(
    `[native-title] FAIL — a native title shows about a second late. Write data-hint instead of title:\n` +
      found.map((line) => `  ${line}\n`).join("") +
      `If the hint says something neither the visible text nor the aria-label says, repeat it in\n` +
      `aria-description: a screen reader cannot see data-hint.`,
  );
  process.exit(1);
}
if (hints === 0) {
  console.error(`[native-title] FAIL — no data-hint found under ${SRC}: the scan is not reading the app.`);
  process.exit(1);
}
console.log(`[native-title] ok — ${hints} data-hint, no native title`);
