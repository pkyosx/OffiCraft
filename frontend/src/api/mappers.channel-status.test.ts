import { describe, it, expect } from "vitest";
import { toChannelStatus } from "./mappers";
import type { WireChannelStatus } from "./wire";

describe("toChannelStatus", () => {
  it("keeps every machine state the server names, reads an unknown one as not joined, and maps the migration and the waiting browsers", () => {
    const wire: WireChannelStatus = {
      enforce: false,
      channel_available: true,
      migration_complete: false,
      unmigrated_machines: [{ machine_id: "m-b", name: "Box", reason: "not_joined" }],
      unmigrated_members: [{ member_id: "a-ada", name: "Ada" }],
      machines: [
        { machine_id: "m-a", state: "joined" },
        { machine_id: "m-b", state: "not_joined" },
        { machine_id: "m-d", state: "conflict" },
        { machine_id: "m-e", state: "something_new" },
      ],
      pending_browsers: [{ key_id: "ck-p", label: "Firefox", confirmation_code: "123456" }],
    };

    expect(toChannelStatus(wire)).toEqual({
      enforce: false,
      channelAvailable: true,
      migrationComplete: false,
      unmigratedMachines: [{ machineId: "m-b", name: "Box", reason: "not_joined" }],
      unmigratedMembers: [{ memberId: "a-ada", name: "Ada" }],
      machines: {
        "m-a": "joined",
        "m-b": "not_joined",
        "m-d": "conflict",
        "m-e": "not_joined",
      },
      legacyMemberIds: ["a-ada"],
      pendingBrowsers: [{ keyId: "ck-p", label: "Firefox", confirmationCode: "123456" }],
    });
  });
});
