import { describe, it, expect } from "vitest";
import { avatarKindForMember, memberAvatar } from "./avatarKind";

describe("avatarKindForMember", () => {
  it("returns outsource for an ow- prefixed id", () => {
    expect(avatarKindForMember({ id: "ow-7" })).toBe("outsource");
  });

  it("returns outsource for kind outsource even without an ow- id", () => {
    expect(avatarKindForMember({ id: "m-1", kind: "outsource" })).toBe(
      "outsource"
    );
  });

  it("returns assistant for an assistant-role member", () => {
    expect(avatarKindForMember({ id: "m-1", role: "assistant" })).toBe(
      "assistant"
    );
  });

  it("returns staff for a plain staff member", () => {
    expect(avatarKindForMember({ id: "m-1", role: "r-abc" })).toBe("staff");
  });

  it("prefers outsource over assistant when both signals collide", () => {
    expect(
      avatarKindForMember({ id: "ow-3", role: "assistant" })
    ).toBe("outsource");
  });
});

describe("memberAvatar", () => {
  const activity = (state: "busy" | "waiting" | "idle") => ({
    state,
    busySince: null,
    subagents: [],
    waits: [],
  });
  const urls = { idle: "/i", waiting: "/w", busy: "/b" };

  it("carries an online member's activity state, and none for any other presence or an unreported activity", () => {
    const states = [
      memberAvatar({ id: "m-1", lifecycle: "online", activity: activity("busy") }).state,
      memberAvatar({ id: "m-1", lifecycle: "online", activity: activity("waiting") }).state,
      memberAvatar({ id: "ow-1", presence: "online", activity: activity("idle") }).state,
      memberAvatar({ id: "m-1", lifecycle: "online", activity: null }).state,
      memberAvatar({ id: "m-1", lifecycle: "waking", activity: activity("busy") }).state,
      memberAvatar({ id: "m-1", lifecycle: "stopping", activity: activity("busy") }).state,
      memberAvatar({ id: "m-1", lifecycle: "stopped", activity: activity("busy") }).state,
      memberAvatar({ id: "ow-1", presence: "offline", activity: activity("busy") }).state,
      memberAvatar({ id: "ow-1", activity: activity("busy") }).state,
    ];
    expect(states).toEqual(["busy", "waiting", "idle", null, null, null, null, null, null]);
  });

  it("hands Avatar the kind, the default image and the per-state images", () => {
    expect(
      memberAvatar({
        id: "ow-1",
        avatarUrl: "/d",
        avatarStateUrls: urls,
        presence: "online",
        activity: activity("waiting"),
      }),
    ).toEqual({ kind: "outsource", src: "/d", stateSrcs: urls, state: "waiting" });
  });
});
