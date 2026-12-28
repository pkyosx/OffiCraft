import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { httpApi } from "./http";

const fetchMock = vi.fn<(req: Request) => Promise<Response>>();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("updateMcpConnection sends every field that changes and answers the saved connection", async () => {
  fetchMock.mockResolvedValue(
    new Response(
      JSON.stringify({
        id: "mc-1",
        client_name: "Seth 的 Claude",
        can_read: true,
        can_write: false,
        all_members: false,
        all_outsource: true,
        members: [{ id: "mira", name: "Mira" }],
        created_ts: 1,
        last_used_ts: 2,
        readable: ["chat"],
        writable: ["reply_cards"],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    ),
  );
  const saved = await httpApi.updateMcpConnection("mc-1", {
    clientName: "Seth 的 Claude",
    canRead: true,
    canWrite: false,
    allMembers: false,
    allOutsource: true,
    memberIds: ["mira"],
  });
  const req = fetchMock.mock.calls[0][0];
  expect([req.method, new URL(req.url).pathname, await req.json()]).toEqual([
    "PATCH",
    "/api/mcp-connections/mc-1",
    {
      client_name: "Seth 的 Claude",
      can_read: true,
      can_write: false,
      all_members: false,
      all_outsource: true,
      member_ids: ["mira"],
    },
  ]);
  expect(saved).toEqual({
    id: "mc-1",
    clientName: "Seth 的 Claude",
    canRead: true,
    canWrite: false,
    allMembers: false,
    allOutsource: true,
    members: [{ id: "mira", name: "Mira" }],
    createdTs: 1,
    lastUsedTs: 2,
    readable: ["chat"],
    writable: ["reply_cards"],
  });
});
