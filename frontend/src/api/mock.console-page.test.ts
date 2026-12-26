// The mock's console page answers what console_page.go answers.
import { beforeEach, describe, expect, it } from "vitest";
import { ApiError } from "./errors";
import { __resetMock, mockApi } from "./mock";

const DEFAULT_URL = "https://pkyosx.github.io/OffiCraft/";

async function refusal(enabled: boolean, url: string): Promise<{ status: number; code: string; reason: string }> {
  const err = await mockApi.setConsolePage(enabled, url).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(ApiError);
  const { status, code, serverMessage } = err as ApiError;
  return { status, code, reason: serverMessage };
}

beforeEach(async () => {
  __resetMock();
});

describe("mock setConsolePage", () => {
  it("is off at the default address, and refused with 409 while enforce mode is off", async () => {
    expect((await mockApi.getChannelStatus()).consolePage).toEqual({ enabled: false, url: DEFAULT_URL, defaultUrl: DEFAULT_URL });
    expect(await refusal(true, DEFAULT_URL)).toEqual({
      status: 409,
      code: "conflict",
      reason: "the console page can be turned on only while enforce mode is on: turn enforce mode on first",
    });
  });

  it.each([
    ["https://Me.example.com/oc", "https://me.example.com/oc/"],
    ["https://me.example.com/oc/index.html", "https://me.example.com/oc/"],
    ["http://127.0.0.1:8080", "http://127.0.0.1:8080/"],
  ])("stores %s as %s, and the status then says so", async (sent, stored) => {
    // Off, because turning it on needs enforce mode; the address is kept either way.
    expect(await mockApi.setConsolePage(false, sent)).toEqual({ enabled: false, url: stored, defaultUrl: DEFAULT_URL });
    expect((await mockApi.getChannelStatus()).consolePage).toEqual({ enabled: false, url: stored, defaultUrl: DEFAULT_URL });
  });

  it.each([
    ["https://me.example.com/?a=1", "url must not have a query, a fragment or a backslash"],
    ["me.example.com", "url must be a full address like https://pkyosx.github.io/OffiCraft/"],
    ["https://a:b@me.example.com/", "url must not have a user name or password"],
    ["http://me.example.com/", "url must use https (http only for localhost and 127.0.0.1)"],
  ])("refuses %s with 422", async (sent, reason) => {
    expect(await refusal(false, sent)).toEqual({ status: 422, code: "validation_error", reason });
  });
});
