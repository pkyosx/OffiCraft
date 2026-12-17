// useMembers — reads overlap, and their responses can come back in any order.
// Only the order they were ISSUED in says which one saw the newer truth.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import type { SseDelta } from "../api/adapter";
import { deferred } from "../test/deferred";

interface Row {
  id: string;
  unreadCount: number;
}

const h = vi.hoisted(() => ({
  listMembers: vi.fn<() => Promise<unknown[]>>(),
  getMember: vi.fn<(id: string) => Promise<unknown>>(),
  sseHandler: null as ((topic: string, delta?: SseDelta) => void) | null,
  subscriptions: 0,
}));

vi.mock("../api", () => ({
  api: {
    listMembers: h.listMembers,
    getMember: h.getMember,
    subscribeEvents: (cb: (topic: string, delta?: SseDelta) => void) => {
      h.sseHandler = cb;
      h.subscriptions += 1;
      return () => {
        h.sseHandler = null;
      };
    },
  },
}));

import { clearToken, setToken } from "../api/auth";
import { handleUnauthorized } from "../api/client";
import { useMembers } from "./useMembers";

const row = (id: string, unreadCount: number): Row => ({ id, unreadCount });

// The owner read m-a's messages: one held member named ⇒ the single-member read.
const ownerReadA: SseDelta = {
  topic: "chat_read",
  names: { reader: "owner", peer: "m-a" },
  ids: ["owner", "m-a"],
};
// m-a wrote to the owner: also the single-member read.
const aWroteToOwner: SseDelta = {
  topic: "chat",
  names: { id: "c-1", from: "m-a", to: "owner" },
  ids: ["c-1", "m-a", "owner"],
};
// Names nothing ⇒ the full list.
const rosterChanged: SseDelta = { topic: "member", names: {}, ids: [] };
// The transport's own fan. It does not wait for a list already on its way, which
// is how two lists come to overlap.
const resynced: SseDelta = { ...rosterChanged, resync: true };

