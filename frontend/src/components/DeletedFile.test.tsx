import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { mockApiError } from "../api/errorCodes";
import { I18nProvider } from "../i18n";
import { DeletedFile } from "./DeletedFile";

const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute).getTime();

function show(restorableUntil: number | null, onRestored?: () => void) {
  return render(
    <I18nProvider>
      <DeletedFile
        attachmentId="att-1"
        filename="計畫.md"
        deletion={{ restorableUntil }}
        onRestored={onRestored}
      />
    </I18nProvider>,
  );
}
const status = () => document.querySelector(".deleted-file__status")!.textContent;
const restoreButton = () => screen.queryByRole("button", { name: "復原 計畫.md" }) as HTMLButtonElement | null;

beforeEach(() => {
  vi.useFakeTimers({ now: at(3, 9) });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DeletedFile", () => {
  it("names the day before which it can be restored, and stops offering it by its own clock", async () => {
    show(at(4, 16, 39) / 1000);
    expect(screen.getByText("計畫.md")).toBeTruthy();
    expect(status()).toBe("檔案已刪除 · 1/4 前可復原");
    expect(restoreButton()).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(at(4, 16, 38) - at(3, 9)));
    expect(restoreButton()).toBeTruthy();
    await act(async () => void vi.advanceTimersByTime(60_000));
    expect(status()).toBe("檔案已刪除");
    expect(restoreButton()).toBeNull();
  });

  it("offers nothing for a file that is gone for good", () => {
    show(null);
    expect(status()).toBe("檔案已刪除");
    expect(restoreButton()).toBeNull();
  });

  it("restores without asking, once, and tells its host", async () => {
    let done!: () => void;
    const restore = vi
      .spyOn(api, "restoreAttachments")
      .mockReturnValue(new Promise<void>((r) => (done = r)));
    const onRestored = vi.fn();
    show(at(4, 9) / 1000, onRestored);
    fireEvent.click(restoreButton()!);
    expect(restoreButton()!.disabled).toBe(true);
    fireEvent.click(restoreButton()!);
    expect(restore.mock.calls).toEqual([[["att-1"]]]);
    expect(onRestored).not.toHaveBeenCalled();
    await act(async () => done());
    expect(onRestored).toHaveBeenCalledTimes(1);
  });

  it("shows the server's reason in place, and can be tried again", async () => {
    vi.spyOn(api, "restoreAttachments").mockRejectedValueOnce(
      mockApiError("http 409", 409, "attachment 'att-1' is not used anywhere any more"),
    );
    show(at(4, 9) / 1000);
    await act(async () => fireEvent.click(restoreButton()!));
    expect(screen.getByRole("alert").textContent).toBe("attachment 'att-1' is not used anywhere any more");
    expect(restoreButton()!.disabled).toBe(false);
  });
});
