import { afterEach, describe, expect, it, vi } from "vitest";
import { createFreshRead } from "./freshRead";
import { rereadFailed } from "./failedReads";
import { deferred } from "../test/deferred";

type Aspect = "rows" | "unread";

function setup(shown: Aspect[] = ["rows"], spacingMs = 0, maySend = () => Promise.resolve()) {
  const sent: ReturnType<typeof deferred<string>>[] = [];
  const landed: string[] = [];
  const failed = vi.fn();
  let order = 0;
  const read = createFreshRead<Aspect, string>({
    request: () => {
      const d = deferred<string>();
      sent.push(d);
      return d.promise;
    },
    begin: () => ++order,
    onAnswer: (a) => landed.push(a),
    onFailed: failed,
    needs: () => shown,
    maySend,
    spacingMs,
  });
  return { read, sent, landed, failed };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

afterEach(() => void vi.useRealTimers());

describe("createFreshRead", () => {
  it("changes heard while a read is in flight → exactly one more read after it", async () => {
    const { read, sent, landed } = setup();
    read.ensure(["rows"]);
    for (let i = 0; i < 3; i++) {
      read.changed("rows");
      read.ensure(["rows"]);
    }
    expect(sent).toHaveLength(1);

    sent[0].resolve("before the changes");
    await flush();
    expect(sent).toHaveLength(2);

    sent[1].resolve("after the changes");
    await flush();
    expect(sent).toHaveLength(2);
    expect(landed).toEqual(["before the changes", "after the changes"]);
  });

  it("a change only of what nobody shows is not read until somebody asks for it", async () => {
    const { read, sent } = setup();
    read.ensure(["rows", "unread"]);
    sent[0].resolve("a");
    await flush();

    read.changed("unread");
    read.ensure(["rows"]);
    expect(sent).toHaveLength(1);
    read.ensure(["rows", "unread"]);
    expect(sent).toHaveLength(2);
  });

  it("an interrupted connection → a new read at once, and the old answer cannot replace its answer", async () => {
    const { read, sent, landed } = setup();
    read.ensure(["rows"]);
    read.changed("rows");
    read.ensure(["rows"], { interrupted: true });
    expect(sent).toHaveLength(2);

    sent[1].resolve("new");
    await flush();
    sent[0].resolve("old");
    await flush();
    expect(landed).toEqual(["new"]);
    expect(sent).toHaveLength(2);
  });

  it("a failed read is not repeated at once, and the next return to the page repeats it", async () => {
    const { read, sent, landed } = setup();
    read.ensure(["rows"]);
    sent[0].reject(new Error("network"));
    await flush();
    expect(sent).toHaveLength(1);

    rereadFailed();
    expect(sent).toHaveLength(2);
    sent[1].resolve("a");
    await flush();
    rereadFailed();
    expect(sent).toHaveLength(2);
    expect(landed).toEqual(["a"]);
  });

  it("a change heard during a read that then fails → read again without waiting", async () => {
    const { read, sent } = setup();
    read.ensure(["rows"]);
    read.changed("rows");
    read.ensure(["rows"]);
    sent[0].reject(new Error("network"));
    await flush();
    expect(sent).toHaveLength(2);
  });

  it("refresh settles with a read sent after the call, not with the one in flight", async () => {
    const { read, sent } = setup();
    read.ensure(["rows"]);
    const done = vi.fn();
    void read.refresh("rows").then(done);
    sent[0].resolve("before the call");
    await flush();
    expect(done).not.toHaveBeenCalled();
    sent[1].resolve("after the call");
    await flush();
    expect(done).toHaveBeenCalledTimes(1);
  });

  it("a spaced change heard together with another kind → read at once, whichever came first", async () => {
    vi.useFakeTimers();
    const { read, sent } = setup(["rows", "unread"], 2_000);
    const spaced = () => read.changed("rows", { spaced: true });
    const other = () => read.changed("unread");
    spaced();
    read.ensure(["rows", "unread"]);
    sent[0].resolve("a");
    await flush();

    other();
    spaced();
    read.ensure(["rows", "unread"]);
    expect(sent).toHaveLength(2);
    sent[1].resolve("b");
    await flush();

    spaced();
    other();
    read.ensure(["rows", "unread"]);
    expect(sent).toHaveLength(3);
  });

  it("a request never answered → sent once more after five seconds, then counted as failed, and the next change is read at once", async () => {
    vi.useFakeTimers();
    const { read, sent, landed, failed } = setup();
    read.ensure(["rows"]);
    const refreshed = vi.fn();
    read.refresh("rows").catch(refreshed);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(refreshed).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(2);

    read.changed("rows");
    read.ensure(["rows"]);
    expect(sent).toHaveLength(3);
    sent[2].resolve("c");
    await flush();
    expect(landed).toEqual(["c"]);
  });

  it("an answer slower than five seconds is still used, and a page opened meanwhile does not wait for it", async () => {
    vi.useFakeTimers();
    const shown: Aspect[] = ["rows"];
    const { read, sent, landed } = setup(shown);
    read.ensure(["rows"]);
    shown.length = 0;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(sent).toHaveLength(1);
    shown.push("rows");
    read.ensure(["rows"], { atOnce: true });
    expect(sent).toHaveLength(2);

    sent[0].resolve("slow");
    await flush();
    expect(landed).toEqual(["slow"]);
    sent[1].resolve("repeat");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(2);
    expect(landed).toEqual(["slow", "repeat"]);
  });

  it("a view that asks on entering while a read is in flight, for a change heard during it that no mounted view keeps live → one more read after it", async () => {
    const { read, sent, landed } = setup(["rows"]);
    read.ensure(["rows"]);
    sent[0].resolve("a");
    await flush();
    read.changed("rows");
    read.ensure(["rows"]);
    expect(sent).toHaveLength(2);

    read.changed("unread");
    read.ensure(["rows"]);
    read.ensure(["rows", "unread"], { atOnce: true });
    expect(sent).toHaveLength(2);

    sent[1].resolve("b");
    await flush();
    expect(sent).toHaveLength(3);
    sent[2].resolve("c");
    await flush();
    expect(sent).toHaveLength(3);
    expect(landed).toEqual(["a", "b", "c"]);
    expect(read.isFresh("unread")).toBe(true);
  });

  it("five seconds without an answer count from when the request may leave, not from when it was made", async () => {
    vi.useFakeTimers();
    const allowed = deferred<void>();
    const { read, sent } = setup(["rows"], 0, () => allowed.promise);
    read.ensure(["rows"]);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sent).toHaveLength(1);

    allowed.resolve();
    await vi.advanceTimersByTimeAsync(4_999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
  });

  it("what a view asked for on entering fails to load → not read again at once, and the next return to the page reads it", async () => {
    const { read, sent, landed } = setup(["rows"]);
    read.ensure(["rows", "unread"]);
    sent[0].resolve("a");
    await flush();
    read.changed("unread");

    read.ensure(["rows", "unread"], { atOnce: true });
    expect(sent).toHaveLength(2);
    sent[1].reject(new Error("http 500"));
    await flush();
    expect(sent).toHaveLength(2);

    rereadFailed();
    expect(sent).toHaveLength(3);
    sent[2].resolve("b");
    await flush();
    expect(landed).toEqual(["a", "b"]);
    expect(read.isFresh("unread")).toBe(true);
    rereadFailed();
    expect(sent).toHaveLength(3);
  });

  it("the read owed to a view that asked on entering during another read fails → the next return to the page reads it", async () => {
    const { read, sent, landed } = setup(["rows"]);
    read.ensure(["rows", "unread"]);
    sent[0].resolve("a");
    await flush();
    read.changed("rows");
    read.ensure(["rows"]);
    read.changed("unread");
    read.ensure(["rows", "unread"], { atOnce: true });
    sent[1].resolve("b");
    await flush();
    expect(sent).toHaveLength(3);

    sent[2].reject(new Error("http 500"));
    await flush();
    expect(sent).toHaveLength(3);
    rereadFailed();
    expect(sent).toHaveLength(4);
    sent[3].resolve("c");
    await flush();
    expect(landed).toEqual(["a", "b", "c"]);
    expect(read.isFresh("unread")).toBe(true);
  });

  it("somebody waiting on a read held up by one in flight, after a spaced change was just read → it is not held up by the spacing as well", async () => {
    vi.useFakeTimers();
    const { read, sent } = setup(["rows"], 2_000);
    read.ensure(["rows"]);
    sent[0].resolve("a");
    await flush();
    read.changed("rows", { spaced: true });
    read.ensure(["rows"]);
    expect(sent).toHaveLength(2);

    read.changed("rows", { spaced: true });
    read.ensure(["rows"], { atOnce: true });
    expect(sent).toHaveLength(2);
    sent[1].resolve("b");
    await flush();
    expect(sent).toHaveLength(3);
  });

  it("a request that may not leave yet → no error and no second request however long it waits, and it is the one sent once it may leave", async () => {
    vi.useFakeTimers();
    const allowed = deferred<void>();
    const { read, sent, landed, failed } = setup(["rows"], 0, () => allowed.promise);
    const refreshed = vi.fn();
    const refreshFailed = vi.fn();
    read.refresh("rows").then(refreshed, refreshFailed);
    await vi.advanceTimersByTimeAsync(120_000);
    read.ensure(["rows"], { atOnce: true });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(failed).not.toHaveBeenCalled();
    expect(refreshFailed).not.toHaveBeenCalled();
    expect(refreshed).not.toHaveBeenCalled();
    expect(read.inFlight()).toBe(true);
    expect(sent).toHaveLength(1);

    allowed.resolve();
    sent[0].resolve("late");
    await vi.advanceTimersByTimeAsync(0);
    expect(landed).toEqual(["late"]);
    expect(refreshed).toHaveBeenCalledTimes(1);
    expect(failed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(1);
  });

  it("spaced changes → the first is read at once, those after it share one read when the spacing is over", async () => {
    vi.useFakeTimers();
    const { read, sent, landed } = setup(["rows"], 2_000);
    const hear = () => {
      read.changed("rows", { spaced: true });
      read.ensure(["rows"]);
    };
    hear();
    expect(sent).toHaveLength(1);
    sent[0].resolve("a");
    await flush();

    hear();
    await vi.advanceTimersByTimeAsync(1_000);
    hear();
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    sent[1].resolve("b");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(2);
    expect(landed).toEqual(["a", "b"]);
  });

  it("a spaced change heard after the spacing is over but before its timer ran (a busy page) → read at once, and the next spaced change still waits the whole spacing", async () => {
    vi.useFakeTimers();
    const { read, sent } = setup(["rows"], 2_000);
    const hear = () => {
      read.changed("rows", { spaced: true });
      read.ensure(["rows"]);
    };
    hear();
    sent[0].resolve("a");
    await flush();
    await vi.advanceTimersByTimeAsync(1_000);
    hear();
    expect(sent).toHaveLength(1);

    // Moves the clock without running the timer that is due by then.
    vi.setSystemTime(Date.now() + 1_000);
    hear();
    expect(sent).toHaveLength(2);
    sent[1].resolve("b");
    await flush();

    hear();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(sent).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(3);
  });

  it.each<[string, (read: ReturnType<typeof setup>["read"]) => void]>([
    ["another kind of change", (read) => (read.changed("unread"), read.ensure(["rows"]))],
    ["a refresh", (read) => void read.refresh("rows")],
    ["a view that just mounted", (read) => read.ensure(["rows"], { atOnce: true })],
  ])("a spaced change waiting for its read → %s reads at once and covers it", async (_what, act) => {
    vi.useFakeTimers();
    const { read, sent } = setup(["rows"], 2_000);
    read.changed("rows", { spaced: true });
    read.ensure(["rows"]);
    sent[0].resolve("a");
    await flush();
    read.changed("rows", { spaced: true });
    read.ensure(["rows"]);
    expect(sent).toHaveLength(1);

    act(read);
    expect(sent).toHaveLength(2);
    sent[1].resolve("b");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toHaveLength(2);
  });
});
