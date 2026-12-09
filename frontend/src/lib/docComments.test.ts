import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { Markdown } from "../components/Markdown";
import { contextEnds, htmlSourceLines, placeSelection, type PassagePlace } from "./docComments";

afterEach(cleanup);

function renderMarkdown(source: string): { root: Element; content: Element } {
  const { container } = render(
    createElement("div", null, createElement(Markdown, { source, className: "md-preview__md", markSourceLines: true })),
  );
  const root = container.firstElementChild!;
  return { root, content: root.querySelector(".md-preview__md")! };
}

/** A range over the `nth` place `text` is in the rendered text, across element boundaries. */
function rangeOver(root: Element, text: string, nth = 0): Range {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const at: [Text, number][] = [];
  let all = "";
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    for (let i = 0; i < t.data.length; i++) at.push([t, i]);
    all += t.data;
  }
  let start = all.indexOf(text);
  for (let k = 0; k < nth; k++) start = all.indexOf(text, start + 1);
  if (start < 0) throw new Error(`"${text}" is not rendered ${nth + 1} times`);
  const [endNode, endOffset] = at[start + text.length - 1];
  const range = document.createRange();
  range.setStart(...at[start]);
  range.setEnd(endNode, endOffset + 1);
  return range;
}

function placeInMarkdown(source: string, text: string, nth = 0): PassagePlace {
  const { root, content } = renderMarkdown(source);
  return placeSelection(root, content, rangeOver(root, text, nth), text, { kind: "markdown", source });
}

describe("placeSelection", () => {
  it("names the exact source line of a passage in a paragraph joined from several lines, after a character outside the Basic Multilingual Plane", () => {
    const source = "🔴 甲乙\n丙丁";
    expect([placeInMarkdown(source, "乙"), placeInMarkdown(source, "丙"), placeInMarkdown(source, "丁")]).toEqual([
      { occurrence: 0, before: "🔴 甲", after: " 丙丁", line: 1 },
      { occurrence: 0, before: "🔴 甲乙 ", after: "丁", line: 2 },
      { occurrence: 0, before: "🔴 甲乙 丙", after: "", line: 2 },
    ]);
  });

  it("names the line of the selected one of two matches in a paragraph, quote or list item whose source, quote and list markers aside, is its rendered text", () => {
    expect([
      placeInMarkdown("沿用 條款\n去年 沿用", "沿用", 1),
      placeInMarkdown("> 沿用 條款\n> 去年 沿用", "沿用", 1),
      placeInMarkdown("- 沿用 條款\n  去年 沿用", "沿用", 0),
      placeInMarkdown("> - 沿用 條款\n>   去年 沿用", "沿用", 0),
      placeInMarkdown("- 甲 沿用\n  乙\n    * 沿用", "沿用", 0),
      placeInMarkdown("- 甲 沿用\n  - 沿用 乙", "沿用", 0),
      placeInMarkdown(">  > 沿用\n> 沿用", "沿用", 1),
    ]).toEqual([
      { occurrence: 1, before: "沿用 條款 去年 ", after: "", line: 2 },
      { occurrence: 1, before: "沿用 條款 去年 ", after: "", line: 2 },
      { occurrence: 0, before: "", after: " 條款去年 沿用", line: 1 },
      { occurrence: 0, before: "", after: " 條款去年 沿用", line: 1 },
      { occurrence: 0, before: "甲 ", after: "乙 * 沿用", line: 1 },
      { occurrence: 0, before: "甲 ", after: "沿用 乙", line: 1 },
      { occurrence: 1, before: "> 沿用 ", after: "", line: 2 },
    ]);
  });

  it("names the line of a passage in fenced code whose lines start with what reads as a quote or list marker elsewhere", () => {
    expect(placeInMarkdown("```\n> 甲\n- 乙\n1. 丙\n```", "丙")).toEqual({
      occurrence: 0,
      before: "> 甲 - 乙 1. ",
      after: "",
      line: 4,
    });
  });

  it("answers with the whole paragraph when markers that stay on screen and bold markup that does not would line up only if taken off the wrong lines", () => {
    const source = " * * \n**乙**\n * * 丙";
    expect([
      placeInMarkdown(source, "* *", 0),
      placeInMarkdown(source, "* *", 1),
      placeInMarkdown(source, "* 丙"),
    ]).toEqual([
      { occurrence: 0, before: "", after: " 乙 * * 丙", line: 1, lineEnd: 3 },
      { occurrence: 1, before: "* * 乙 ", after: " 丙", line: 1, lineEnd: 3 },
      { occurrence: 0, before: "* * 乙 * ", after: "", line: 1, lineEnd: 3 },
    ]);
  });

  it("names no line in a file whose lines a lone CR breaks, where the same file broken by LF or CRLF names one", () => {
    const pre = (text: string) => {
      const { container } = render(createElement("pre", null, text));
      const root = container.firstElementChild!;
      return placeSelection(root, root, rangeOver(root, "報價"), "報價", { kind: "pre" });
    };
    expect([
      placeInMarkdown("甲\r\n\r\n報價", "報價"),
      placeInMarkdown("甲\r\r報價", "報價"),
      pre("甲\n報價"),
      pre("甲\r報價"),
    ]).toEqual([
      { occurrence: 0, before: "甲", after: "", line: 3 },
      { occurrence: 0, before: "甲 ", after: "" },
      { occurrence: 0, before: "甲 ", after: "", line: 2 },
      { occurrence: 0, before: "甲 ", after: "" },
    ]);
  });

  it("answers with the whole paragraph when the source holds the passage only inside a link address, the shown passage being split by markup or an escape", () => {
    expect([
      placeInMarkdown("價格 **含稅**報價 見下\n[附件](https://x.test/含稅報價.pdf)", "含稅報價"),
      placeInMarkdown("值為 foo\\_bar，\n見 [說明](https://x.test/foo_bar)", "foo_bar"),
    ]).toEqual([
      { occurrence: 0, before: "價格 ", after: " 見下 附件", line: 1, lineEnd: 2 },
      { occurrence: 0, before: "值為 ", after: "， 見 說明", line: 1, lineEnd: 2 },
    ]);
  });

  it("answers with the whole paragraph when a link address holds the passage once more than the shown text does", () => {
    expect(placeInMarkdown("見 [說明](https://x.test/沿用)\n沿用 條款\n", "沿用")).toEqual({
      occurrence: 0,
      before: "見 說明 ",
      after: " 條款",
      line: 1,
      lineEnd: 2,
    });
  });

  it("places nothing when the excerpt does not start where the selection does", () => {
    const source = "甲乙丙\n丙丁";
    const { root, content } = renderMarkdown(source);
    expect(placeSelection(root, content, rangeOver(root, "乙"), "丙", { kind: "markdown", source })).toEqual({});
  });
});

