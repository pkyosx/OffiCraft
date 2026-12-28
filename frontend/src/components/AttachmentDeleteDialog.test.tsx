import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { AttachmentUses } from "../api/adapter";
import { mockApiError } from "../api/errorCodes";
import { ApiError } from "../api/errors";
import { I18nProvider } from "../i18n";
import { deferred } from "../test/deferred";
import { AttachmentDeleteDialog } from "./AttachmentDeleteDialog";

const TS = new Date(new Date().getFullYear(), 0, 2, 22, 5).getTime() / 1000;

const uses = (id: string, over: Partial<AttachmentUses> = {}): AttachmentUses => ({
  id,
  filename: `${id}.md`,
  deletable: true,
  reason: "",
  reasonText: "",
  chats: [],
  replyCards: [],
  tasks: [],
  ...over,
});
const inCollection = (id: string) =>
  uses(id, { deletable: false, reason: "collection", reasonText: "in Collection" });

function open(ids: string[]) {
  const calls = { onClose: vi.fn(), onLeave: vi.fn(), onDeleted: vi.fn() };
  const { unmount } = render(
    <I18nProvider>
      <AttachmentDeleteDialog files={ids.map((id) => ({ id, filename: `${id}.md` }))} {...calls} />
    </I18nProvider>,
  );
  return { ...calls, unmount };
}
const title = () => document.querySelector(".confirm-modal__title")!.textContent;
const body = () => document.querySelector(".confirm-modal__body")!.textContent;
const places = () => [...document.querySelectorAll("li")].map((li) => li.textContent);
const confirmButton = () => screen.getByTestId("attachment-delete-confirm") as HTMLButtonElement;
const loaded = () => waitFor(() => expect(confirmButton().disabled).toBe(false));

afterEach(() => vi.restoreAllMocks());

