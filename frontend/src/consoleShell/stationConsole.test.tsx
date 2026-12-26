// The station's own console, opened by the shell's worker on the static host:
// each place where it must not take the page's origin for its station.
import "../test/shellMarks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";

vi.mock("../api", async (importOriginal) => ({ ...(await importOriginal<typeof import("../api")>()), USE_MOCK: false }));

import { api } from "../api";
import { TOKEN_KEY } from "../api/auth";
import { authedAttachmentUrl, httpApi } from "../api/http";
import { joinReadiness, registerServiceWorker, stationSaysChannelOnly } from "../channel/browserChannel";
import { credentialRoute, setCredentialRoute } from "../channel/channelCredential";
import { idb } from "../channel/channelDb";
import { ContentView } from "../components/ContentView";
import { LoginPage } from "../components/LoginPage";
import { Markdown } from "../components/Markdown";
import { MarkdownPreviewOverlay } from "../components/MarkdownPreviewOverlay";
import { ProfileDropdown } from "../components/ProfileDropdown";
import { WebhooksCard } from "../components/WebhooksCard";
import { AttachmentOpenerContext } from "../hooks/useAttachmentOpener";
import { DiffOpenerContext } from "../hooks/useDiffOpener";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { diffShareLinkUrl } from "../lib/shareLink";
import { fakeIndexedDb } from "../test/fakeIndexedDb";

const STATION = "https://office.example.com";
const routeWhenLoaded = credentialRoute();
let fetched: string[];

beforeEach(async () => {
  fetched = [];
  vi.stubGlobal("indexedDB", fakeIndexedDb({ station: STATION }));
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL) => {
    fetched.push(String(url instanceof Request ? url.url : url));
    return new Response("{}");
  }));
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  setCredentialRoute("none");
  delete (navigator as unknown as Record<string, unknown>).serviceWorker;
});

const show = (node: React.ReactNode) => render(<I18nProvider>{node}</I18nProvider>);

it("keeps the sign-in under a name no other site on this origin uses", () => {
  expect(TOKEN_KEY).toBe(`officraft-console.token ${STATION}`);
});

it("sends no credential before the worker is known to carry it", () => {
  expect(routeWhenLoaded).toBe("none");
});

it("keeps its database under a name of this station, as its worker does", async () => {
  const open = vi.fn(fakeIndexedDb().open);
  vi.stubGlobal("indexedDB", { open });
  await idb("readonly", (s) => s.get("browser"));
  expect(open.mock.calls).toEqual([[`officraft-console ${STATION}`, 1]]);
});

it("asks whether joining is possible through the worker, not at the station's address", async () => {
  await joinReadiness();
  expect(fetched).toEqual(["/api/auth/status"]);
});

it("knows that only the channel is accepted without asking the static host for a page", async () => {
  expect(await stationSaysChannelOnly()).toBe(true);
  expect(fetched).toEqual([]);
});

it("uses the shell's worker and registers none of its own", async () => {
  const ours = { scope: "/repo/" };
  const register = vi.fn();
  Object.defineProperty(navigator, "serviceWorker", { configurable: true, value: { register, getRegistration: async () => ours } });
  expect(await registerServiceWorker()).toBe(ours);
  expect(register).not.toHaveBeenCalled();
});

it("checks a lost event stream without putting the token in the address", async () => {
  vi.useFakeTimers();
  const streams: { readyState: number; onerror?: () => void }[] = [];
  vi.stubGlobal("EventSource", class {
    readyState = 0;
    constructor() {
      streams.push(this);
    }
    addEventListener() {}
    close() {}
  });
  localStorage.setItem(TOKEN_KEY, "owner-token");
  setCredentialRoute("worker");
  const stop = httpApi.subscribeEvents(() => undefined);
  streams[0].readyState = 2;
  streams[0].onerror?.();
  await vi.advanceTimersByTimeAsync(60_000);
  stop();
  expect(new Set(fetched)).toEqual(new Set(["/api/events?oc_auth=worker"]));
});

it("a comparison's share link names the station, for people outside this page", async () => {
  vi.spyOn(api, "getDiffShareLink").mockResolvedValue("/diff?before=a&after=b&sig=s");
  expect(await diffShareLinkUrl({ before: "a", after: "b" })).toBe(`${STATION}/diff?before=a&after=b&sig=s`);
});

it.each([
  { platform: "generic", copy: zh.mp.webhook.copy, shown: /^office\.example\.com\/in\?t=•+$/, copied: "/in?t=token-0123456789" },
  { platform: "mcp_oauth", copy: zh.mp.webhook.copyUrl, shown: /^office\.example\.com\/mcp\/m-1\/ci$/, copied: "/mcp/m-1/ci" },
] as const)("a webhook's address names the station ($platform)", async ({ platform, copy, shown, copied }) => {
  vi.spyOn(api, "listWebhooks").mockResolvedValue([{
    endpointId: "ci", purpose: "", status: "enabled", createdTs: 0, token: "token-0123456789", platform,
    hasSigningSecret: false, lastReceivedTs: 0, deliveredCount: 0, droppedCount: 0, lastDropReason: "", connections: [],
  }]);
  const writeText = vi.fn(async () => undefined);
  vi.stubGlobal("navigator", Object.assign(Object.create(navigator), { clipboard: { writeText } }));
  const view = show(<WebhooksCard memberId="m-1" />);
  fireEvent.click(view.getByTestId("mp-webhook-toggle"));
  fireEvent.click(await view.findByRole("button", { name: copy }));
  expect(view.container.querySelector(".mp-webhook__url")?.textContent).toMatch(shown);
  await waitFor(() => expect(writeText.mock.calls).toEqual([[`${STATION}${copied}`]]));
});

