// api/mock.boot-doc-registry.test.ts — which boot/lifecycle documents the mock
// serves, and in what shape.
//
// The mock stands in for the server in every other frontend test, so a
// document missing here, or one whose read-only head the shipped seed no longer
// has, makes those tests pass on a fleet that does not exist. The served set
// and the read-only flags come from the server's registry (generated); the
// expectations below are written out by hand, so a registry change that
// reaches the cockpit shows up here as a deliberate edit.

import { describe, it, expect, beforeEach } from "vitest";
import { mockApi, __resetMock, __mockBootDocAddresses } from "./mock";
import { BOOT_DOC_ROWS } from "../components/SettingsPage";

/** address → whether the shipped text carries a read-only head. */
const SHIPPED: Record<string, boolean> = {
  "system_interaction/global": false,
  "user_language/global": false,
  "term_glossary/global": false,
  "boot_sequence/claude": false,
  "boot_sequence/codex": false,
  "offboard/global": false,
  "accelerated_stop/global": true,
  "task_closeout/global": true,
  "task_reassign_predecessor/global": true,
  "task_takeover_with_predecessor/global": true,
  "task_unblocked/global": true,
  "task_ready_for_done/global": true,
  "mcp_user_additions/global": false,
  "mcp_system_instructions/global": false,
};

beforeEach(() => {
  __resetMock();
});

describe("__mockBootDocAddresses", () => {
  it("serves every shipped document", () => {
    const served = __mockBootDocAddresses().map((d) => `${d.kind}/${d.key}`);
    expect(served.sort()).toEqual(Object.keys(SHIPPED).sort());
  });
});

describe("mockApi.getBootDoc", () => {
  it.each(Object.entries(SHIPPED))(
    "%s is writable and carries a read-only head exactly when shipped with one",
    async (addr, hasHead) => {
      const [kind, key] = addr.split("/") as [Parameters<typeof mockApi.getBootDoc>[0], string];
      const doc = await mockApi.getBootDoc(kind, key);
      expect({ readOnly: doc.readOnly, hasHead: doc.readOnlyHead !== "" }).toEqual({
        readOnly: false,
        hasHead,
      });
    }
  );

  it("answers 404 for a key the server does not serve", async () => {
    await expect(mockApi.getBootDoc("offboard", "claude")).rejects.toMatchObject({ status: 404 });
  });
});

describe("BOOT_DOC_ROWS", () => {
  it("opens the boot sequence as an index and every other document by its single key", () => {
    const shape = Object.fromEntries(
      Object.entries(BOOT_DOC_ROWS).map(([kind, row]) => [
        kind,
        row.index ? "index" : `${row.docKey}${row.readOnly ? " (read-only)" : ""}`,
      ])
    );
    expect(shape).toEqual({
      user_language: "global",
      system_interaction: "global",
      term_glossary: "global",
      boot_sequence: "index",
      offboard: "global",
      accelerated_stop: "global",
      task_closeout: "global",
      task_reassign_predecessor: "global",
      task_takeover_with_predecessor: "global",
      task_unblocked: "global",
      task_ready_for_done: "global",
      mcp_user_additions: "global",
      mcp_system_instructions: "global",
    });
  });
});
