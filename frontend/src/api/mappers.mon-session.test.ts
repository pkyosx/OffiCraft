import { describe, it, expect } from "vitest";
import { toMonitoring } from "./mappers";
import type { WireMonitoring } from "./wire";

type WireMonSessionRow = NonNullable<WireMonitoring["sessions"]>[number];

const wireSession = (over: Partial<WireMonSessionRow> = {}): WireMonSessionRow => ({
  id: "mem-eva",
  name: "Eva",
  role: "engineer",
  runtime: "claude",
  model: "claude-opus-5[1m]",
  effort: "high",
  machine: "mbp5",
  account: "eva@example.test",
  presence: "online",
  context_pct: 42,
  cost: 3.5,
  banked_cost: null,
  tokens: null,
  ...over,
});

describe("toMonitoring", () => {
  it("a session reporting an auto-compact window maps it beside the context percentage", () => {
    const v = toMonitoring({
      sessions: [wireSession({ auto_compact_window: 400000 })],
      machines: [],
      accounts: [],
    });
    expect(v.sessions).toEqual([
      {
        id: "mem-eva",
        name: "Eva",
        role: "engineer",
        model: "claude-opus-5[1m]",
        effort: "high",
        machine: "mbp5",
        account: "eva@example.test",
        runtime: "claude",
        status: "online",
        contextPct: 42,
        compactionCount: null,
        autoCompactWindow: 400000,
        cost: 3.5,
        bankedCost: null,
      },
    ]);
  });
});