it.each(["html", "pdf"] as const)("does not frame %s, which the page's policy refuses", (kind) => {
  const view = show(<ContentView kind={kind} text="<p>x</p>" shareHref={`${STATION}/f?sig=s`} />);
  expect(view.container.textContent).toBe(zh.consoleShell.noFramePreview);
  expect(view.container.querySelector("iframe")).toBeNull();
});

it("plays a video from this page's own origin, where the worker carries it", () => {
  const view = show(<ContentView kind="video" text={null} shareHref={`${STATION}/api/chat/attachment/att-1?sig=s`} />);
  expect(view.container.querySelector("video")?.getAttribute("src")).toBe("/api/chat/attachment/att-1?sig=s");
});

describe("a document naming the station's full address", () => {
  const ID = "att-0123456789ab";
  const diff = "/diff?before=att-0123456789ab&after=att-ba9876543210&sig=s";
  const draw = (source: string) => {
    setCredentialRoute("worker");
    const opened = { attachment: vi.fn(() => () => undefined), diff: vi.fn() };
    const view = show(
      <AttachmentOpenerContext.Provider value={opened.attachment}>
        <DiffOpenerContext.Provider value={opened.diff}>
          <Markdown source={source} resolveImageSrc={authedAttachmentUrl} />
        </DiffOpenerContext.Provider>
      </AttachmentOpenerContext.Provider>,
    );
    return { opened, view };
  };

  it("asks for the station's picture through the worker, and for another site's where it is", () => {
    const { view } = draw(`![a](${STATION}/api/chat/attachment/${ID}?sig=s)\n\n![b](https://pictures.example.org/b.png?x=1)`);
    expect([...view.container.querySelectorAll("img")].map((img) => img.getAttribute("src"))).toEqual([
      `/api/chat/attachment/${ID}?sig=s&oc_auth=worker`,
      "https://pictures.example.org/b.png?x=1",
    ]);
  });

  it.each([
    ["written", (url: string) => `[file.md](${url})`],
    ["bare", (url: string) => url],
  ])("opens a %s link to a stored file and to a comparison in place", (_what, written) => {
    const file = draw(written(`${STATION}/api/chat/attachment/${ID}?sig=s`));
    fireEvent.click(file.view.getByRole("link"));
    expect(file.opened.attachment.mock.calls).toEqual([[expect.objectContaining({ attachmentId: ID, url: `/api/chat/attachment/${ID}` })]]);
    cleanup();
    const comparison = draw(written(STATION + diff));
    fireEvent.click(comparison.view.getByRole("link"));
    expect(comparison.opened.diff.mock.calls).toEqual([[{ before: ID, after: "att-ba9876543210", sig: "s" }]]);
    // Copied out of the page, the link still names the station.
    expect(comparison.view.getByRole("link").getAttribute("href")).toBe(STATION + diff);
  });
});

it("offers no new tab at the station's address for a file", async () => {
  vi.spyOn(api, "getChatAttachmentShareLink").mockResolvedValue("/api/chat/attachment/att-1?sig=s");
  const binary = show(<ContentView kind="binary" text={null} shareHref={`${STATION}/f?sig=s`} newTabLink />);
  expect(binary.container.querySelector("a")).toBeNull();
  show(<MarkdownPreviewOverlay title="a.txt" url="/api/chat/attachment/att-1" attachmentId="att-1" mime="text/plain" onClose={() => undefined} />);
  await act(async () => undefined);
  await act(async () => undefined);
  expect(document.querySelector(".md-preview__download")).not.toBeNull();
  expect(document.querySelector(".md-preview__new-tab")).toBeNull();
});

it("has no passkeys entry in the menu and no passkey hint on the sign-in page: they belong to the station's address", () => {
  const menu = show(<ProfileDropdown open onClose={() => undefined} userName="Owner" setOwnerName={() => undefined} ownerAvatarUrl="" uploadOwnerAvatar={async () => undefined} removeOwnerAvatar={async () => undefined} />);
  fireEvent.click(menu.getByRole("button", { name: zh.profile.accountSecurity }));
  expect(menu.getByTestId("profile-channel-row")).toBeTruthy();
  expect(menu.queryByText(zh.profile.passkeys)).toBeNull();
  cleanup();
  vi.stubGlobal("location", { ...window.location, hostname: "127.0.0.1" });
  const signIn = show(<LoginPage onSuccess={() => undefined} />);
  expect(signIn.getByLabelText("密碼")).toBeTruthy();
  expect(signIn.container.textContent).not.toContain("localhost");
});
