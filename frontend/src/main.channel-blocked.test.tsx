// The page that replaces the console (this browser's channel key was refused,
// the worker does not carry the page, the join page) mounts the same display
// providers as the console. With a sign-in still held, none of them may send
// it: those requests would leave unencrypted.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import type { ChannelGuardResult } from "./channel/browserChannel";

const guard = vi.hoisted(() => ({ result: { kind: "ok" } as ChannelGuardResult, starts: 0 }));

const sent: { url: string; auth: string | null }[] = [];

const DIFF_PAIR = {
  before: { address: "att-0123456789ab", text: "left side line\n", label: "a.txt", gone: false },
  after: { address: "att-ba9876543210", text: "right side line\n", label: "b.txt", gone: false },
};
const EXTERNAL_CARD = {
  state: "open",
  kind: "decision",
  from_name: "Mira",
  summary: "Keep the column?",
  body: "",
  options: [{ text: "Keep", ai_pick: true }],
  select_mode: "single",
  attachments: [],
  text_max_chars: 2000,
};
const AUTH_STATUS = { password_set: true, display_language: "zh" };
const DIFF_QUERY = "before=att-0123456789ab&after=att-ba9876543210";

// The first import of the console's modules transforms them all (seconds, more
// under load); every boot after reuses that. Paid here, under the hook's own
// timeout, not inside the first case's.
beforeAll(async () => {
  await Promise.all([
    import("./AuthGate"),
    import("./components/ChannelBlockedPage"),
    import("./components/DiffPage"),
    import("./components/ExternalAskPage"),
    import("./api/http"),
  ]);
}, 60_000);

beforeEach(() => {
  sent.length = 0;
  guard.starts = 0;
  localStorage.setItem("oc_token", "owner-token");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
      sent.push({ url: req.url, auth: req.headers.get("Authorization") });
      const path = new URL(req.url).pathname;
      const body = path === "/api/diff" ? DIFF_PAIR : path.startsWith("/api/external-cards/") ? EXTERNAL_CARD : AUTH_STATUS;
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  vi.stubGlobal(
    "EventSource",
    class {
      constructor(url: string) {
        sent.push({ url, auth: null });
      }
      addEventListener() {}
      close() {}
    },
  );
});

afterEach(() => {
  document.body.innerHTML = "";
  document.querySelectorAll('meta[name="referrer"]').forEach((m) => m.remove());
  window.history.replaceState({}, "", "/");
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function boot() {
  document.body.innerHTML = '<div id="root"></div>';
  vi.resetModules();
  vi.doMock("./api", async (importOriginal) => {
    const real = await importOriginal<typeof import("./api")>();
    const { httpApi } = await import("./api/http");
    return { ...real, USE_MOCK: false, api: httpApi };
  });
  vi.doMock("./channel/browserChannel", async (importOriginal) => {
    const real = await importOriginal<typeof import("./channel/browserChannel")>();
    return {
      ...real,
      startChannelGuard: async () => {
        guard.starts += 1;
        return guard.result;
      },
      installAutoJoin: () => undefined,
    };
  });
  await act(async () => {
    await import("./main");
  });
}

const credentialed = () => sent.filter((r) => r.auth !== null || /[?&](token|oc_auth)=/.test(r.url));

describe("the page that replaces the console sends no credential", () => {
  it.each<Extract<ChannelGuardResult, { kind: "blocked" }>>([
    { kind: "blocked", reason: "key-removed", detail: "the station refused this browser's key" },
    { kind: "blocked", reason: "no-control", detail: "" },
    { kind: "blocked", reason: "enforce-not-joined", detail: "" },
  ])("$reason", async (result) => {
    guard.result = result;
    await boot();
    await waitFor(() => expect(screen.queryByTestId(result.reason === "enforce-not-joined" ? "channel-join" : "channel-blocked")).toBeTruthy());
    // A new sign-in on that page (the password join brings one) changes nothing either.
    window.dispatchEvent(new Event("oc-auth-login"));
    await new Promise((r) => setTimeout(r, 20));
    expect(credentialed()).toEqual([]);
  });
});

// A signed comparison link needs no sign-in, and the station answers its read
// directly in enforce mode: a browser that has not joined shows the comparison,
// not the join page. A browser that has joined keeps the guard's verdict.
describe("a signed comparison link on a station that only accepts the channel", () => {
  const diffReads = () => sent.filter((r) => new URL(r.url, "http://localhost").pathname === "/api/diff");

  it("shows the comparison in a browser that has not joined, read with the signature and no credential", async () => {
    guard.result = { kind: "blocked", reason: "enforce-not-joined", detail: "" };
    window.history.replaceState({}, "", `/diff?${DIFF_QUERY}&sig=server-minted`);
    await boot();
    await waitFor(() => expect(document.body.textContent).toContain("right side line"));
    expect(screen.queryByTestId("channel-join")).toBeNull();
    expect(diffReads().length).toBeGreaterThan(0);
    for (const r of diffReads()) expect(new URL(r.url).searchParams.get("sig")).toBe("server-minted");
    window.dispatchEvent(new Event("oc-auth-login"));
    await new Promise((r) => setTimeout(r, 20));
    expect(credentialed()).toEqual([]);
  });

  it("keeps the join page for a comparison link without a signature", async () => {
    guard.result = { kind: "blocked", reason: "enforce-not-joined", detail: "" };
    window.history.replaceState({}, "", `/diff?${DIFF_QUERY}`);
    await boot();
    await waitFor(() => expect(screen.queryByTestId("channel-join")).toBeTruthy());
    expect(diffReads()).toEqual([]);
  });

  it("keeps the refusal page in a joined browser whose channel is broken", async () => {
    guard.result = { kind: "blocked", reason: "key-removed", detail: "the station refused this browser's key" };
    window.history.replaceState({}, "", `/diff?${DIFF_QUERY}&sig=server-minted`);
    await boot();
    await waitFor(() => expect(screen.queryByTestId("channel-blocked")).toBeTruthy());
    expect(diffReads()).toEqual([]);
  });

  it("shows the comparison in a joined browser the channel carries, as before", async () => {
    guard.result = { kind: "ok" };
    window.history.replaceState({}, "", `/diff?${DIFF_QUERY}&sig=server-minted`);
    await boot();
    await waitFor(() => expect(document.body.textContent).toContain("right side line"));
    expect(diffReads().length).toBeGreaterThan(0);
    expect(diffReads().map((r) => r.auth)).toEqual(diffReads().map(() => null));
  });
});

// The external answer page is opened by someone with no account, on a station
// that may accept nothing but the channel from everyone else.
describe("an external reply card's link", () => {
  it("shows the question with only the link's token, in the station's language, in a browser that holds a sign-in and has not joined", async () => {
    guard.result = { kind: "blocked", reason: "enforce-not-joined", detail: "" };
    localStorage.setItem("oc.language", "en");
    window.history.replaceState({}, "", "/ask#card-token");
    await boot();
    await waitFor(() => expect(screen.getByTestId("ask-card").textContent).toContain("Keep the column?"));
    await new Promise((r) => setTimeout(r, 20));
    // The card's one read, which StrictMode doubles here, and the station's language.
    expect(new Set(sent.map((r) => `${new URL(r.url).pathname} ${r.auth}`))).toEqual(
      new Set(["/api/auth/status null", "/api/external-cards/card-token null"]),
    );
    expect(guard.starts, "no channel, no service worker").toBe(0);
    expect(document.querySelector('meta[name="referrer"]')?.getAttribute("content")).toBe("no-referrer");
    expect(screen.getByText("打造你自己的 AI 辦公室")).toBeTruthy();
  });
});
