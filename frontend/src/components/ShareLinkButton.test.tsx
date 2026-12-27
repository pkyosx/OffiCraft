import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, fireEvent, waitFor, screen, within } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { zh } from "../i18n/locales/zh";
import { en } from "../i18n/locales/en";
import { qrSvg } from "../lib/qrSvg";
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

function stationAt(origin: string) {
  vi.stubGlobal("location", { ...window.location, origin });
}

/** The copy button is an icon: its name and its tooltip say the same. */
const copyName = () => {
  const button = screen.getByTestId("share-link-copy");
  expect(button.textContent).toBe("");
  expect(button.dataset.hint).toBe(button.getAttribute("aria-label"));
  return button.dataset.hint;
};
const qrIcon = () => screen.queryByRole("button", { name: "QR Code" }) as HTMLButtonElement | null;
const hint = () => screen.getByTestId("share-link-dialog").querySelector(".share-link__hint")?.textContent;

/** Which modules are dark: what a camera reads. */
const modules = (svg: string) => svg.match(/<path d="([^"]+)"/)![1];
const shownModules = () => modules(screen.getByTestId("share-link-qr").innerHTML);

async function openMinted(link: string) {
  mount(async () => link);
  openDialog();
  await waitFor(() =>
    expect((screen.getByTestId("share-link-url") as HTMLInputElement).value).toBe(link),
  );
}

