// Once the encrypted channel's worker carries this browser's requests, the
// page writes no owner credential into any URL: a download the browser sends
// past the worker (a modifier click, "Save link as") must carry none.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { AttachmentStrip } from "../components/AttachmentStrip";
import { setCredentialViaWorker } from "./channelCredential";
import { startChannelGuard } from "./browserChannel";
import { fakeIndexedDb } from "../test/fakeIndexedDb";

function urlsOnPage() {
  return [...document.body.querySelectorAll("[href], [src]")].map((el) => el.getAttribute("href") ?? el.getAttribute("src"));
}

function renderStrip() {
  return render(
    <I18nProvider>
      <AttachmentStrip
        attachments={[
          { id: "i1", url: "/api/chat/attachment/i1", filename: "shot.png", mime: "image/png", isImage: true },
          { id: "a1", url: "/api/chat/attachment/a1", filename: "notes.md", mime: "text/markdown", isImage: false },
        ]}
        className="chat__msg-attachments"
        imageClassName="chat__msg-image"
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  localStorage.setItem("oc_token", "owner-token");
  vi.stubGlobal("fetch", vi.fn(async () => new Response("# notes", { headers: { "Content-Type": "text/markdown" } })));
});
afterEach(() => {
  setCredentialViaWorker(false);
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("attachment URLs on the page", () => {
  it("joined: the image and the preview's download link ask the worker for the credential", async () => {
    setCredentialViaWorker(true);
    const utils = renderStrip();
    fireEvent.click(utils.getByTitle("notes.md"));
    await waitFor(() => document.body.querySelector("a.md-preview__download"));
    expect(urlsOnPage()).toEqual([
      "/api/chat/attachment/i1?oc_auth=worker",
      // The share link ("open in a new tab") carries its own signature, never the owner credential.
      "http://localhost:3000/api/chat/attachment/a1?sig=mock-share-sig",
      "/api/chat/attachment/a1?oc_auth=worker",
    ]);
  });

  it("not joined: the credential rides in the URL as before", async () => {
    const utils = renderStrip();
    fireEvent.click(utils.getByTitle("notes.md"));
    await waitFor(() => document.body.querySelector("a.md-preview__download"));
    expect(urlsOnPage()).toEqual([
      "/api/chat/attachment/i1?token=owner-token",
      // The share link ("open in a new tab") carries its own signature, never the owner credential.
      "http://localhost:3000/api/chat/attachment/a1?sig=mock-share-sig",
      "/api/chat/attachment/a1?token=owner-token",
    ]);
  });
});

describe("attachment URLs after another tab joins", () => {
  let fromWorker: ((e: MessageEvent) => void) | undefined;

  async function tabListening(controlled: boolean) {
    vi.stubGlobal("indexedDB", fakeIndexedDb());
    Object.defineProperty(navigator, "serviceWorker", {
      configurable: true,
      value: {
        controller: controlled ? { postMessage: () => undefined } : null,
        register: async () => undefined,
        addEventListener: (type: string, fn: (e: MessageEvent) => void) => {
          if (type === "message") fromWorker = fn;
        },
      },
    });
    // The page listens once per load; later calls keep the first listener.
    await startChannelGuard();
  }

  it("a tab the worker controls draws them asking the worker for the credential", async () => {
    await tabListening(true);
    fromWorker?.(new MessageEvent("message", { data: { type: "channel-joined" } }));
    renderStrip();
    expect(urlsOnPage()).toEqual(["/api/chat/attachment/i1?oc_auth=worker"]);
  });

  it("a tab the worker does not control keeps the credential in the URL: its requests still go direct", async () => {
    await tabListening(false);
    fromWorker?.(new MessageEvent("message", { data: { type: "channel-joined" } }));
    renderStrip();
    expect(urlsOnPage()).toEqual(["/api/chat/attachment/i1?token=owner-token"]);
  });
});
