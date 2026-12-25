import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __injectMockReplyCard, __resetMock, __setMockExternalBaseUrl, mockApi } from "../api/mock";
import { openStationOn } from "../test/stationAddress";
import { reportThisAddress } from "./publicAddressReport";
import { getChatDraft, replyCardExternalNoteDraftKey, resetChatDrafts, saveChatDraftText } from "./chatDraftStore";
import { NoPublicAddressError, turnReplyCardBack, turnReplyCardExternal } from "./turnReplyCardExternal";

const ID = "rc-aaaaaaaaaaaa";
const inject = (status: "waiting" | "answered" = "waiting") =>
  __injectMockReplyCard({
    id: ID,
    from: "mira",
    kind: "decision",
    summary: "要不要保留欄位？",
    body: "",
    options: [{ text: "保留", aiPick: false }],
    selectMode: "single",
    status,
    attachments: [],
    createdTs: 1,
    answeredTs: status === "answered" ? 2 : null,
    chatMessageId: "msg-1",
    answer: null,
  });

beforeEach(() => {
  __resetMock();
  resetChatDrafts();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("reportThisAddress", () => {
  it("reports on every load, so going back to a public address corrects the one opened in between", async () => {
    const put = vi.spyOn(mockApi, "putExternalBaseUrl");
    for (const origin of ["https://studio.example", "https://mac.tail1.ts.net", "https://studio.example"]) {
      openStationOn(origin);
      await reportThisAddress();
    }
    expect(put.mock.calls).toEqual([
      ["https://studio.example"],
      ["https://mac.tail1.ts.net"],
      ["https://studio.example"],
    ]);
    inject();
    expect((await turnReplyCardExternal(ID)).link).toMatch(/^https:\/\/studio\.example\/ask#/);
  });

  it("reports again when the same address is loaded again", async () => {
    const put = vi.spyOn(mockApi, "putExternalBaseUrl");
    openStationOn("https://studio.example");
    await reportThisAddress();
    await reportThisAddress();
    expect(put.mock.calls).toEqual([["https://studio.example"], ["https://studio.example"]]);
  });

  it("reports nothing on this computer's own address", async () => {
    const put = vi.spyOn(mockApi, "putExternalBaseUrl");
    openStationOn("http://localhost:7755");
    await reportThisAddress();
    expect(put).not.toHaveBeenCalled();
  });

  it("a report that fails does not break the page", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    openStationOn("https://one.example");
    vi.spyOn(mockApi, "putExternalBaseUrl").mockRejectedValueOnce(new Error("offline"));
    await expect(reportThisAddress()).resolves.toBeUndefined();
  });
});

describe("turnReplyCardExternal", () => {
  it("answers with the link, and the card is external with no note yet", async () => {
    inject();
    const receipt = await turnReplyCardExternal(ID);
    expect(receipt.id).toBe(ID);
    expect(receipt.link).toMatch(/^https:\/\/officraft\.example\.com\/ask#rc-aaaaaaaaaaaa\.\w+$/);
    expect((await mockApi.getReplyCard(ID)).external).toMatchObject({
      externalNote: "",
      link: receipt.link,
    });
  });

  it("a card taken back and handed out again has the same link", async () => {
    inject();
    const first = await turnReplyCardExternal(ID);
    await mockApi.turnBackExternalReplyCard(ID);
    expect((await turnReplyCardExternal(ID)).link).toBe(first.link);
  });

  it("a card taken back after it was answered no longer has the answer", async () => {
    inject();
    const { link } = await mockApi.makeReplyCardExternal(ID, { externalNote: "請 Amy 回覆" });
    const token = link!.split("#")[1];
    await mockApi.answerExternalCard(token, { text: "好" });
    await mockApi.turnBackExternalReplyCard(ID);
    await expect(mockApi.getExternalCard(token)).rejects.toMatchObject({ status: 404 });
    await turnReplyCardExternal(ID);
    expect(await mockApi.getExternalCard(token)).toMatchObject({ state: "open", externalAnswer: null });
    expect((await mockApi.getReplyCard(ID)).external).toMatchObject({ externalNote: "", answeredTs: null });
  });

  it("a settled card cannot be taken back", async () => {
    inject();
    const { link } = await turnReplyCardExternal(ID);
    await mockApi.answerExternalCard(link!.split("#")[1], { text: "好" });
    await mockApi.confirmExternalAnswer(ID);
    await expect(mockApi.turnBackExternalReplyCard(ID)).rejects.toMatchObject({ status: 409 });
  });

  it("a station with no public address yet: named on this computer's own address, reported and retried on a public one", async () => {
    inject();
    __setMockExternalBaseUrl(null);
    openStationOn("http://localhost:7755");
    await expect(turnReplyCardExternal(ID)).rejects.toBeInstanceOf(NoPublicAddressError);
    openStationOn("https://station.example");
    expect((await turnReplyCardExternal(ID)).link).toMatch(/^https:\/\/station\.example\/ask#/);
  });

  it("a card somebody else handled is an ordinary 409, not a missing address", async () => {
    inject("answered");
    openStationOn("http://localhost:7755");
    await expect(turnReplyCardExternal(ID)).rejects.toMatchObject({ status: 409 });
  });
});

it("a card taken back leaves no unsaved note behind; one that could not be keeps it", async () => {
  __setMockExternalBaseUrl("https://station.example");
  inject();
  await turnReplyCardExternal(ID);
  const unsaved = () => getChatDraft(replyCardExternalNoteDraftKey(ID))?.text;
  saveChatDraftText(replyCardExternalNoteDraftKey(ID), "寫到一半");
  const card = await mockApi.getReplyCard(ID);
  vi.spyOn(mockApi, "turnBackExternalReplyCard").mockRejectedValueOnce(new TypeError("offline"));
  await expect(turnReplyCardBack(card)).rejects.toThrow("offline");
  expect(unsaved()).toBe("寫到一半");
  await turnReplyCardBack(card);
  expect(unsaved()).toBeUndefined();
});
