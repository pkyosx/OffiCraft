// useOrgName — the studio name seam (T-d693). Black-box pins: the name is
// server-backed (mount-fetch /api/settings) and resolves to the localized
// fallback until loaded / when unset.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  getServerSettings: vi.fn<() => Promise<{ orgName: string }>>(),
}));

vi.mock("../api", () => ({
  api: {
    getServerSettings: h.getServerSettings,
  },
}));

import { useOrgName } from "./useOrgName";

beforeEach(() => {
  h.getServerSettings.mockReset().mockResolvedValue({ orgName: "" });
});

describe("useOrgName", () => {
  it("shows the fallback until the fetch lands, then the server value", async () => {
    h.getServerSettings.mockResolvedValueOnce({ orgName: "伊娃工作室" });
    const { result } = renderHook(() => useOrgName("AI 工作室"));
    // Before the fetch resolves: the localized default.
    expect(result.current.orgName).toBe("AI 工作室");
    await waitFor(() => expect(result.current.orgName).toBe("伊娃工作室"));
  });

  it("keeps the fallback when the stored name is empty", async () => {
    h.getServerSettings.mockResolvedValueOnce({ orgName: "" });
    const { result } = renderHook(() => useOrgName("AI 工作室"));
    await waitFor(() => expect(h.getServerSettings).toHaveBeenCalled());
    expect(result.current.orgName).toBe("AI 工作室");
  });

  it("keeps the fallback (never a phantom value) when the load fails", async () => {
    h.getServerSettings.mockRejectedValueOnce(new Error("boom"));
    const { result } = renderHook(() => useOrgName("AI 工作室"));
    await waitFor(() => expect(h.getServerSettings).toHaveBeenCalled());
    expect(result.current.orgName).toBe("AI 工作室");
  });
});
