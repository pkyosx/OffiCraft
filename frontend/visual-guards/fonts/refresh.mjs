// Re-vendors the webfonts the layout guards measure with. See README.md.
// Run from frontend/: node visual-guards/fonts/refresh.mjs
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontend = path.join(here, "../..");

// Only the families a guard draws text in. Noto Serif TC is reachable only
// through a theme's `serif` font and Ma Shan Zheng through nothing in src, so
// no guard renders either; loadProductionFonts refuses a face it was not given.
const FAMILIES = {
  "Schibsted Grotesk": { slug: "schibsted-grotesk", license: "schibstedgrotesk" },
  "Noto Sans TC": { slug: "noto-sans-tc", license: "notosanstc" },
};

// Google picks the format and subsets by User-Agent; this one gets woff2 with
// unicode-range subsets, the same files a current Chrome is served.
const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function walk(dir, keep) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "node_modules" ? [] : walk(p, keep);
    return keep(p) ? [p] : [];
  });
}

// Every character that could be drawn: the guards that load these fonts, every
// story, and all of src (locales and hard-coded copy) minus comments, which
// are mostly Chinese prose no guard draws. Wider than what the guards render
// today so that a new string rarely needs a refresh.
const guards = path.join(frontend, "visual-guards");
const withoutComments = (text) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/[^\n]*/g, "$1");
const sources = [
  ...walk(guards, (p) => p.endsWith(".ct.spec.tsx") && fs.readFileSync(p, "utf8").includes("loadProductionFonts")),
  ...walk(path.join(guards, "stories"), (p) => /\.tsx?$/.test(p)),
].map((f) => fs.readFileSync(f, "utf8"));
for (const f of walk(path.join(frontend, "src"), (p) => /\.(tsx?|css|json)$/.test(p) && !/\.test\./.test(p))) {
  sources.push(withoutComments(fs.readFileSync(f, "utf8")));
}
const used = new Set();
for (const text of sources) for (const ch of text) used.add(ch.codePointAt(0));

const html = fs.readFileSync(path.join(frontend, "index.html"), "utf8");
const href = html.match(/href="(https:\/\/fonts\.googleapis\.com\/css2\?[^"]+)"/)[1].replace(/&amp;/g, "&");
// Some responses name per-request `/l/font?kit=` URLs instead of the stable
// `/s/<family>/<version>/<id>.<n>.woff2` files; only the latter give stable
// local file names, so ask again until one comes back.
let css = "";
for (let attempt = 0; attempt < 10 && !/^\s*src: url\(https:\/\/fonts\.gstatic\.com\/s\//m.test(css); attempt++) {
  css = await (await fetch(href, { headers: { "User-Agent": UA } })).text();
}
if (css.includes("/l/font?")) throw new Error("Google kept serving /l/font?kit= URLs; try again later");

const ranges = (s) =>
  s.split(",").map((r) => {
    const [a, b = a] = r.trim().slice(2).split("-");
    return [parseInt(a, 16), parseInt(b, 16)];
  });

// Google repeats each subset once per weight, all pointing at the same
// variable file; one rule spanning those weights draws the same glyphs and
// keeps fonts.css a quarter of the size.
const faces = new Map();
for (const m of css.matchAll(/(?:\/\* ([\w-]+) \*\/\s*)?@font-face \{([^}]*)\}/g)) {
  const body = m[2];
  const family = body.match(/font-family: '([^']+)'/)[1];
  if (!FAMILIES[family]) continue;
  const url = body.match(/url\(([^)]+)\)/)[1];
  const range = body.match(/unicode-range: ([^;]+);/)[1];
  if (![...used].some((c) => ranges(range).some(([a, b]) => a <= c && c <= b))) continue;
  const weight = Number(body.match(/font-weight: (\d+)/)[1]);
  const face = faces.get(url);
  if (face) {
    face.weights.push(weight);
    continue;
  }
  const label = m[1] ?? url.match(/\.(\d+)\.woff2$/)?.[1];
  if (!label) throw new Error(`no subset label for ${url}`);
  faces.set(url, { family, range, weights: [weight], file: `${FAMILIES[family].slug}-${label}.woff2` });
}
const out = [...faces.values()].map(({ family, range, weights, file }) => {
  const weight = Math.min(...weights) === Math.max(...weights) ? weights[0] : `${Math.min(...weights)} ${Math.max(...weights)}`;
  return `@font-face {
  font-family: '${family}';
  font-style: normal;
  font-weight: ${weight};
  font-display: swap;
  src: url(${file}) format('woff2');
  unicode-range: ${range};
}
`;
});
const files = new Map([...faces].map(([url, { file }]) => [file, url]));

for (const f of fs.readdirSync(here)) if (f.endsWith(".woff2")) fs.rmSync(path.join(here, f));
for (const [file, url] of files) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  fs.writeFileSync(path.join(here, file), Buffer.from(await res.arrayBuffer()));
}
for (const { slug, license } of Object.values(FAMILIES)) {
  const url = `https://raw.githubusercontent.com/google/fonts/main/ofl/${license}/OFL.txt`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  fs.writeFileSync(path.join(here, `OFL-${slug}.txt`), await res.text());
}
fs.writeFileSync(
  path.join(here, "fonts.css"),
  `/* Generated by refresh.mjs from ${href} */\n` + out.join(""),
);
console.log(`${files.size} files`);
