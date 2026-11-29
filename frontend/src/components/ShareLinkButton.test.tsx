import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, waitFor, screen } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { en } from "../i18n/locales/en";
import { ShareLinkButton } from "./ShareLinkButton";

const LINK = "https://studio.example/diff?before=att-0123456789ab&sig=minted";

function stubClipboard(impl: (text: string) => Promise<void> = async () => {}) {
  const writeText = vi.fn(impl);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
  return writeText;
}

function mount(mint: () => Promise<string>, name = "報告.md") {
  return render(
    <I18nProvider>
      <ShareLinkButton name={name} mint={mint} className="md-preview__share" />
    </I18nProvider>,
  );
}

function openDialog() {
  fireEvent.click(screen.getByRole("button", { name: zh.share.button }));
  return screen.getByTestId("share-link-dialog");
}

describe("ShareLinkButton", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens a dialog that names the file, says who can view, and shows the minted link", async () => {
    const mint = vi.fn(async () => LINK);
    mount(mint);
    expect(mint).not.toHaveBeenCalled();
    expect(screen.queryByTestId("share-link-dialog")).toBeNull();

    const dialog = openDialog();
    expect(dialog.getAttribute("role")).toBe("dialog");
    expect(dialog.querySelector(".confirm-modal__title")?.textContent).toBe("分享「報告.md」");
    expect(dialog.querySelector(".share-link__hint")?.textContent).toBe("拿到連結的人不用登入就能看。");
    expect(screen.getByTestId("share-link-copy").textContent).toBe("複製連結");
    await waitFor(() =>
      expect((screen.getByTestId("share-link-url") as HTMLInputElement).value).toBe(LINK),
    );
    expect(mint).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("share-link-url").hasAttribute("readonly")).toBe(true);
  });

  it("copies the minted link and the button then says 已複製", async () => {
    const writeText = stubClipboard();
    mount(async () => LINK);
    openDialog();
    await waitFor(() =>
      expect((screen.getByTestId("share-link-url") as HTMLInputElement).value).toBe(LINK),
    );
    fireEvent.click(screen.getByTestId("share-link-copy"));
    await waitFor(() => expect(screen.getByTestId("share-link-copy").textContent).toBe("已複製"));
    expect(writeText).toHaveBeenCalledWith(LINK);
    expect(screen.getByTestId("share-link-dialog").querySelector(".confirm-modal__error")).toBeNull();
  });

  it("copy pressed before the mint lands waits for it and copies that link", async () => {
    const writeText = stubClipboard();
    let resolve!: (v: string) => void;
    mount(() => new Promise<string>((r) => (resolve = r)));
    openDialog();
    fireEvent.click(screen.getByTestId("share-link-copy"));
    expect(writeText).not.toHaveBeenCalled();
    resolve(LINK);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK));
    await waitFor(() => expect(screen.getByTestId("share-link-copy").textContent).toBe("已複製"));
  });

  it("a failed mint shows 無法產生連結, copies nothing, and a retry mints again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const writeText = stubClipboard();
    const mint = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValue(LINK);
    mount(mint);
    const dialog = openDialog();
    await waitFor(() =>
      expect(dialog.querySelector(".confirm-modal__error")?.textContent).toBe("無法產生連結"),
    );
    fireEvent.click(screen.getByTestId("share-link-copy"));
    await waitFor(() => expect(mint).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(dialog.querySelector(".confirm-modal__error")?.textContent).toBe("無法產生連結"),
    );
    expect(writeText).not.toHaveBeenCalled();
    expect(screen.getByTestId("share-link-copy").textContent).toBe("複製連結");

    fireEvent.click(screen.getByTestId("share-link-copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK));
    await waitFor(() => expect(screen.getByTestId("share-link-copy").textContent).toBe("已複製"));
    expect(dialog.querySelector(".confirm-modal__error")).toBeNull();
  });

  it("a refused clipboard shows 複製連結失敗 instead of 已複製", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    stubClipboard(async () => {
      throw new Error("denied");
    });
    mount(async () => LINK);
    const dialog = openDialog();
    await waitFor(() =>
      expect((screen.getByTestId("share-link-url") as HTMLInputElement).value).toBe(LINK),
    );
    fireEvent.click(screen.getByTestId("share-link-copy"));
    await waitFor(() =>
      expect(dialog.querySelector(".confirm-modal__error")?.textContent).toBe("複製連結失敗"),
    );
    expect(screen.getByTestId("share-link-copy").textContent).toBe("複製連結");
  });

  it("closes on Esc, on 關閉, and on a backdrop tap but not on a tap inside the box", async () => {
    mount(async () => LINK);

    openDialog();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("share-link-dialog")).toBeNull());

    openDialog();
    fireEvent.click(screen.getByRole("button", { name: "關閉" }));
    expect(screen.queryByTestId("share-link-dialog")).toBeNull();

    const dialog = openDialog();
    const box = dialog.querySelector(".confirm-modal__box")!;
    fireEvent.pointerDown(box);
    fireEvent.pointerUp(box);
    fireEvent.click(box);
    expect(screen.queryByTestId("share-link-dialog")).not.toBeNull();
    fireEvent.pointerDown(dialog);
    fireEvent.pointerUp(dialog);
    fireEvent.click(dialog);
    expect(screen.queryByTestId("share-link-dialog")).toBeNull();
  });

  it("is an icon with a name — no visible text, a real button", () => {
    mount(async () => LINK);
    const button = screen.getByRole("button", { name: zh.share.button });
    expect(button.textContent).toBe("");
    expect(button.querySelector("svg")).toBeTruthy();
    expect(button.getAttribute("title")).toBe("分享");
    expect(button.getAttribute("type")).toBe("button");
  });

  it("ships the dialog wording in both locales", () => {
    expect(`${zh.share.titleLead}a.md${zh.share.titleTail}`).toBe("分享「a.md」");
    expect(`${en.share.titleLead}a.md${en.share.titleTail}`).toBe('Share "a.md"');
    expect([zh.share.hint, zh.share.copy, zh.share.copied]).toEqual([
      "拿到連結的人不用登入就能看。",
      "複製連結",
      "已複製",
    ]);
    expect([en.share.hint, en.share.copy, en.share.copied]).toEqual([
      "Anyone with the link can view it without signing in.",
      "Copy link",
      "Copied",
    ]);
    const failures = (b: typeof zh) => [b.share.mintFailed, b.share.copyFailed];
    for (const b of [zh, en]) {
      expect(new Set(failures(b)).size).toBe(2);
      expect(failures(b)).not.toContain(b.share.copied);
    }
  });
});
