import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  getServerSettings: vi.fn<() => Promise<{ ownerAvatarUrl: string }>>(),
  updateOwnerAvatar: vi.fn<(file: File) => Promise<string>>(),
  removeOwnerAvatar: vi.fn<() => Promise<void>>(),
  listeners: [] as ((topic: string) => void)[],
}));

vi.mock("../api", () => ({
  api: {
    getServerSettings: h.getServerSettings,
    updateOwnerAvatar: h.updateOwnerAvatar,
    removeOwnerAvatar: h.removeOwnerAvatar,
    subscribeEvents: (fn: (topic: string) => void) => {
      h.listeners.push(fn);
      return () => {
        h.listeners = h.listeners.filter((l) => l !== fn);
      };
    },
  },
}));

import { useOwnerAvatar } from "./useOwnerAvatar";
import { refreshServerSettings } from "./sharedServerSettings";

beforeEach(async () => {
  h.listeners = [];
  h.getServerSettings.mockReset().mockResolvedValue({ ownerAvatarUrl: "" });
  h.updateOwnerAvatar.mockReset();
  h.removeOwnerAvatar.mockReset();
  await refreshServerSettings();
  h.getServerSettings.mockClear();
});

describe("useOwnerAvatar", () => {
  it("serves the stored avatar URL once settings load", async () => {
    h.getServerSettings.mockResolvedValue({ ownerAvatarUrl: "/api/chat/attachment/ava-1" });
    await refreshServerSettings();
    const { result } = renderHook(() => useOwnerAvatar());
    await waitFor(() => expect(result.current.ownerAvatarUrl).toBe("/api/chat/attachment/ava-1"));
  });

  it("follows another tab's change when a settings event arrives", async () => {
    const { result } = renderHook(() => useOwnerAvatar());
    await waitFor(() => expect(h.listeners).toHaveLength(1));
    h.getServerSettings.mockResolvedValue({ ownerAvatarUrl: "/api/chat/attachment/ava-2" });

    act(() => h.listeners.forEach((l) => l("settings")));

    await waitFor(() => expect(result.current.ownerAvatarUrl).toBe("/api/chat/attachment/ava-2"));
  });

  it("an upload shows the new image even if an older settings read lands after it", async () => {
    let finishOldRead!: (v: { ownerAvatarUrl: string }) => void;
    const { result } = renderHook(() => useOwnerAvatar());
    await waitFor(() => expect(h.listeners).toHaveLength(1));
    h.getServerSettings.mockReturnValueOnce(new Promise((resolve) => (finishOldRead = resolve)));
    act(() => h.listeners.forEach((l) => l("settings")));
    h.updateOwnerAvatar.mockResolvedValueOnce("/api/chat/attachment/ava-new");
    const file = new File(["png"], "me.png", { type: "image/png" });

    await act(() => result.current.uploadOwnerAvatar(file));
    await act(async () => finishOldRead({ ownerAvatarUrl: "/api/chat/attachment/ava-old" }));

    expect(h.updateOwnerAvatar).toHaveBeenCalledWith(file);
    expect(result.current.ownerAvatarUrl).toBe("/api/chat/attachment/ava-new");
  });

  it("a refused upload rejects and keeps the current image", async () => {
    h.getServerSettings.mockResolvedValue({ ownerAvatarUrl: "/api/chat/attachment/ava-kept" });
    await refreshServerSettings();
    const { result } = renderHook(() => useOwnerAvatar());
    await waitFor(() => expect(result.current.ownerAvatarUrl).toBe("/api/chat/attachment/ava-kept"));
    h.updateOwnerAvatar.mockRejectedValueOnce(new Error("413"));

    await expect(
      act(() => result.current.uploadOwnerAvatar(new File(["x"], "x.png", { type: "image/png" }))),
    ).rejects.toThrow("413");
    expect(result.current.ownerAvatarUrl).toBe("/api/chat/attachment/ava-kept");
  });

  it.each([
    ["upload", (r: ReturnType<typeof useOwnerAvatar>) => r.uploadOwnerAvatar(new File(["x"], "x.png"))],
    ["remove", (r: ReturnType<typeof useOwnerAvatar>) => r.removeOwnerAvatar()],
  ])("a failed %s still shows the server's avatar when a settings read was in flight", async (_, run) => {
    let finishOldRead!: (v: { ownerAvatarUrl: string }) => void;
    const { result } = renderHook(() => useOwnerAvatar());
    await waitFor(() => expect(h.listeners).toHaveLength(1));
    h.getServerSettings
      .mockReturnValueOnce(new Promise((resolve) => (finishOldRead = resolve)))
      .mockResolvedValue({ ownerAvatarUrl: "/api/chat/attachment/ava-other-tab" });
    act(() => h.listeners.forEach((l) => l("settings")));
    h.updateOwnerAvatar.mockRejectedValueOnce(new Error("422"));
    h.removeOwnerAvatar.mockRejectedValueOnce(new Error("500"));

    await expect(act(() => run(result.current))).rejects.toThrow();
    await act(async () => finishOldRead({ ownerAvatarUrl: "/api/chat/attachment/ava-other-tab" }));

    await waitFor(() =>
      expect(result.current.ownerAvatarUrl).toBe("/api/chat/attachment/ava-other-tab"),
    );
  });

  it("removing clears the image", async () => {
    h.getServerSettings.mockResolvedValue({ ownerAvatarUrl: "/api/chat/attachment/ava-1" });
    await refreshServerSettings();
    const { result } = renderHook(() => useOwnerAvatar());
    await waitFor(() => expect(result.current.ownerAvatarUrl).toBe("/api/chat/attachment/ava-1"));
    h.removeOwnerAvatar.mockResolvedValueOnce();

    await act(() => result.current.removeOwnerAvatar());

    expect(h.removeOwnerAvatar).toHaveBeenCalledTimes(1);
    expect(result.current.ownerAvatarUrl).toBe("");
  });
});
