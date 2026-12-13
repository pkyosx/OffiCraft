import { describe, it, expect } from "vitest";
import { toChannelStatus } from "./mappers";
import type { WireChannelStatus } from "./wire";

describe("toChannelStatus · machine states", () => {
  it("keeps every state the server names and reads an unknown one as not joined", () => {
    const wire: WireChannelStatus = {
      enforce: false,
      server_fingerprint: null,
      keys: [],
      machines: [
        { machine_id: "m-a", state: "joined" },
        { machine_id: "m-b", state: "not_joined" },
        { machine_id: "m-c", state: "key_removed" },
        { machine_id: "m-d", state: "conflict" },
        { machine_id: "m-e", state: "something_new" },
      ],
      legacy_member_ids: [],
    };

    expect(toChannelStatus(wire)).toEqual({
      enforce: false,
      serverFingerprint: null,
      keys: [],
      machines: {
        "m-a": "joined",
        "m-b": "not_joined",
        "m-c": "key_removed",
        "m-d": "conflict",
        "m-e": "not_joined",
      },
      legacyMemberIds: [],
    });
  });
});
