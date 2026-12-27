// The mock's console page answers what console_page.go answers.
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "./errors";
import { __resetMock, mockApi } from "./mock";

const URL = "https://pkyosx.github.io/OffiCraft/";

beforeEach(() => {
  __resetMock();
});

describe("mock setConsolePage", () => {
  it("is off, and turning it on is refused with 409 while enforce mode is off", async () => {
    expect((await mockApi.getChannelStatus()).consolePage).toEqual({ enabled: false, url: URL });
    const err = await mockApi.setConsolePage(true).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    const { status, code, serverMessage } = err as ApiError;
    expect({ status, code, serverMessage }).toEqual({
      status: 409,
      code: "conflict",
      serverMessage: "the console page can be turned on only while enforce mode is on: turn enforce mode on first",
    });
    expect(await mockApi.setConsolePage(false)).toEqual({ enabled: false, url: URL });
  });
});
