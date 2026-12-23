import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => vi.stubGlobal("__OC_CONSOLE_SHELL__", true));

import { fakeIndexedDb } from "../test/fakeIndexedDb";
import { shellLinkAction } from "./links";
import { loadStation } from "./station";

const STATION = "https://office.example.com";

function link(href: string, attributes: Record<string, string> = {}): HTMLAnchorElement {
  const a = document.createElement("a");
  a.setAttribute("href", href);
  for (const [k, v] of Object.entries(attributes)) a.setAttribute(k, v);
  return a;
}

beforeEach(async () => {
  window.history.replaceState(null, "", "/repo/console/");
  vi.stubGlobal("indexedDB", fakeIndexedDb({ station: STATION }));
  await loadStation();
});

describe("shellLinkAction", () => {
  it.each([
    ["another site", "https://github.com/x", {}, true, "follow"],
    ["a place in this page", "#office", {}, true, "follow"],
    ["a mail address", "mailto:a@example.com", {}, true, "follow"],
    ["a saved copy", `blob:${window.location.origin}/x`, { download: "a.txt" }, true, "follow"],
    ["a fetched file opened as a page", `blob:${window.location.origin}/x`, {}, true, "blocked"],
    ["a stored file", "/api/chat/attachment/att-1?oc_auth=worker", { download: "a.txt" }, true, "download"],
    ["a stored file in a new tab", "/api/chat/attachment/att-1?oc_auth=worker", { download: "a.txt" }, false, "download"],
    ["an attachment the console previews", "/api/chat/attachment/att-1", { "data-attachment-link": "" }, false, "handled"],
    ["a comparison", "/diff?before=a&after=b", { "data-diff-link": "" }, true, "handled"],
    ["a comparison in a new tab", "/diff?before=a&after=b", { "data-diff-link": "" }, false, "blocked"],
    ["an in-app address", "/#office/member/m-1", {}, true, "hash"],
    ["an in-app address of the station", `${STATION}/#tasks/T-1`, {}, false, "hash"],
    ["the station itself", STATION, {}, true, "blocked"],
    ["the station's name with a trailing dot", "https://office.example.com./", {}, true, "blocked"],
    ["something else on another port of the station's host", "https://office.example.com:8443/x", {}, true, "follow"],
    ["a host whose name only starts like the station's", "https://office.example.com.evil.example/", {}, true, "follow"],
    ["a mail address at the station", "mailto:owner@office.example.com", {}, true, "follow"],
    ["the station over http", STATION.replace("https:", "http:"), {}, true, "blocked"],
    ["a share link of the station", `${STATION}/api/chat/attachment/att-1?sig=s`, {}, true, "blocked"],
    ["an API path", "/api/tasks", {}, true, "blocked"],
  ] as const)("%s", (_what, href, attributes, plain, action) => {
    expect(shellLinkAction(link(href, attributes), plain)).toBe(action);
  });
});
