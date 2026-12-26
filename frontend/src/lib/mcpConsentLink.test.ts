import { describe, it, expect } from "vitest";
import { mcpConsentFromLocation } from "./mcpConsentLink";

describe("mcpConsentFromLocation", () => {
  it("reads the member, the endpoint and the untouched query", () => {
    expect(
      mcpConsentFromLocation({
        pathname: "/oauth/m-1/claude/authorize",
        search: "?client_id=a.b&state=%2F",
      }),
    ).toEqual({
      memberId: "m-1",
      endpointId: "claude",
      query: "?client_id=a.b&state=%2F",
    });
  });

  it.each(["/", "/diff", "/oauth/m-1/claude", "/oauth/m-1/claude/token", "/x/oauth/m-1/claude/authorize"])(
    "%s is another page",
    (pathname) => {
      expect(mcpConsentFromLocation({ pathname, search: "" })).toBeNull();
    },
  );
});