async function settle(work: () => void): Promise<void> {
  await act(async () => {
    work();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

const emit = (delta: SseDelta) =>
  settle(() => h.sseHandler?.(delta.topic, delta));

async function mounted(rows: Row[]) {
  h.listMembers.mockResolvedValueOnce(rows);
  const view = renderHook(() => useMembers());
  await waitFor(() => expect(view.result.current.loading).toBe(false));
  return view;
}

beforeEach(() => {
  h.listMembers.mockReset().mockResolvedValue([]);
  h.getMember.mockReset();
  h.sseHandler = null;
  h.subscriptions = 0;
});

describe("useMembers read order", () => {
  it("an older list landing after a newer single read keeps that member's number and updates the others", async () => {
    const { result } = await mounted([row("m-a", 3), row("m-b", 0)]);

    const olderList = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(olderList.promise);
    await emit(rosterChanged);

    h.getMember.mockResolvedValueOnce(row("m-a", 0));
    await emit(ownerReadA);
    expect(result.current.members).toEqual([row("m-a", 0), row("m-b", 0)]);

    await settle(() => olderList.resolve([row("m-a", 3), row("m-b", 5)]));

    expect(result.current.members).toEqual([row("m-a", 0), row("m-b", 5)]);
  });

  it("an older list adds a member that was not held and drops one it no longer lists", async () => {
    const { result } = await mounted([row("m-a", 3), row("m-b", 1)]);

    const olderList = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(olderList.promise);
    await emit(rosterChanged);

    h.getMember.mockResolvedValueOnce(row("m-a", 0));
    await emit(ownerReadA);

    await settle(() => olderList.resolve([row("m-a", 3), row("m-c", 2)]));

    expect(result.current.members).toEqual([row("m-a", 0), row("m-c", 2)]);
  });

  it("an older single read landing after a newer single read is dropped", async () => {
    const { result } = await mounted([row("m-a", 3)]);

    const older = deferred<Row>();
    h.getMember.mockReturnValueOnce(older.promise);
    await emit(aWroteToOwner);

    h.getMember.mockResolvedValueOnce(row("m-a", 0));
    await emit(ownerReadA);
    expect(result.current.members).toEqual([row("m-a", 0)]);

    await settle(() => older.resolve(row("m-a", 4)));

    expect(result.current.members).toEqual([row("m-a", 0)]);
  });

  it("an older single read landing after a newer list is dropped", async () => {
    const { result } = await mounted([row("m-a", 3)]);

    const older = deferred<Row>();
    h.getMember.mockReturnValueOnce(older.promise);
    await emit(aWroteToOwner);

    h.listMembers.mockResolvedValueOnce([row("m-a", 0)]);
    await emit(rosterChanged);
    expect(result.current.members).toEqual([row("m-a", 0)]);

    await settle(() => older.resolve(row("m-a", 4)));

    expect(result.current.members).toEqual([row("m-a", 0)]);
  });

  it("an older list landing after a newer list is dropped whole, membership included", async () => {
    const { result } = await mounted([row("m-a", 3)]);

    const older = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(older.promise);
    await emit(rosterChanged);

    h.listMembers.mockResolvedValueOnce([row("m-a", 0), row("m-new", 1)]);
    await emit(resynced);

    await settle(() => older.resolve([row("m-a", 3), row("m-gone", 9)]));

    expect(result.current.members).toEqual([row("m-a", 0), row("m-new", 1)]);

    // The dropped list must not have moved which ids count as held either: a
    // delta naming m-gone stays a no-op, one naming m-new is a single read.
    h.getMember.mockResolvedValueOnce(row("m-new", 2));
    await emit({
      topic: "chat",
      names: { id: "c-2", from: "m-new", to: "owner" },
      ids: ["c-2", "m-new", "owner"],
    });
    expect(h.getMember).toHaveBeenCalledWith("m-new");
    const reads = h.getMember.mock.calls.length;
    await emit({
      topic: "chat",
      names: { id: "c-3", from: "m-gone", to: "owner" },
      ids: ["c-3", "m-gone", "owner"],
    });
    expect(h.getMember).toHaveBeenCalledTimes(reads);
  });

  it("an older list still lands when the newer list failed, and the view keeps moving", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = await mounted([row("m-a", 3)]);

    const older = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(older.promise);
    await emit(rosterChanged);

    h.listMembers.mockRejectedValueOnce(new Error("network"));
    await emit(resynced);

    h.listMembers.mockReturnValueOnce(new Promise(() => {}));
    await settle(() => older.resolve([row("m-a", 1)]));

    expect(result.current.members).toEqual([row("m-a", 1)]);
    warn.mockRestore();
  });

  it("the mount read landing after a newer event read is dropped", async () => {
    const mountRead = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(mountRead.promise);
    const { result } = renderHook(() => useMembers());

    h.listMembers.mockResolvedValueOnce([row("m-a", 0)]);
    await emit(resynced);
    expect(result.current.members).toEqual([row("m-a", 0)]);

    await settle(() => mountRead.resolve([row("m-a", 3)]));

    expect(result.current.members).toEqual([row("m-a", 0)]);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBe(false);
  });

  it("a mount read failing after a newer event read landed raises no error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const mountRead = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(mountRead.promise);
    const { result } = renderHook(() => useMembers());

    h.listMembers.mockResolvedValueOnce([row("m-a", 0)]);
    await emit(resynced);

    await settle(() => mountRead.reject(new Error("network")));

    expect(result.current.error).toBe(false);
    expect(result.current.loading).toBe(false);
    expect(result.current.members).toEqual([row("m-a", 0)]);
    warn.mockRestore();
  });

  it("a mount read failing with nothing landed raises the error", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.listMembers.mockRejectedValueOnce(new Error("network"));
    const { result } = renderHook(() => useMembers());

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(result.current.error).toBe(true);
    expect(result.current.members).toEqual([]);
    warn.mockRestore();
  });

  it("an older refetch landing after a newer event read is dropped", async () => {
    const { result } = await mounted([row("m-a", 3)]);

    const older = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(older.promise);
    let refetched!: Promise<void>;
    await settle(() => {
      refetched = result.current.refetch();
    });

    h.getMember.mockResolvedValueOnce(row("m-a", 0));
    await emit(ownerReadA);

    await settle(() => older.resolve([row("m-a", 3)]));
    await refetched;

    expect(result.current.members).toEqual([row("m-a", 0)]);
  });

  it("an older event read landing after a newer refetch is dropped", async () => {
    const { result } = await mounted([row("m-a", 3)]);

    const older = deferred<Row>();
    h.getMember.mockReturnValueOnce(older.promise);
    await emit(ownerReadA);

    h.listMembers.mockResolvedValueOnce([row("m-a", 0)]);
    await settle(() => {
      void result.current.refetch();
    });
    expect(result.current.members).toEqual([row("m-a", 0)]);

    await settle(() => older.resolve(row("m-a", 3)));

    expect(result.current.members).toEqual([row("m-a", 0)]);
  });

  it("in order, a new message raises the number and marking it read clears it", async () => {
    const { result } = await mounted([row("m-a", 3), row("m-b", 1)]);

    h.getMember.mockResolvedValueOnce(row("m-a", 4));
    await emit(aWroteToOwner);
    expect(result.current.members).toEqual([row("m-a", 4), row("m-b", 1)]);

    h.getMember.mockResolvedValueOnce(row("m-a", 0));
    await emit(ownerReadA);
    expect(result.current.members).toEqual([row("m-a", 0), row("m-b", 1)]);

    h.listMembers.mockResolvedValueOnce([row("m-a", 2), row("m-b", 1)]);
    await emit(rosterChanged);
    expect(result.current.members).toEqual([row("m-a", 2), row("m-b", 1)]);
  });
});

