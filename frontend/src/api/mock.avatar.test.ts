import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __injectMockOutsourceWorker,
  __resetMock,
  mockApi,
} from "./mock";

describe("mock personal-avatar mutation parity", () => {
  beforeEach(() => {
    __resetMock();
    vi.stubGlobal("URL", {
      createObjectURL: vi.fn(() => "blob:mock-avatar"),
      revokeObjectURL: vi.fn(),
    });
  });

  afterEach(() => vi.unstubAllGlobals());

  it("emits the same kind-specific refetch topics as the server", async () => {
    const seen: string[] = [];
    const unsubscribe = mockApi.subscribeEvents((topic) => seen.push(topic));
    const file = new File(["png"], "avatar.png", { type: "image/png" });

    await mockApi.updateMemberAvatar("mira", file);
    await mockApi.removeMemberAvatar("mira");
    expect(seen).toEqual(["member", "member"]);

    __injectMockOutsourceWorker({
      id: "ow-avatar",
      codename: "O-9",
      model: "claude-opus-4-8",
      effort: "high",
      status: "active",
      taskId: "t-avatar",
      taskTitle: "Avatar task",
      taskStatus: "in_progress",
      createdTs: 1,
    });
    seen.length = 0;
    await mockApi.updateMemberAvatar("ow-avatar", file);
    expect((await mockApi.getOutsourceWorker("ow-avatar")).avatarUrl).toBe(
      "blob:mock-avatar",
    );
    await mockApi.removeMemberAvatar("ow-avatar");
    expect(seen).toEqual(["member", "member"]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock-avatar");

    seen.length = 0;
    await mockApi.updateOwnerAvatar(file);
    await mockApi.removeOwnerAvatar();
    await mockApi.removeOwnerAvatar();
    expect(seen).toEqual(["settings", "settings"]);

    unsubscribe();
  });

  it("serves the owner's one image on settings, replacing and removing it like the server", async () => {
    let n = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:owner-${++n}`);
    const file = new File(["png"], "me.png", { type: "image/png" });
    expect((await mockApi.getServerSettings()).ownerAvatarUrl).toBe("");

    expect(await mockApi.updateOwnerAvatar(file)).toBe("blob:owner-1");
    expect(await mockApi.updateOwnerAvatar(file)).toBe("blob:owner-2");
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:owner-1");
    expect((await mockApi.getServerSettings()).ownerAvatarUrl).toBe("blob:owner-2");

    await mockApi.removeOwnerAvatar();
    expect((await mockApi.getServerSettings()).ownerAvatarUrl).toBe("");
  });

  it("keeps one image per activity state beside the default one, like the server", async () => {
    let n = 0;
    vi.mocked(URL.createObjectURL).mockImplementation(() => `blob:mock-${++n}`);
    const file = new File(["gif"], "wave.gif", { type: "image/gif" });

    await mockApi.updateMemberAvatar("mira", file);
    await mockApi.updateMemberAvatar("mira", file, "busy");
    await mockApi.updateMemberAvatar("mira", file, "idle");
    await mockApi.updateMemberAvatar("mira", file, "busy");
    let mira = await mockApi.getMember("mira");
    expect([mira.avatarUrl, mira.avatarStateUrls]).toEqual([
      "blob:mock-1",
      { idle: "blob:mock-3", busy: "blob:mock-4" },
    ]);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:mock-2");

    await mockApi.removeMemberAvatar("mira", "busy");
    await mockApi.removeMemberAvatar("mira", "idle");
    mira = await mockApi.getMember("mira");
    expect([mira.avatarUrl, mira.avatarStateUrls]).toEqual(["blob:mock-1", undefined]);

    __injectMockOutsourceWorker({
      id: "ow-states",
      codename: "O-8",
      model: "claude-opus-4-8",
      effort: "high",
      status: "active",
      taskId: "t-states",
      taskTitle: "States task",
      taskStatus: "in_progress",
      createdTs: 1,
    });
    await mockApi.updateMemberAvatar("ow-states", file, "waiting");
    const worker = await mockApi.getOutsourceWorker("ow-states");
    expect([worker.avatarUrl ?? "", worker.avatarStateUrls]).toEqual(["", { waiting: "blob:mock-5" }]);
  });
});
