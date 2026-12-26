import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __injectMockReplyCard, __resetMock, __setMockExternalBaseUrl, mockApi } from "../api/mock";
import { openStationOn } from "../test/stationAddress";
import { reportThisAddress } from "./publicAddressReport";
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
    expect((await turnReplyCardExternal(ID, { waitingFor: "Bo", allowAttachments: false })).link).toMatch(/^https:\/\/studio\.example\/ask#/);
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
  it("answers with the link, and the card is external and says whom it waits for", async () => {
    inject();
    const receipt = await turnReplyCardExternal(ID, { waitingFor: "Amy", allowAttachments: false });
    expect(receipt.id).toBe(ID);
    expect(receipt.link).toMatch(/^https:\/\/officraft\.example\.com\/ask#rc-aaaaaaaaaaaa\.\w+$/);
    expect((await mockApi.getReplyCard(ID)).external).toMatchObject({
      waitingFor: "Amy",
      link: receipt.link,
    });
  });

  it("a card taken back and handed out again has the same link", async () => {
    inject();
    const first = await turnReplyCardExternal(ID, { waitingFor: "Bo", allowAttachments: false });
    await mockApi.turnBackExternalReplyCard(ID);
    expect((await turnReplyCardExternal(ID, { waitingFor: "Bo", allowAttachments: false })).link).toBe(first.link);
  });

  it("an answered card cannot be taken back, before and after it is settled", async () => {
    inject();
    const { link } = await turnReplyCardExternal(ID, { waitingFor: "Bo", allowAttachments: false });
    const { answeredTs } = await mockApi.answerExternalCard(link!.split("#")[1], { text: "好" });
    await expect(mockApi.turnBackExternalReplyCard(ID)).rejects.toMatchObject({ status: 409 });
    expect((await mockApi.getReplyCard(ID)).externalAnswer?.text).toBe("好");
    await mockApi.confirmExternalAnswer(ID, answeredTs);
    await expect(mockApi.turnBackExternalReplyCard(ID)).rejects.toMatchObject({ status: 409 });
  });

  it("a station with no public address yet: named on this computer's own address, reported and retried on a public one", async () => {
    inject();
    __setMockExternalBaseUrl(null);
    openStationOn("http://localhost:7755");
    await expect(turnReplyCardExternal(ID, { waitingFor: "Bo", allowAttachments: false })).rejects.toBeInstanceOf(NoPublicAddressError);
    openStationOn("https://station.example");
    expect((await turnReplyCardExternal(ID, { waitingFor: "Amy", allowAttachments: false })).link).toMatch(/^https:\/\/station\.example\/ask#/);
    expect((await mockApi.getReplyCard(ID)).external?.waitingFor).toBe("Amy");
  });

  it("a card somebody else handled is an ordinary 409, not a missing address", async () => {
    inject("answered");
    openStationOn("http://localhost:7755");
    await expect(turnReplyCardExternal(ID, { waitingFor: "Bo", allowAttachments: false })).rejects.toMatchObject({ status: 409 });
  });
});
