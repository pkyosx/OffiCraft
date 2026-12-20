import { describe, it, expect } from "vitest";
import { NAV_ICON_KEYS, NAV_TAB_KEYS } from "./themeBundleCore";

describe("NAV_ICON_KEYS", () => {
  it("accepts every nav tab in tab order, plus the retired guide tab", () => {
    expect(NAV_ICON_KEYS).toEqual([
      "office",
      "replies",
      "tasks",
      "secrets",
      "shared_docs",
      "lore",
      "monitor",
      "guide",
    ]);
  });
});

describe("NAV_TAB_KEYS", () => {
  it("lists the tabs that still exist, in tab order, without guide", () => {
    expect(NAV_TAB_KEYS).toEqual([
      "office",
      "replies",
      "tasks",
      "secrets",
      "shared_docs",
      "lore",
      "monitor",
    ]);
  });
});