describe("ShareLinkButton", () => {
  beforeEach(() => {
    stationAt("https://studio.example");
  });
  afterEach(() => {
    vi.unstubAllGlobals();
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
    expect(dialog.querySelector(".share-link__hint")?.textContent).toBe("任何取得此連結的人皆可檢視，無須登入。");
    expect(copyName()).toBe("複製連結");
    await waitFor(() =>
      expect((screen.getByTestId("share-link-url") as HTMLInputElement).value).toBe(LINK),
    );
    expect(mint).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("share-link-url").hasAttribute("readonly")).toBe(true);
    expect(within(dialog).getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual([
      "關閉",
      "複製連結",
      "QR Code",
    ]);
  });

  it("copies the minted link; the button then says 已複製, and a screen reader hears it", async () => {
    const writeText = stubClipboard();
    mount(async () => LINK);
    openDialog();
    await waitFor(() =>
      expect((screen.getByTestId("share-link-url") as HTMLInputElement).value).toBe(LINK),
    );
    const status = screen.getByRole("status");
    expect(status.textContent).toBe("");
    fireEvent.click(screen.getByTestId("share-link-copy"));
    await waitFor(() => expect(copyName()).toBe("已複製"));
    expect(status).toBe(screen.getByRole("status"));
    expect(status.textContent).toBe("已複製");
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
    await waitFor(() => expect(copyName()).toBe("已複製"));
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
    expect(copyName()).toBe("複製連結");

    fireEvent.click(screen.getByTestId("share-link-copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(LINK));
    await waitFor(() => expect(copyName()).toBe("已複製"));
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
    expect(copyName()).toBe("複製連結");
    fireEvent.click(qrIcon()!);
    expect(shownModules()).toBe(modules(qrSvg(LINK)));
  });

  it("closes on Esc, on ✕, and on a backdrop tap but not on a tap inside the box", async () => {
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

  it("stays open when a drag crosses the edge of the box, either way", async () => {
    await openMinted(LINK);
    const dialog = screen.getByTestId("share-link-dialog");
    const url = screen.getByTestId("share-link-url");
    // The click after such a drag lands on what holds both ends: the backdrop.
    for (const [down, up] of [
      [url, dialog],
      [dialog, url],
    ]) {
      fireEvent.pointerDown(down);
      fireEvent.pointerUp(up);
      fireEvent.click(dialog);
      expect(screen.queryByTestId("share-link-dialog")).toBe(dialog);
    }
  });

  it("the QR Code icon puts the link's code in place of all but the title", async () => {
    await openMinted(LINK);
    expect(screen.getByTestId("share-link-copy").previousElementSibling).toBe(screen.getByTestId("share-link-url"));
    expect(screen.getByTestId("share-link-copy").nextElementSibling).toBe(qrIcon());
    expect([qrIcon()!.textContent, qrIcon()!.dataset.hint]).toEqual(["", "QR Code"]);
    const dialog = screen.getByTestId("share-link-dialog");

    fireEvent.click(qrIcon()!);
    expect(screen.getByRole("dialog", { name: "分享「報告.md」" })).toBe(dialog);
    expect(shownModules()).toBe(modules(qrSvg(LINK)));
    expect(screen.getByRole("img", { name: "QR Code" })).toBeTruthy();
    expect(dialog.textContent).toBe("分享「報告.md」");
    expect(dialog.querySelector("input")).toBeNull();
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((b) => [b.getAttribute("aria-label"), (b as HTMLElement).dataset.hint])).toEqual([
      ["返回", "返回"],
      ["關閉", "關閉"],
    ]);
    expect(document.activeElement).toBe(buttons[0]);
  });

  it("back returns to the link with focus on the QR Code icon", async () => {
    await openMinted(LINK);
    expect(document.activeElement).not.toBe(qrIcon());
    fireEvent.click(qrIcon()!);
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(screen.queryByTestId("share-link-qr")).toBeNull();
    expect((screen.getByTestId("share-link-url") as HTMLInputElement).value).toBe(LINK);
    expect(hint()).toBe("任何取得此連結的人皆可檢視，無須登入。");
    expect(screen.getByRole("dialog", { name: "分享「報告.md」" })).toBeTruthy();
    expect(document.activeElement).toBe(qrIcon());
  });

  it.each([
    ["✕", () => fireEvent.click(screen.getByRole("button", { name: "關閉" }))],
    ["Esc", () => fireEvent.keyDown(window, { key: "Escape" })],
    [
      "a backdrop tap",
      () => {
        const dialog = screen.getByTestId("share-link-dialog");
        fireEvent.pointerDown(dialog);
        fireEvent.pointerUp(dialog);
        fireEvent.click(dialog);
      },
    ],
  ])("%s closes the QR view and the dialog together, and focus returns to the share icon", async (_, close) => {
    await openMinted(LINK);
    fireEvent.click(qrIcon()!);
    close();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "分享" }));

    openDialog();
    expect(screen.getByTestId("share-link-url")).toBeTruthy();
    expect(screen.queryByTestId("share-link-qr")).toBeNull();
  });

  it("the QR Code icon is disabled until the link is there", async () => {
    let resolve!: (v: string) => void;
    mount(() => new Promise<string>((r) => (resolve = r)));
    openDialog();
    expect(qrIcon()!.disabled).toBe(true);
    resolve(LINK);
    await waitFor(() => expect(qrIcon()!.disabled).toBe(false));
  });

  it("the QR Code icon stays disabled when the mint failed, and the dialog still says why", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    mount(async () => {
      throw new Error("boom");
    });
    const dialog = openDialog();
    await waitFor(() =>
      expect(dialog.querySelector(".confirm-modal__error")?.textContent).toBe("無法產生連結"),
    );
    expect(qrIcon()!.disabled).toBe(true);
    fireEvent.click(qrIcon()!);
    expect(screen.queryByTestId("share-link-qr")).toBeNull();
    expect(hint()).toBe("任何取得此連結的人皆可檢視，無須登入。");
  });

  it.each(["http://localhost:7755", "http://127.0.0.1:7755"])(
    "at %s there is no QR Code icon and the hint says only this computer can open the link",
    async (origin) => {
      stationAt(origin);
      await openMinted(`${origin}/api/chat/attachment/att-0123456789ab?sig=minted`);
      expect(qrIcon()).toBeNull();
      expect(hint()).toBe("此連結僅能在這台電腦上開啟。");
      expect(copyName()).toBe("複製連結");
    },
  );

  it("offers a QR code up to 69 modules a side; a longer link is only shown and copied", async () => {
    await openMinted(LINK.padEnd(331, "x"));
    fireEvent.click(qrIcon()!);
    // 69 modules and a quiet zone of 4 on each side.
    expect(screen.getByRole("img", { name: "QR Code" }).getAttribute("viewBox")).toBe("0 0 77 77");
    cleanup();

    for (const length of [332, 5000]) {
      const writeText = stubClipboard();
      const link = LINK.padEnd(length, "x");
      await openMinted(link);
      expect(qrIcon()).toBeNull();
      expect(screen.getByTestId("share-link-dialog").querySelector(".confirm-modal__body")!.textContent).toBe(
        "任何取得此連結的人皆可檢視，無須登入。",
      );
      fireEvent.click(screen.getByTestId("share-link-copy"));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(link));
      cleanup();
    }
  });

  it("is an icon with a name — no visible text, a real button", () => {
    mount(async () => LINK);
    const button = screen.getByRole("button", { name: zh.share.button });
    expect(button.textContent).toBe("");
    expect(button.querySelector("svg")).toBeTruthy();
    expect(button.getAttribute("data-hint")).toBe("分享");
    expect(button.getAttribute("type")).toBe("button");
  });

  it("ships the dialog wording in both locales", () => {
    expect(`${zh.share.titleLead}a.md${zh.share.titleTail}`).toBe("分享「a.md」");
    expect(`${en.share.titleLead}a.md${en.share.titleTail}`).toBe('Share "a.md"');
    expect([zh.share.hint, zh.share.hintThisComputer, zh.share.copy, zh.share.copied]).toEqual([
      "任何取得此連結的人皆可檢視，無須登入。",
      "此連結僅能在這台電腦上開啟。",
      "複製連結",
      "已複製",
    ]);
    expect([en.share.hint, en.share.hintThisComputer, en.share.copy, en.share.copied]).toEqual([
      "Anyone with this link can view it. No sign-in required.",
      "This link only opens on this computer.",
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
