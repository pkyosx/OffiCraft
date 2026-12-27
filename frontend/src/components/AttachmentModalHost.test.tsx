import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../api";
import type { AttachmentUses } from "../api/adapter";
import { I18nProvider } from "../i18n";
import { AttachmentModalHost } from "./AttachmentModalHost";
import { Markdown } from "./Markdown";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.restoreAllMocks();
});

const file = (deleted: boolean): AttachmentUses => ({
  id: "att-aaaaaaaaaaaa",
  filename: "計畫.md",
  deletable: true,
  reason: "",
  reasonText: "",
  chats: [],
  replyCards: [],
  tasks: [],
  ...(deleted ? { deleted: { restorableUntil: Date.now() / 1000 + 86400 } } : {}),
});

function openLink(text: string) {
  render(
    <I18nProvider>
      <AttachmentModalHost>
        <Markdown source={`[${text}](/api/chat/attachment/att-aaaaaaaaaaaa)`} />
      </AttachmentModalHost>
    </I18nProvider>,
  );
  fireEvent.click(screen.getByRole("link", { name: text }));
}
const overlay = () => document.body.querySelector<HTMLElement>(".md-preview")!;

// "計畫.md" is read as text; "那份計畫" has no extension, so its type is asked first.
it.each(["計畫.md", "那份計畫"])("says that the file behind the link %s was deleted, and shows it once restored", async (text) => {
  let gone = true;
  globalThis.fetch = vi.fn(async () =>
    gone
      ? new Response(null, { status: 404 })
      : new Response("# 內容", { headers: { "content-type": "text/markdown" } }),
  ) as unknown as typeof fetch;
  vi.spyOn(api, "listAttachmentUses").mockImplementation(async () => [file(gone)]);
  vi.spyOn(api, "restoreAttachments").mockImplementation(async () => void (gone = false));
  openLink(text);
  await waitFor(() => expect(overlay().querySelector(".deleted-file__name")?.textContent).toBe("計畫.md"));
  expect(overlay().textContent).not.toContain("無法載入預覽");
  expect(overlay().querySelectorAll(".md-preview__actions button, .md-preview__actions a")).toHaveLength(1);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "復原 計畫.md" })));
  await screen.findByRole("heading", { name: "內容" });
  expect(screen.getByRole("button", { name: "刪除檔案" })).toBeTruthy();
});

it("keeps the ordinary failure for a file that was not deleted", async () => {
  globalThis.fetch = vi.fn(async () => new Response(null, { status: 404 })) as unknown as typeof fetch;
  const uses = vi.spyOn(api, "listAttachmentUses").mockResolvedValue([file(false)]);
  openLink("計畫.md");
  await waitFor(() => expect(uses).toHaveBeenCalled());
  expect(overlay().textContent).toContain("無法載入預覽");
  expect(overlay().querySelector(".deleted-file")).toBeNull();
});
