import { describe, it, expect } from "vitest";
import { toMember, toOutsourceWorker, toThemeBundle } from "./mappers";
import type { WireMember, WireOutsourceWorker } from "./wire";

function wireMember(over: Partial<WireMember>): WireMember {
  return { id: "m-1a2b", name: "Mira", ...over } as WireMember;
}

function wireWorker(over: Partial<WireOutsourceWorker>): WireOutsourceWorker {
  return { id: "ow-1a2b", codename: "O-1", ...over } as WireOutsourceWorker;
}

describe("avatar_state_urls", () => {
  it("maps the served per-state URLs beside the default one for both agent kinds, dropping empty ones", () => {
    const urls = {
      idle: "/api/chat/attachment/ava-idle",
      waiting: "",
      busy: "/api/chat/attachment/ava-busy",
    };
    const m = toMember(wireMember({ avatar_url: "/api/chat/attachment/ava-1", avatar_state_urls: urls }));
    expect([m.avatarUrl, m.avatarStateUrls]).toEqual([
      "/api/chat/attachment/ava-1",
      { idle: "/api/chat/attachment/ava-idle", busy: "/api/chat/attachment/ava-busy" },
    ]);
    expect(toOutsourceWorker(wireWorker({ avatar_state_urls: urls })).avatarStateUrls).toEqual({
      idle: "/api/chat/attachment/ava-idle",
      busy: "/api/chat/attachment/ava-busy",
    });
  });

  it("leaves avatarStateUrls absent when the wire omits the field or carries only empty URLs", () => {
    expect("avatarStateUrls" in toMember(wireMember({ avatar_url: "/api/chat/attachment/ava-1" }))).toBe(false);
    expect(
      "avatarStateUrls" in
        toMember(wireMember({ avatar_state_urls: { idle: "", waiting: "", busy: "" } })),
    ).toBe(false);
  });
});

describe("toThemeBundle · avatarStates", () => {
  it("carries a served avatarStates overlay through verbatim and leaves it absent when the bundle has none", () => {
    const avatarStates = {
      staff: { busy: "data:image/gif;base64,R0lGODlhAQ==" },
      assistant: { idle: "data:image/png;base64,iVBORw0KGgo=" },
    };
    const colors = { "--color-bg": "#101418" };
    expect(toThemeBundle({ id: "dusk", name: "Dusk", colors, avatarStates })).toEqual({
      id: "dusk",
      name: "Dusk",
      colors,
      avatarStates,
    });
    expect(toThemeBundle({ id: "dusk", name: "Dusk", colors })).toEqual({ id: "dusk", name: "Dusk", colors });
  });
});
