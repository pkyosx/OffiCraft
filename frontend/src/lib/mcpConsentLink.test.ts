import { expect, it } from "vitest";
import { mcpConsentFromLocation } from "./mcpConsentLink";

it.each([
  ["/oauth/authorize", "?client_id=x", "?client_id=x"],
  ["/oauth/authorize", "", ""],
  ["/oauth/authorize/", "?client_id=x", null],
  ["/oauth/register", "?client_id=x", null],
  ["/", "?client_id=x", null],
])("%s%s", (pathname, search, want) => {
  expect(mcpConsentFromLocation({ pathname, search })).toBe(want);
});
