import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { attachmentThumbnailUrl, authedAttachmentUrl } from "./http";
import { TOKEN_KEY } from "./auth";
import { setCredentialRoute } from "../channel/channelCredential";

// An HTML attachment opened through this URL may script once the server sees
// only a sig, so the owner token must land as the one and only `token` value
// in the query — never after a stored "#", never behind an empty `token` key.
describe("authedAttachmentUrl", () => {
  beforeEach(() => localStorage.setItem(TOKEN_KEY, "owner-jwt"));
  afterEach(() => localStorage.removeItem(TOKEN_KEY));

  it.each([
    ["/api/chat/attachment/att-0123456789ab", "/api/chat/attachment/att-0123456789ab?token=owner-jwt"],
    ["/api/chat/attachment/att-0123456789ab?sig=s#", "/api/chat/attachment/att-0123456789ab?sig=s&token=owner-jwt"],
    ["/api/chat/attachment/att-0123456789ab?token&sig=s", "/api/chat/attachment/att-0123456789ab?sig=s&token=owner-jwt"],
    ["/api/chat/attachment/att-0123456789ab?token=&sig=s", "/api/chat/attachment/att-0123456789ab?sig=s&token=owner-jwt"],
  ])("%s → %s", (input, want) => {
    expect(authedAttachmentUrl(input)).toBe(want);
  });

  // The browser resolves the answer again: what counts is where that lands.
  it.each([
    "/.//other.example/a.png",
    "/x/..//other.example/a.png",
    "/.\\\\other.example/a.png",
    "//one.example//other.example/a.png",
    "//",
  ])("leaves %s as written", (input) => {
    expect(authedAttachmentUrl(input)).toBe(input);
  });

  it("answers a path on this station for an address with a host", () => {
    expect(authedAttachmentUrl("//other.example/a.png")).toBe("/a.png?token=owner-jwt");
  });

  it("leaves them as written in a browser that has joined the channel too", () => {
    setCredentialRoute("worker");
    try {
      expect(authedAttachmentUrl("/.//other.example/a.png")).toBe("/.//other.example/a.png");
    } finally {
      setCredentialRoute("direct");
    }
  });

  it("leaves non-server URLs alone", () => {
    expect(authedAttachmentUrl("data:image/png;base64,AA")).toBe("data:image/png;base64,AA");
    expect(authedAttachmentUrl("blob:http://x/1")).toBe("blob:http://x/1");
  });
});

describe("attachmentThumbnailUrl", () => {
  afterEach(() => {
    localStorage.removeItem(TOKEN_KEY);
    setCredentialRoute("direct");
  });

  it("asks for the thumbnail with the same credential as the attachment", () => {
    expect(attachmentThumbnailUrl("/api/chat/attachment/att-1")).toBe("/api/chat/attachment/att-1?size=thumbnail");
    localStorage.setItem(TOKEN_KEY, "owner-jwt");
    expect(attachmentThumbnailUrl("/api/chat/attachment/att-1")).toBe(
      "/api/chat/attachment/att-1?token=owner-jwt&size=thumbnail",
    );
    setCredentialRoute("worker");
    expect(attachmentThumbnailUrl("/api/chat/attachment/att-1")).toBe(
      "/api/chat/attachment/att-1?oc_auth=worker&size=thumbnail",
    );
  });

  it("leaves a picture that is its own bytes alone", () => {
    expect(attachmentThumbnailUrl("data:image/png;base64,AA")).toBe("data:image/png;base64,AA");
  });
});