describe("htmlSourceLines", () => {
  const lines = (raw: string, excerpt: string, around: { before: string; after: string }) =>
    htmlSourceLines(raw).passage(excerpt, around);
  const rows = (last: string) =>
    "<table>\n" +
    "<tr><td>小計 100 元 含稅</td></tr>\n".repeat(4) +
    `<tr><td>${last}</td></tr>\n</table>\n`;

  it("names the line, or the lines, of the one place in the text the source shows whose surrounding text is the text the page reported", () => {
    const image = `<img alt="圖" src="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><text>報價</text><desc>${"A".repeat(500)}</desc></svg>">`;
    expect([
      lines("<h1>報價比較</h1>\n<p>內文</p>\n", "報價比較", { before: "", after: "內文" }),
      lines("<p>甲</p>\n<p>交期\n14 天</p>\n<p>乙</p>\n", "交期 14 天", { before: "甲", after: "乙" }),
      lines("<p>交期\n14 天</p>\n", "14 天", { before: "交期", after: "" }),
      lines(
        "<!doctype html>\n<title>報價比較</title>\n<body>\n<h1><b>報價</b>比較</h1>\n<p>內文</p>\n",
        "報價比較",
        { before: "", after: "內文" },
      ),
      lines(
        "<p>目錄</p>\n<!-- <h1>報價比較</h1><p>內文說明一二三四五六七八九十</p> -->\n<h1><b>報價</b>比較</h1>\n<p>內文說明一二三四五六七八九十</p>\n",
        "報價比較",
        { before: "目錄", after: "內文說明一二三四五六七八九十" },
      ),
      lines("<h2>總計</h2>\n<noscript>小計 100 元</noscript>\n<p><b>小</b>計 100 元</p>\n", "小計", {
        before: "總計",
        after: " 100 元",
      }),
      lines(
        `<html><head>\n<title>報價</title>\n</head><body>\n<p>前言一二三四五六七八九十甲乙</p>\n${image}\n<p>報價</p>\n<p>結語</p>\n</body></html>\n`,
        "報價",
        { before: "前言一二三四五六七八九十甲乙", after: "結語" },
      ),
      lines(
        "<p>甲</p>\n<template><template><p>小計</p></template><p>小計 100 元</p></template>\n<p><b>小</b>計 100 元</p>\n",
        "小計 100 元",
        { before: "甲", after: "" },
      ),
      lines(
        "<p>前言</p>\n<style>p::after{content:'報價'}</style>\n<p>報價</p>\n<script>var s = '報價';</script>\n<p>結語</p>\n",
        "報價",
        { before: "前言", after: "結語" },
      ),
      lines(rows("合計 300 元"), "小計", { before: "小計 100 元 含稅 小計 100 元 含稅", after: " 100 元 含稅 合計 300 元" }),
    ]).toEqual([
      { line: 1 },
      { line: 2, lineEnd: 3 },
      { line: 2 },
      { line: 4 },
      { line: 3 },
      { line: 3 },
      { line: 6 },
      { line: 3 },
      { line: 3 },
      { line: 5 },
    ]);
  });

  it("under an unquoted attribute value holding a quote, as in title=Don't → the text after the tag is the page's text and the selection gets its line", () => {
    expect([
      lines("<p title=Don't>報價</p>\n<p>it's 結語</p>\n", "報價", { before: "", after: "it's 結語" }),
      lines("<p title=Don't>前言</p>\n<p>報價</p>\n<p>it's</p>\n", "報價", { before: "前言", after: "it's" }),
    ]).toEqual([{ line: 1 }, { line: 2 }]);
  });

  it("names the line of a selection whose source writes its characters, or the text around it, as named, decimal or hexadecimal entities", () => {
    expect([
      lines("<p>甲</p>\n<p>A&nbsp;&amp;&nbsp;B&hellip; &copy;&#169;&#xA9;</p>\n<p>乙</p>\n", "A & B… ©©©", {
        before: "甲",
        after: "乙",
      }),
      lines("<p>甲乙丙丁戊己庚辛壬癸子丑小計 100</p>\n<p>甲乙丙丁戊己庚辛壬癸子丑&#x5C0F;計</p>\n", "小計", {
        before: "甲乙丙丁戊己庚辛壬癸子丑小計 100 甲乙丙丁戊己庚辛壬癸子丑",
        after: "",
      }),
      lines("<p>&#23567;計甲乙丙丁戊己庚辛壬癸子丑</p>\n<p>100 小計甲乙丙丁戊己庚辛壬癸子丑</p>\n", "小計", {
        before: "",
        after: "甲乙丙丁戊己庚辛壬癸子丑 100 小計甲乙丙丁戊己庚辛壬癸子丑",
      }),
      lines("<p>甲</p>\n<template><p>小計 100 元</p></template>\n<p>小計&nbsp;100 元</p>\n", "小計\u00a0100 元", {
        before: "甲",
        after: "",
      }),
      lines("<p>甲</p>\n<p>AT&T &zzz; 報價</p>\n", "AT&T &zzz;", { before: "甲", after: " 報價" }),
    ]).toEqual([{ line: 2 }, { line: 2 }, { line: 1 }, { line: 3 }, { line: 2 }]);
  });

  it("names no line when the text the source shows holds the selected text with the reported text around it nowhere, in more than one place, or only where the page reported nothing on a side and the source shows more", () => {
    const sameItems =
      "<ul>\n" +
      "<li>小計 100 元（含稅，不含運費與保險）</li>\n" +
      "<li>小計&nbsp;100 元（含稅，不含運費與保險）</li>\n" +
      "<li>小計 100 元（含稅，不含運費與保險）</li>\n" +
      "</ul>\n";
    expect([
      lines("<p>甲</p>\n<p>小計 100 元</p>\n", "小計", { before: "乙", after: " 100 元" }),
      lines(rows("小計 100 元 含稅"), "小計", {
        before: "小計 100 元 含稅 小計 100 元 含稅",
        after: " 100 元 含稅 小計 100 元 含稅",
      }),
      lines(sameItems, "小計", {
        before: "小計 100 元（含稅，不含運費與保險） ",
        after: "\u00a0100 元（含稅，不含運費與保險） 小計 100 元（含稅，不含運費與保險）",
      }),
      lines("<p>前言</p>\n<p>小計 100</p>\n", "小計", { before: "", after: " 100" }),
      lines("<p>小計</p>\n<p>結語</p>\n", "小計", { before: "", after: "" }),
    ]).toEqual([null, null, null, null, null]);
  });

  it("names no line in a source with a comment, tag or script that never closes, or whose lines a lone CR breaks, where the closed source names one", () => {
    expect([
      lines("<p>報價</p>\n<!-- 舊版 -->\n", "報價", { before: "", after: "" }),
      lines("<p>報價</p>\n<!-- 舊版\n", "報價", { before: "", after: "" }),
      lines('<p>報價</p>\n<p class="x', "報價", { before: "", after: "" }),
      lines("<p>報價</p>\n<script>\n", "報價", { before: "", after: "" }),
      lines("<p>甲</p>\r\n<p>報價</p>\r\n", "報價", { before: "甲", after: "" }),
      lines("<p>甲</p>\r<p>報價</p>\r", "報價", { before: "甲", after: "" }),
    ]).toEqual([{ line: 1 }, null, null, null, { line: 2 }, null]);
  });

  it("under exactly one start tag outside comments, script, template and noscript whose data-oc-anchor, entities and quoting read as the browser reads them, is the id → the line that tag starts on; under none, two, or a copy only in a comment, script, template, noscript or another attribute → no line", () => {
    const raw =
      "<!doctype html>\n" +
      '<p data-oc-anchor="intro">前言</p>\n' +
      '<!-- <div data-oc-anchor="ac-1"> -->\n' +
      "<script>var t = '<div data-oc-anchor=\"ac-1\">';</script>\n" +
      '<template><div data-oc-anchor="ac-1"></div></template>\n' +
      '<section class="ac"\n' +
      '  data-oc-anchor="ac&#45;1" data-oc-anchor-label="AC-1">AC-1</section>\n' +
      '<div data-oc-anchor="dup">a</div>\n' +
      "<div data-oc-anchor='dup'>b</div>\n" +
      "<div DATA-OC-ANCHOR=upper>c</div>\n" +
      "<div title='data-oc-anchor=\"t\"'>d</div>\n" +
      '<noscript><div data-oc-anchor="ns">e</div></noscript>\n' +
      '<img alt="x" data-oc-anchor="big" src=data:image/png;base64,' + "A".repeat(1_000_000) + ">\n";
    const anchor = htmlSourceLines(raw).anchor;
    expect(
      ["intro", "ac-1", "ac&#45;1", "dup", "upper", "t", "ns", "big", "missing"].map((id) => anchor(id)),
    ).toEqual([2, 6, null, null, 10, null, null, 13, null]);
  });

  it("under an unquoted attribute value holding a quote, as in title=Don't → the tags after it read as the browser reads them: the one tag with the id → its line; two tags with the id → no line", () => {
    const single = "<span title=Don't>x</span>\n" + '<div data-oc-anchor="a">A</div>\n' + "<p>it's</p>\n";
    const twice = single + '<div data-oc-anchor="a">B</div>\n';
    expect([htmlSourceLines(single).anchor("a"), htmlSourceLines(twice).anchor("a")]).toEqual([2, null]);
  });

  it("under one tag with the id in the scan where the browser's parser finds none or two (a copy inside a head the browser closes early, a copy only as textarea text, a copy inside noscript) → no line", () => {
    const head =
      "<head>\n" +
      '<div data-oc-anchor="a">A</div>\n' +
      "</head>\n" +
      "<body>\n" +
      '<div data-oc-anchor="a">B</div>\n' +
      "</body>\n";
    const textarea = '<textarea><div data-oc-anchor="a"></textarea>\n<p>本文</p>\n';
    const noscript = '<p>前言</p>\n<noscript><div data-oc-anchor="a">x</div></noscript>\n<div data-oc-anchor="a">y</div>\n';
    expect([head, textarea, noscript].map((raw) => htmlSourceLines(raw).anchor("a"))).toEqual([null, null, null]);
  });

  it("under a source with a comment that never closes, or whose lines a lone CR breaks → no line for a place, where the closed source names one", () => {
    const anchor = (raw: string) => htmlSourceLines(raw).anchor("ac-1");
    expect([
      anchor('<p>甲</p>\r\n<p data-oc-anchor="ac-1">乙</p>\r\n'),
      anchor('<p>甲</p>\r<p data-oc-anchor="ac-1">乙</p>\r'),
      anchor('<p data-oc-anchor="ac-1">乙</p>\n<!-- 舊版\n'),
    ]).toEqual([2, null, null]);
  });
});

describe("contextEnds", () => {
  it("collapses whitespace and keeps the 41 characters nearest the passage on each side", () => {
    expect([
      contextEnds("  甲\n 乙 ", " 丙 \n丁  "),
      contextEnds(`${"a".repeat(10)}${"b".repeat(41)}`, `${"c".repeat(41)}${"d".repeat(10)}`),
    ]).toEqual([
      { before: "甲 乙 ", after: " 丙 丁" },
      { before: "b".repeat(41), after: "c".repeat(41) },
    ]);
  });
});
