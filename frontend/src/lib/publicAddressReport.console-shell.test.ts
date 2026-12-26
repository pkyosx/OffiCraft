import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { api } from "../api";
import { __injectMockReplyCard, __setMockExternalBaseUrl } from "../api/mock";
import { reportThisAddress } from "./publicAddressReport";
import { turnReplyCardExternal } from "./turnReplyCardExternal";

vi.mock("../consoleShell/station", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../consoleShell/station")>()),
  stationPublicOrigin: () => "https://office.example.com",
}));

beforeEach(() => {
  vi.stubGlobal("location", new URL("https://pkyosx.github.io/OffiCraft/#replies"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("a console opened from a static host reports its station's address, not the page's", async () => {
  const put = vi.spyOn(api, "putExternalBaseUrl").mockResolvedValue();
  await reportThisAddress();
  expect(put.mock.calls).toEqual([["https://office.example.com"]]);
});

it("a station that has lost its address gets its own again, not the page's, when a card is handed out", async () => {
  const id = "rc-aaaaaaaaaaaa";
  __injectMockReplyCard({
    id,
    from: "mira",
    kind: "decision",
    summary: "要不要保留欄位？",
    body: "",
    options: [{ text: "保留", aiPick: false }],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: 1,
    answeredTs: null,
    chatMessageId: "msg-1",
    answer: null,
  });
  __setMockExternalBaseUrl(null);
  const { link } = await turnReplyCardExternal(id, { waitingFor: "Bo", allowAttachments: false });
  expect(link).toMatch(/^https:\/\/office\.example\.com\/ask#/);
});
