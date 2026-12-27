// Pins for deriveTaskNo (taskNo.ts) — the frontend statement of the same rule
// as `TaskNo` in server/ocserverd/domain.go.
//
// The cases are COPIED VERBATIM from the server's own pin (api_tasks_test.go,
// TestTaskNoIsTheIDItself). That is deliberate: the two sides state the same
// rule with no shared code, so the only thing keeping them honest is that both
// are nailed to the SAME FACTS. Keep them in sync — change a case here, change
// it there too.

import { describe, it, expect } from "vitest";
import { deriveTaskNo, nameShowsTaskNo } from "./taskNo";

describe("deriveTaskNo", () => {
  it("is the id itself — no prefix swap, no case change, no truncation", () => {
    for (const id of ["t-72dd79b666d0", "t-7d40aabbccdd", "t-ab", ""]) {
      expect(deriveTaskNo(id)).toBe(id);
    }
  });

  it("does not upper-case the prefix", () => {
    // The character that killed the intermediate "T-…" version: lookup is
    // byte-exact, so a re-cased number cannot be pasted back.
    expect(deriveTaskNo("t-72dd79b666d0")).not.toMatch(/^T-/);
  });

  it("passes a prefixless id through untouched", () => {
    expect(deriveTaskNo("abc123")).toBe("abc123");
  });
});

describe("nameShowsTaskNo", () => {
  it.each([
    ["the task's first member", "T-1002", "T-1002", true],
    ["the task's second member", "T-1002-2", "T-1002", true],
    ["a member on an old-format task", "t-bcd87ef68a3e", "t-bcd87ef68a3e", true],
    ["a member hired under an O- name", "O-691", "T-1002", false],
    ["a longer number that starts with the task's", "T-10021", "T-1002", false],
    ["a suffix that is not a number", "T-1002-a", "T-1002", false],
    ["a task that did not resolve", "T-1002", "", false],
  ])("%s: %s on %s → %s", (_case, name, taskNo, expected) => {
    expect(nameShowsTaskNo(name, taskNo)).toBe(expected);
  });
});
