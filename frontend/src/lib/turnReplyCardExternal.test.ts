import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __injectMockReplyCard, __resetMock, __setMockExternalBaseUrl, mockApi } from "../api/mock";
import { openStationOn } from "../test/stationAddress";
import { reportThisAddressOnce } from "./publicAddressReport";
import { NoPublicAddressError, turnReplyCardExternal } from "./turnReplyCardExternal";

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
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("reportThisAddressOnce", () => {
  it("reports a public https address once, and again when the console opens on another one", async () => {
    const put = vi.spyOn(mockApi, "putExternalBaseUrl");
    openStationOn("https://one.example");
    await reportThisAddressOnce();
    await reportThisAddressOnce();
    openStationOn("https://two.example");
    await reportThisAddressOnce();
    expect(put.mock.calls).toEqual([["https://one.example"], ["https://two.example"]]);
  });

  it("reports nothing on this computer's own address", async () => {
    const put = vi.spyOn(mockApi, "putExternalBaseUrl");
    openStationOn("http://localhost:7755");
    await reportThisAddressOnce();
    expect(put).not.toHaveBeenCalled();
  });

  it("a report that failed is sent again next time", async () => {
    openStationOn("https://one.example");
    const put = vi.spyOn(mockApi, "putExternalBaseUrl").mockRejectedValueOnce(new Error("offline"));
    await reportThisAddressOnce();
    await reportThisAddressOnce();
    expect(put).toHaveBeenCalledTimes(2);
  });
});

describe("turnReplyCardExternal", () => {
  it("answers with the link, and the card carries both texts", async () => {
    inject();
    const receipt = await turnReplyCardExternal(ID, { message: "麻煩你了", externalNote: "Amy（PM）" });
    expect(receipt.id).toBe(ID);
    expect((await mockApi.getReplyCard(ID)).external).toMatchObject({
      message: "麻煩你了",
      externalNote: "Amy（PM）",
    });
    expect(receipt.link).toMatch(/^https:\/\/officraft\.example\.com\/ask#rc-aaaaaaaaaaaa\.\w+$/);
  });

  it("a card taken back and handed out again has the same link", async () => {
    inject();
    const first = await turnReplyCardExternal(ID, {});
    await mockApi.turnBackExternalReplyCard(ID);
    expect((await turnReplyCardExternal(ID, {})).link).toBe(first.link);
  });

  it("a station with no public address yet: named on this computer's own address, reported and retried on a public one", async () => {
    inject();
    __setMockExternalBaseUrl(null);
    openStationOn("http://localhost:7755");
    await expect(turnReplyCardExternal(ID, {})).rejects.toBeInstanceOf(NoPublicAddressError);
    openStationOn("https://station.example");
    expect((await turnReplyCardExternal(ID, {})).link).toMatch(/^https:\/\/station\.example\/ask#/);
  });

  it("a card somebody else handled is an ordinary 409, not a missing address", async () => {
    inject("answered");
    openStationOn("http://localhost:7755");
    await expect(turnReplyCardExternal(ID, {})).rejects.toMatchObject({ status: 409 });
  });
});
