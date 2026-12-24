import { describe, it, expect } from "vitest";
import { toChannelStatus } from "./mappers";
import type { WireChannelStatus } from "./wire";

describe("toChannelStatus", () => {
  it("keeps every machine state the server names, reads an unknown one as not joined, and maps the migration", () => {
    const wire: WireChannelStatus = {
      enforce: false,
      channel_available: true,
      migration_complete: false,
      unmigrated_machines: [
        { machine_id: "m-b", name: "Box", reason: "not_joined" },
        { machine_id: "m-d", name: "Dup", reason: "conflict" },
        { machine_id: "m-r", name: "Gone", reason: "revoked" },
      ],
      unmigrated_members: [{ member_id: "a-ada", name: "Ada" }],
      machines: [
        { machine_id: "m-a", state: "joined" },
        { machine_id: "m-b", state: "not_joined" },
        { machine_id: "m-d", state: "conflict" },
        { machine_id: "m-r", state: "revoked" },
        { machine_id: "m-e", state: "something_new" },
      ],
    };

    expect(toChannelStatus(wire)).toEqual({
      enforce: false,
      channelAvailable: true,
      migrationComplete: false,
      unmigratedMachines: [
        { machineId: "m-b", name: "Box", reason: "not_joined" },
        { machineId: "m-d", name: "Dup", reason: "conflict" },
        { machineId: "m-r", name: "Gone", reason: "revoked" },
      ],
      unmigratedMembers: [{ memberId: "a-ada", name: "Ada" }],
      machines: {
        "m-a": "joined",
        "m-b": "not_joined",
        "m-d": "conflict",
        "m-r": "revoked",
        "m-e": "not_joined",
      },
      legacyMemberIds: ["a-ada"],
      autoEnforcePending: false,
      consolePage: null,
    });
  });

  it("reads auto_enforce_pending only when the server sends it true", () => {
    const base: WireChannelStatus = {
      enforce: false, channel_available: true, migration_complete: true,
      unmigrated_machines: [], unmigrated_members: [], machines: [],
    };
    expect(toChannelStatus({ ...base, auto_enforce_pending: true }).autoEnforcePending).toBe(true);
    expect(toChannelStatus(base).autoEnforcePending).toBe(false);
  });

  it("maps the console page a station sends", () => {
    const wire: WireChannelStatus = {
      enforce: true, channel_available: true, migration_complete: true,
      unmigrated_machines: [], unmigrated_members: [], machines: [],
      console_page: { enabled: true, url: "https://me.example.com/oc/", default_url: "https://pkyosx.github.io/OffiCraft/" },
    };
    expect(toChannelStatus(wire).consolePage).toEqual({
      enabled: true,
      url: "https://me.example.com/oc/",
      defaultUrl: "https://pkyosx.github.io/OffiCraft/",
    });
  });
});
