// The page that replaces the console (this browser's channel key was refused,
// the worker does not carry the page, the join page) mounts the same display
// providers as the console. With a sign-in still held, none of them may send
// it: those requests would leave unencrypted.

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, screen, waitFor } from "@testing-library/react";
import type { ChannelGuardResult } from "./channel/browserChannel";

const guard = vi.hoisted(() => ({ result: { kind: "ok" } as ChannelGuardResult }));

const sent: { url: string; auth: string | null }[] = [];

// The first import of the console's modules transforms them all (seconds, more
// under load); every boot after reuses that. Paid here, under the hook's own
// timeout, not inside the first case's.
beforeAll(async () => {
  await Promise.all([
    import("./AuthGate"),
    import("./components/ChannelBlockedPage"),
    import("./components/DiffPage"),
    import("./api/http"),
  ]);
}, 60_000);

beforeEach(() => {
  sent.length = 0;
  localStorage.setItem("oc_token", "owner-token");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : new Request(new URL(String(input), "http://localhost"), init);
      sent.push({ url: req.url, auth: req.headers.get("Authorization") });
      return new Response(JSON.stringify({}), { status: 200, headers: { "Content-Type": "application/json" } });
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
    return { ...real, startChannelGuard: async () => guard.result, installAutoJoin: () => undefined };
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
