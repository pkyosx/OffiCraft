// The station's console opened on the static host's origin: what the real
// worker (public/sw.js) answers a navigation and that page's requests with.
import { expect, it } from "vitest";
import { bodyOf, loadWorker, SHELL_BASE, SHELL_ORIGIN, type Harness } from "../test/channelWorker";

const STATION = "https://office.example.com";
const CONTRACT = '<meta name="oc-console-shell-contract" content="1" />';
const STATION_PAGE = `<html><head>${CONTRACT}<script>paint()</script><link rel="icon" type="image/svg+xml" href="/logo.svg?v=1" /></head></html>`;

async function navigate(sw: Harness, query = "") {
  const r = await sw.request(`${SHELL_ORIGIN}${SHELL_BASE}${query}`, {}, { mode: "navigate", destination: "document" });
  if (r === "browser") throw new Error("the worker left the navigation to the browser");
  return { text: await r.text(), policy: r.headers.get("Content-Security-Policy") };
}

async function joinedTo(html: string, status = 200) {
  const sw = loadWorker({ shellStation: STATION });
  await sw.request(`${SHELL_ORIGIN}/api/warm-up`);
  sw.programs[0].api.fetch.mockImplementation(async () => ({ status, statusText: "", headers: [["Content-Type", "text/html"]], body: bodyOf(html) }));
  return sw;
}

it("a joined browser gets the station's page, marked, from the channel; its query is not sent", async () => {
  const sw = await joinedTo(STATION_PAGE);
  const page = await navigate(sw, "?login=one-time-code");
  expect(page.text).toBe(
    `<html><head><meta name="oc-console-shell" content="${SHELL_BASE}" />${CONTRACT}<script>paint()</script><link rel="icon" type="image/svg+xml" href="${SHELL_BASE}logo.svg?v=1" /></head></html>`,
  );
  expect(page.policy).toMatch(/^script-src 'self' 'sha256-[A-Za-z0-9+/]{43}='; connect-src 'self' data: blob:; worker-src 'none';/);
  expect(sw.programs[0].api.fetch.mock.lastCall?.slice(0, 2)).toEqual(["GET", "/"]);
  expect(sw.network.mock.calls).toEqual([]);
});

it.each([
  ["names no contract", "<html><head></head></html>", 200, "the station's version cannot be opened from this page"],
  ["is an error", STATION_PAGE, 500, "the station's console page answered HTTP 500"],
])("a station page that %s is not opened, and the static host's page can say why", async (_what, html, status, why) => {
  const sw = await joinedTo(html, status);
  expect((await navigate(sw)).text).toBe("sent directly");
  expect(sw.network.mock.calls.map(([r]) => (r as Request).url)).toEqual([`${SHELL_ORIGIN}${SHELL_BASE}`]);
  expect(await sw.message({ type: "status" })).toMatchObject({ station_page_error: why });
});

it("before joining, the static host's page is served and the station's files are refused", async () => {
  const sw = loadWorker({ joined: false, shellStation: STATION });
  expect((await navigate(sw)).text).toBe("sent directly");
  expect(await sw.request(`${SHELL_ORIGIN}/assets/index.js`, {}, { destination: "script" })).toMatchObject({ status: 502 });
  expect(sw.network).toHaveBeenCalledTimes(1);
});

it("the page's scripts come from the channel, the shell's own files from the static host", async () => {
  const sw = loadWorker({ shellStation: STATION });
  const script = await sw.request(`${SHELL_ORIGIN}/assets/index.js`, {}, { destination: "script" });
  expect(await (script as Response).text()).toBe("through the channel: /assets/index.js");
  expect(await sw.request(`${SHELL_ORIGIN}${SHELL_BASE}assets/index.js`, {}, { destination: "script" })).toBe("browser");
  expect(await sw.request(`${SHELL_ORIGIN}/assets/worker.js`, {}, { destination: "worker" })).toMatchObject({ status: 502 });
});