describe("useMembers", () => {
  it("changes heard while a list is on its way cost one more list after it, and the last one reaches the screen", async () => {
    const { result } = await mounted([row("m-a", 1)]);
    expect(h.listMembers).toHaveBeenCalledTimes(1);

    const inFlight = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(inFlight.promise);
    await emit(rosterChanged);
    await emit(rosterChanged);
    await emit(rosterChanged);
    expect(h.listMembers).toHaveBeenCalledTimes(2);

    h.listMembers.mockResolvedValueOnce([row("m-a", 1), row("m-new", 0)]);
    await settle(() => inFlight.resolve([row("m-a", 1)]));

    await waitFor(() => expect(h.listMembers).toHaveBeenCalledTimes(3), { timeout: 3_000 });
    await waitFor(() => expect(result.current.members).toEqual([row("m-a", 1), row("m-new", 0)]));
  });

  it("a change heard while a list is on its way is read again even when that list fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = await mounted([row("m-a", 1)]);
    const inFlight = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(inFlight.promise);
    await emit(rosterChanged);
    await emit(rosterChanged);

    h.listMembers.mockResolvedValueOnce([row("m-a", 2)]);
    await settle(() => inFlight.reject(new Error("network")));

    await waitFor(() => expect(h.listMembers).toHaveBeenCalledTimes(3), { timeout: 3_000 });
    await waitFor(() => expect(result.current.members).toEqual([row("m-a", 2)]));
    warn.mockRestore();
  });

  it("a message from somebody the list on its way would have shown is read again after it", async () => {
    const mountRead = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(mountRead.promise);
    const { result } = renderHook(() => useMembers());
    await emit(aWroteToOwner);

    h.listMembers.mockResolvedValueOnce([row("m-a", 1)]);
    await settle(() => mountRead.resolve([row("m-a", 0)]));

    expect(h.listMembers).toHaveBeenCalledTimes(2);
    expect(h.getMember).not.toHaveBeenCalled();
    expect(result.current.members).toEqual([row("m-a", 1)]);
  });

  it("a failed list keeps the old rows, is not retried by itself, and is made up for by the next event even if that one moves no badge", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = await mounted([row("m-a", 1)]);
    h.listMembers.mockRejectedValueOnce(new Error("network"));
    await emit(rosterChanged);
    expect(result.current).toMatchObject({ members: [row("m-a", 1)], error: false });
    expect(h.listMembers).toHaveBeenCalledTimes(2);

    h.listMembers.mockResolvedValueOnce([row("m-a", 5)]);
    await emit({
      topic: "chat",
      names: { id: "c-9", from: "m-x", to: "m-y" },
      ids: ["c-9", "m-x", "m-y"],
    });

    expect(h.listMembers).toHaveBeenCalledTimes(3);
    expect(result.current.members).toEqual([row("m-a", 5)]);
    warn.mockRestore();
  });

  it("a failed single read falls back to the list", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { result } = await mounted([row("m-a", 1)]);
    h.getMember.mockRejectedValueOnce(new Error("network"));
    h.listMembers.mockResolvedValueOnce([row("m-a", 2)]);
    await emit(aWroteToOwner);
    expect(h.listMembers).toHaveBeenCalledTimes(2);
    expect(result.current.members).toEqual([row("m-a", 2)]);
    warn.mockRestore();
  });

  it("every view and every later mount shares one read and one subscription", async () => {
    const first = await mounted([row("m-a", 1)]);
    const beside = renderHook(() => useMembers({ showsUnread: false }));
    expect(beside.result.current).toMatchObject({ members: [row("m-a", 1)], loading: false });
    first.unmount();
    beside.unmount();

    const later = renderHook(() => useMembers());
    expect(later.result.current).toMatchObject({ members: [row("m-a", 1)], loading: false });
    await settle(() => {});
    expect(h.listMembers).toHaveBeenCalledTimes(1);
    expect(h.subscriptions).toBe(1);
  });

  it("a roster that changed while no view was mounted loads again instead of showing the old rows", async () => {
    const first = await mounted([row("m-a", 1)]);
    first.unmount();
    await emit(rosterChanged);
    expect(h.listMembers).toHaveBeenCalledTimes(1);

    h.listMembers.mockResolvedValueOnce([row("m-b", 0)]);
    const later = renderHook(() => useMembers());
    expect(later.result.current).toMatchObject({ members: [], loading: true, error: false });
    await waitFor(() => expect(later.result.current.members).toEqual([row("m-b", 0)]));
    expect(h.listMembers).toHaveBeenCalledTimes(2);
  });

  it("a change still waiting for its read when the last view leaves → the next view never shows the old rows", async () => {
    const first = await mounted([row("m-a", 1)]);
    h.listMembers.mockResolvedValueOnce([row("m-a", 1)]);
    await emit(rosterChanged);
    await emit(rosterChanged);
    expect(h.listMembers).toHaveBeenCalledTimes(2);
    first.unmount();

    h.listMembers.mockResolvedValueOnce([row("m-b", 0)]);
    const seen: unknown[] = [];
    const later = renderHook(() => {
      const roster = useMembers();
      seen.push(roster.members);
      return roster;
    });
    await waitFor(() => expect(later.result.current.members).toEqual([row("m-b", 0)]));
    expect(seen).not.toContainEqual([row("m-a", 1)]);
  });

  it("a load that fails after the old rows were dropped shows the error, not loading forever", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = await mounted([row("m-a", 1)]);
    first.unmount();
    await emit(rosterChanged);
    h.listMembers.mockRejectedValueOnce(new Error("network"));
    const later = renderHook(() => useMembers());
    await waitFor(() => expect(later.result.current).toMatchObject({ members: [], loading: false, error: true }));
    warn.mockRestore();
  });

  it("a load that failed is tried again by the next view to mount, which shows loading meanwhile", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    h.listMembers.mockRejectedValueOnce(new Error("network"));
    const first = renderHook(() => useMembers());
    await waitFor(() => expect(first.result.current.error).toBe(true));
    first.unmount();

    const answer = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(answer.promise);
    const second = renderHook(() => useMembers());
    expect(second.result.current).toMatchObject({ members: [], loading: true, error: false });
    await settle(() => answer.resolve([row("m-a", 0)]));
    expect(second.result.current).toMatchObject({ members: [row("m-a", 0)], loading: false });
    warn.mockRestore();
  });

  it("refetch answers with a list asked for after the call, not with one already on its way", async () => {
    const { result } = await mounted([row("m-a", 1)]);
    const inFlight = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(inFlight.promise);
    await emit(rosterChanged);

    const after = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(after.promise);
    let done = false;
    await settle(() => {
      void result.current.refetch().then(() => (done = true));
    });
    await settle(() => inFlight.resolve([row("m-a", 1)]));
    expect(done).toBe(false);

    await settle(() => after.resolve([row("m-a", 7)]));
    expect(done).toBe(true);
    expect(result.current.members).toEqual([row("m-a", 7)]);
    expect(h.listMembers).toHaveBeenCalledTimes(3);
  });

  it("with no badge on screen a chat event reads nothing, and the first view that draws one brings the numbers up to date", async () => {
    h.listMembers.mockResolvedValueOnce([row("m-a", 1), row("m-b", 0)]);
    const ask = renderHook(() => useMembers({ showsUnread: false }));
    await waitFor(() => expect(ask.result.current.loading).toBe(false));
    await emit(aWroteToOwner);
    await emit(ownerReadA);
    expect(h.listMembers).toHaveBeenCalledTimes(1);
    expect(h.getMember).not.toHaveBeenCalled();

    h.listMembers.mockResolvedValueOnce([row("m-a", 2), row("m-b", 0)]);
    const office = renderHook(() => useMembers());
    await waitFor(() =>
      expect(office.result.current.members).toEqual([row("m-a", 2), row("m-b", 0)]),
    );
    expect(h.listMembers).toHaveBeenCalledTimes(2);
  });

  it("with no badge on screen a chat event that cannot move the owner's count leaves nothing to catch up on", async () => {
    h.listMembers.mockResolvedValueOnce([row("m-a", 1)]);
    const ask = renderHook(() => useMembers({ showsUnread: false }));
    await waitFor(() => expect(ask.result.current.loading).toBe(false));
    await emit({ topic: "chat", names: { id: "c", from: "owner", to: "m-a" }, ids: ["c", "owner", "m-a"] });
    await emit({ topic: "chat", names: { id: "c", from: "m-z", to: "owner" }, ids: ["c", "m-z", "owner"] });
    renderHook(() => useMembers());
    await settle(() => {});
    expect(h.listMembers).toHaveBeenCalledTimes(1);
  });

  it("without a badge a member or role change still reads the list", async () => {
    h.listMembers.mockResolvedValueOnce([row("m-a", 1)]);
    const { result } = renderHook(() => useMembers({ showsUnread: false }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    h.listMembers.mockResolvedValueOnce([row("m-b", 0)]);
    await emit(rosterChanged);
    expect(result.current.members).toEqual([row("m-b", 0)]);
    h.listMembers.mockResolvedValueOnce([row("m-c", 0)]);
    await emit({ topic: "role_def", names: {}, ids: [] });
    expect(result.current.members).toEqual([row("m-c", 0)]);
    expect(h.listMembers).toHaveBeenCalledTimes(3);
  });

  it("another session's login shows none of the previous roster, even from a read still on its way", async () => {
    const { result } = await mounted([row("m-a", 1)]);
    const previousSession = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(previousSession.promise);
    await emit(rosterChanged);

    const nextSession = deferred<Row[]>();
    h.listMembers.mockReturnValueOnce(nextSession.promise);
    await settle(() => setToken("another-owner"));
    expect(result.current).toMatchObject({ members: [], loading: true });
    await settle(() => previousSession.resolve([row("m-secret", 9)]));
    expect(result.current.members).toEqual([]);

    await settle(() => nextSession.resolve([row("m-z", 0)]));
    expect(result.current.members).toEqual([row("m-z", 0)]);
    expect(h.subscriptions).toBe(2);
    clearToken();
  });

  it("an expired session drops the roster at once and asks for nothing until the next login", async () => {
    const { result } = await mounted([row("m-a", 1)]);
    await settle(() => handleUnauthorized());
    expect(result.current).toMatchObject({ members: [], loading: true, error: false });
    expect(h.sseHandler).toBeNull();
    expect(h.listMembers).toHaveBeenCalledTimes(1);
  });

  it("signing out ends the subscription and drops the roster with the last view", async () => {
    const first = await mounted([row("m-a", 1)]);
    act(() => clearToken());
    first.unmount();
    expect(h.sseHandler).toBeNull();

    h.listMembers.mockReturnValueOnce(new Promise(() => {}));
    const next = renderHook(() => useMembers());
    expect(next.result.current).toMatchObject({ members: [], loading: true });
  });
});
