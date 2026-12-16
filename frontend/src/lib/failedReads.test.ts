import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/errors";
import { rereadFailed, watchFailedReads } from "./failedReads";
import { deferred } from "../test/deferred";

async function settled(read: Promise<unknown>) {
  await read.catch(() => {});
  await Promise.resolve();
}

describe("watchFailedReads", () => {
  it("only the read that failed is sent again, once", async () => {
    const [failed, fine] = [vi.fn(), vi.fn()];
    await settled(watchFailedReads(failed).watch(Promise.reject(new Error("network"))));
    await settled(watchFailedReads(fine).watch(Promise.resolve()));

    rereadFailed();
    rereadFailed();
    expect(failed).toHaveBeenCalledTimes(1);
    expect(fine).not.toHaveBeenCalled();
  });

  it("a later answer settles the failure", async () => {
    const again = vi.fn();
    const reads = watchFailedReads(again);
    await settled(reads.watch(Promise.reject(new Error("network"))));
    await settled(reads.watch(Promise.resolve()));
    rereadFailed();
    expect(again).not.toHaveBeenCalled();
  });

  it("an answer to a read sent before the failed one does not settle it", async () => {
    const again = vi.fn();
    const reads = watchFailedReads(again);
    const older = deferred<string>();
    const olderRead = reads.watch(older.promise);
    await settled(reads.watch(Promise.reject(new Error("network"))));
    older.resolve("from before the change");
    await settled(olderRead);
    rereadFailed();
    expect(again).toHaveBeenCalledTimes(1);
  });

  it("a read failing after a later one answered is not sent again", async () => {
    const again = vi.fn();
    const reads = watchFailedReads(again);
    const older = deferred<string>();
    const olderRead = reads.watch(older.promise);
    await settled(reads.watch(Promise.resolve()));
    older.reject(new Error("network"));
    await settled(olderRead);
    rereadFailed();
    expect(again).not.toHaveBeenCalled();
  });

  it("land: an answer or a failure overtaken by a later answer is dropped quietly", async () => {
    const reads = watchFailedReads(() => {});
    const shown: string[] = [];
    const show = (answer: string) => void shown.push(answer);
    const [slow, broken] = [deferred<string>(), deferred<string>()];
    const overtaken = [reads.land(slow.promise, show), reads.land(broken.promise, show)];
    await reads.land(Promise.resolve("newest"), show);
    slow.resolve("older");
    broken.reject(new Error("network"));
    await Promise.all(overtaken);
    expect(shown).toEqual(["newest"]);
  });

  it("land: an older answer still shows when the later read failed, and that failure reaches the caller", async () => {
    const reads = watchFailedReads(() => {});
    const shown: string[] = [];
    const older = deferred<string>();
    const olderRead = reads.land(older.promise, (answer) => shown.push(answer));
    await expect(
      reads.land(Promise.reject(new Error("network")), (answer: string) => shown.push(answer)),
    ).rejects.toThrow("network");
    older.resolve("older");
    await olderRead;
    expect(shown).toEqual(["older"]);
  });

  it("land: an older answer does not bring back what the server has since said is not there", async () => {
    const again = vi.fn();
    const reads = watchFailedReads(again);
    const shown: string[] = [];
    const older = deferred<string>();
    const olderRead = reads.land(older.promise, (answer) => shown.push(answer));
    await expect(
      reads.land(Promise.reject(new ApiError("", 404, "", "")), (answer: string) => shown.push(answer)),
    ).rejects.toMatchObject({ status: 404 });
    older.resolve("from before it was deleted");
    await olderRead;
    expect(shown).toEqual([]);
    rereadFailed();
    expect(again).not.toHaveBeenCalled();
  });

  it("the server saying there is no such thing is an answer; any other refusal is a failure", async () => {
    const [missing, broken] = [vi.fn(), vi.fn()];
    await settled(watchFailedReads(missing).watch(Promise.reject(new ApiError("", 404, "", ""))));
    await settled(watchFailedReads(broken).watch(Promise.reject(new ApiError("", 500, "", ""))));
    rereadFailed();
    expect(missing).not.toHaveBeenCalled();
    expect(broken).toHaveBeenCalledTimes(1);
  });

  it("a view that is gone asks for nothing, whether its read failed before or after it left", async () => {
    const again = vi.fn();
    const before = watchFailedReads(again);
    await settled(before.watch(Promise.reject(new Error("network"))));
    before.stop();
    const after = watchFailedReads(again);
    const late = deferred<string>();
    const lateRead = after.watch(late.promise);
    after.stop();
    late.reject(new Error("network"));
    await settled(lateRead);
    rereadFailed();
    expect(again).not.toHaveBeenCalled();
  });

  it("one re-read that throws does not stop the others", async () => {
    const report = vi.spyOn(console, "error").mockImplementation(() => {});
    const other = vi.fn();
    const broken = watchFailedReads(() => {
      throw new Error("broken");
    });
    await settled(broken.watch(Promise.reject(new Error("network"))));
    await settled(watchFailedReads(other).watch(Promise.reject(new Error("network"))));
    rereadFailed();
    expect(other).toHaveBeenCalledTimes(1);
    report.mockRestore();
  });
});