describe("AttachmentDeleteDialog", () => {
  it("cannot delete until the places are known, then lists each of them", async () => {
    let answer!: (u: AttachmentUses[]) => void;
    vi.spyOn(api, "listAttachmentUses").mockReturnValue(new Promise((r) => (answer = r)));
    open(["a"]);
    expect(title()).toBe("刪除「a.md」？");
    expect(body()).toBe("正在查這個檔案出現在哪些地方…");
    expect(confirmButton().disabled).toBe(true);

    const mira = { from: "m1", fromName: "Mira", to: "owner", toName: "", ts: TS };
    await act(async () =>
      answer([
        uses("a", {
          chats: [
            { messageId: "1", ...mira, messageDeleted: false },
            { messageId: "2", ...mira, messageDeleted: true },
            { messageId: "3", from: "m1", fromName: "Mira", to: "m2", toName: "Nova", ts: TS, messageDeleted: false },
          ],
          replyCards: [{ cardId: "rc-1", summary: "可以收下嗎？", side: "question" }],
          tasks: [
            { taskId: "T-400", title: "關卡", artifactId: "ta-1", version: "current" },
            { taskId: "T-400", title: "關卡", artifactId: "ta-1", version: "earlier" },
          ],
        }),
      ]),
    );
    expect(places()).toEqual([
      "聊天：你和 Mira，1/2 22:05",
      "聊天：你和 Mira，1/2 22:05（訊息已刪除）",
      "聊天：Mira 和 Nova，1/2 22:05",
      "請示卡：可以收下嗎？",
      "任務：T-400「關卡」的產物",
      "任務：T-400「關卡」的產物（舊版本）",
    ]);
    expect(confirmButton().disabled).toBe(false);
  });

  it("names the files that stay, links to the Collection and deletes the others", async () => {
    vi.spyOn(api, "listAttachmentUses").mockResolvedValue([uses("a"), inCollection("b"), uses("c")]);
    const remove = vi.spyOn(api, "deleteAttachments").mockResolvedValue();
    const { onLeave, onDeleted } = open(["a", "b", "c"]);
    expect(title()).toBe("刪除這 3 個檔案？");
    expect(body()).toBe("正在查這些檔案出現在哪些地方…");
    await loaded();
    expect(title()).toBe("刪除這 2 個檔案？");
    expect(document.querySelector(".attachment-delete__kept")!.textContent).toBe(
      "不會刪除：b.md它在收藏裡，請先到收藏刪除，再回來這裡刪一次。",
    );
    const link = screen.getByRole("link", { name: "收藏" });
    expect(link.getAttribute("href")).toBe("#shared-docs");
    fireEvent.click(link);
    expect(onLeave).toHaveBeenCalledTimes(1);
    await act(async () => fireEvent.click(confirmButton()));
    expect(remove.mock.calls).toEqual([[["a", "c"]]]);
    expect(onDeleted).toHaveBeenCalledTimes(1);
  });

  it("has no delete to press when nothing chosen can be deleted", async () => {
    vi.spyOn(api, "listAttachmentUses").mockResolvedValue([
      inCollection("a"),
      uses("b", { deletable: false, reason: "not_found", reasonText: "attachment 'b' not found" }),
      uses("c", { deletable: false, reason: "newer", reasonText: "a reason this console does not know" }),
    ]);
    open(["a", "b", "c"]);
    await waitFor(() => expect(title()).toBe("無法刪除"));
    expect(confirmButton().disabled).toBe(true);
    expect([...document.querySelectorAll(".attachment-delete__kept")].map((e) => e.textContent)).toEqual([
      "不會刪除：a.md它在收藏裡，請先到收藏刪除，再回來這裡刪一次。",
      "不會刪除：b.md找不到這個檔案。",
      "不會刪除：c.mda reason this console does not know",
    ]);
  });

  it("says why the places could not be read and offers to read them again instead of deleting", async () => {
    vi.spyOn(api, "listAttachmentUses")
      .mockRejectedValueOnce(mockApiError("http 500", 500, "attachment store unavailable"))
      .mockResolvedValueOnce([uses("a")]);
    const remove = vi.spyOn(api, "deleteAttachments");
    open(["a"]);
    await screen.findByText("查不到檔案出現在哪些地方，所以還不能刪除。 attachment store unavailable");
    expect(confirmButton().textContent).toBe("重試");
    await act(async () => fireEvent.click(confirmButton()));
    expect(confirmButton().textContent).toBe("刪除");
    expect(remove).not.toHaveBeenCalled();
  });

  it("stays open with the reason when the delete fails", async () => {
    vi.spyOn(api, "listAttachmentUses").mockResolvedValue([uses("a")]);
    vi.spyOn(api, "deleteAttachments")
      .mockRejectedValueOnce(mockApiError("http 409", 409, "nothing was deleted: a is in Collection"))
      .mockRejectedValueOnce(mockApiError("http 502", 502, ""))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      // A proxy's error page: no code of the server's own.
      .mockRejectedValueOnce(new ApiError("http 504", 504, "", ""));
    const { onClose, onDeleted } = open(["a"]);
    await loaded();
    const error = () => document.querySelector(".confirm-modal__error")?.textContent;
    await act(async () => fireEvent.click(confirmButton()));
    expect(error()).toBe("刪除失敗，檔案沒有變動。nothing was deleted: a is in Collection");
    await act(async () => fireEvent.click(confirmButton()));
    expect(error()).toBe("刪除失敗，檔案沒有變動。請再試一次。");
    for (let i = 0; i < 2; i += 1) {
      await act(async () => fireEvent.click(confirmButton()));
      expect(error()).toBe("伺服器沒有回應，不確定刪除了沒有。請再試一次。");
    }
    expect(onClose).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
  });

  it("lists what a refusal was about: a file added to the Collection since", async () => {
    vi.spyOn(api, "listAttachmentUses")
      .mockResolvedValueOnce([uses("a"), uses("b")])
      .mockResolvedValueOnce([uses("a"), inCollection("b")]);
    const remove = vi
      .spyOn(api, "deleteAttachments")
      .mockRejectedValueOnce(mockApiError("http 409", 409, "nothing was deleted: b is in Collection"))
      .mockResolvedValueOnce();
    open(["a", "b"]);
    await loaded();
    await act(async () => fireEvent.click(confirmButton()));
    expect(document.querySelector(".confirm-modal__error")!.textContent).toBe(
      "刪除失敗，檔案沒有變動。nothing was deleted: b is in Collection",
    );
    expect(document.querySelector(".attachment-delete__kept")!.textContent).toBe(
      "不會刪除：b.md它在收藏裡，請先到收藏刪除，再回來這裡刪一次。",
    );
    await act(async () => fireEvent.click(confirmButton()));
    expect(remove.mock.calls).toEqual([[["a", "b"]], [["a"]]]);
  });

  it("does not tell its host about an answer that comes after it closed", async () => {
    vi.spyOn(api, "listAttachmentUses").mockResolvedValue([uses("a")]);
    const answer = deferred<void>();
    vi.spyOn(api, "deleteAttachments").mockReturnValue(answer.promise);
    const { onDeleted, unmount } = open(["a"]);
    await loaded();
    fireEvent.click(confirmButton());
    unmount();
    await act(async () => answer.resolve());
    expect(onDeleted).not.toHaveBeenCalled();
  });
});
