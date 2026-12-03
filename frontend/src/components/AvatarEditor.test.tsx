import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../i18n";
import { AvatarEditor, AvatarSettingsButton } from "./AvatarEditor";
import { browserAvatarCodec } from "../lib/avatarFit";
import type { MemberAvatarStateUrls } from "../types";

function renderEditor(
  onUpload = vi.fn(async (_file: File, _state?: string) => {}),
  onRemove = vi.fn(async (_state?: string) => {}),
  src = "",
  stateSrcs?: MemberAvatarStateUrls,
) {
  return {
    ...render(
      <I18nProvider>
        <AvatarEditor
          kind="staff"
          src={src}
          stateSrcs={stateSrcs}
          onUpload={onUpload}
          onRemove={onRemove}
        />
      </I18nProvider>,
    ),
    onUpload,
    onRemove,
  };
}

function slot(view: ReturnType<typeof renderEditor>, label: string) {
  return within(view.getByRole("group", { name: label }));
}

describe("AvatarEditor", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows the default slot and one slot per activity state, empty state slots saying they use the default", () => {
    const view = renderEditor(undefined, undefined, "blob:personal", { waiting: "blob:waiting" });
    const slots = Array.from(view.container.querySelectorAll(".avatar-editor__slot")).map((el) => ({
      label: el.querySelector(".avatar-editor__label")?.textContent,
      image: el.querySelector("img.avatar__img")?.getAttribute("src") ?? null,
      empty: el.querySelector(".avatar-editor__empty") !== null,
      hint: el.querySelector(".avatar-editor__hint")?.textContent ?? null,
      buttons: Array.from(el.querySelectorAll("button")).map((b) => b.textContent),
    }));
    expect(slots).toEqual([
      { label: "預設", image: "blob:personal", empty: false, hint: null, buttons: ["更換", "移除"] },
      { label: "閒置", image: null, empty: true, hint: "沿用預設", buttons: ["上傳"] },
      { label: "等待中", image: "blob:waiting", empty: false, hint: null, buttons: ["更換", "移除"] },
      { label: "工作中", image: null, empty: true, hint: "沿用預設", buttons: ["上傳"] },
    ]);
  });

  it("with defaultOnly shows the default slot alone and uploads an over-limit PNG as a downsized WEBP", async () => {
    vi.spyOn(browserAvatarCodec, "load").mockResolvedValue({
      element: new Image(),
      width: 2000,
      height: 1200,
      release: () => {},
    });
    vi.spyOn(browserAvatarCodec, "encode").mockImplementation(async (_image, _side, _edge, mime) =>
      new Blob([new Uint8Array(50_000)], { type: mime }),
    );
    const onUpload = vi.fn(async (_file: File) => {});
    const view = render(
      <I18nProvider>
        <AvatarEditor kind="owner" defaultOnly onUpload={onUpload} onRemove={vi.fn()} />
      </I18nProvider>,
    );
    fireEvent.change(view.getByLabelText("更換頭像"), {
      target: { files: [new File([new Uint8Array(900_000)], "boss.png", { type: "image/png" })] },
    });
    await waitFor(() => expect(onUpload).toHaveBeenCalledOnce());
    expect([onUpload.mock.calls[0][0].name, onUpload.mock.calls[0][0].type]).toEqual(["boss.webp", "image/webp"]);
    expect(
      Array.from(view.container.querySelectorAll(".avatar-editor__slot")).map((el) => [
        el.querySelector(".avatar-editor__label")?.textContent,
        el.querySelector(".avatar-editor__hint")?.textContent,
      ]),
    ).toEqual([["預設", "沿用主題頭像"]]);
  });

  it("uploads to and removes from the slot it was used on", async () => {
    const view = renderEditor(undefined, undefined, "blob:personal", { busy: "blob:busy" });
    const file = new File([new Uint8Array([0x89, 0x50])], "me.png", { type: "image/png" });

    fireEvent.change(slot(view, "工作中").getByLabelText("更換頭像"), { target: { files: [file] } });
    await waitFor(() => expect(view.onUpload).toHaveBeenLastCalledWith(file, "busy"));
    fireEvent.change(slot(view, "預設").getByLabelText("更換頭像"), { target: { files: [file] } });
    await waitFor(() => expect(view.onUpload).toHaveBeenLastCalledWith(file));
    fireEvent.change(slot(view, "閒置").getByLabelText("更換頭像"), { target: { files: [file] } });
    await waitFor(() => expect(view.onUpload).toHaveBeenLastCalledWith(file, "idle"));

    fireEvent.click(slot(view, "工作中").getByRole("button", { name: "移除" }));
    await waitFor(() => expect(view.onRemove).toHaveBeenLastCalledWith("busy"));
    fireEvent.click(slot(view, "預設").getByRole("button", { name: "移除" }));
    await waitFor(() => expect(view.onRemove).toHaveBeenLastCalledWith());
  });

  it("rejects unsupported files, over-limit GIFs and unreadable over-limit images before calling the API, and passes a GIF of exactly 256 KiB on untouched", async () => {
    vi.spyOn(browserAvatarCodec, "load").mockRejectedValue(new Error("unreadable image"));
    const view = renderEditor();
    const input = slot(view, "預設").getByLabelText("更換頭像");
    fireEvent.change(input, {
      target: {
        files: [new File(["<svg/>"], "x.svg", { type: "image/svg+xml" })],
      },
    });
    expect((await view.findByRole("alert")).textContent).toBe(
      "只支援 PNG、JPEG、WEBP 或 GIF",
    );

    for (const file of [
      new File([new Uint8Array(262145)], "big.png", { type: "image/png" }),
      new File([new Uint8Array(262145)], "big.gif", { type: "image/gif" }),
    ]) {
      fireEvent.change(input, { target: { files: [file] } });
      await waitFor(() =>
        expect(view.queryByRole("alert")?.textContent).toBe("圖片不可超過 256 KiB"),
      );
      fireEvent.change(input, { target: { files: [new File(["<svg/>"], "x.svg", { type: "image/svg+xml" })] } });
      await waitFor(() => expect(view.queryByRole("alert")?.textContent).toBe("只支援 PNG、JPEG、WEBP 或 GIF"));
    }
    expect(view.onUpload).not.toHaveBeenCalled();

    const gif = new File([new Uint8Array(262144)], "wave.gif", { type: "image/gif" });
    fireEvent.change(input, { target: { files: [gif] } });
    await waitFor(() => expect(view.onUpload).toHaveBeenCalledWith(gif));
  });

  it("uploads an over-limit photo as a downsized JPEG within the limit, showing 處理中… meanwhile", async () => {
    let finishEncode!: () => void;
    vi.spyOn(browserAvatarCodec, "load").mockResolvedValue({
      element: new Image(),
      width: 3024,
      height: 4032,
      release: () => {},
    });
    vi.spyOn(browserAvatarCodec, "encode").mockImplementation(
      (_image, _side, _edge, mime) =>
        new Promise((resolve) => {
          finishEncode = () => resolve(new Blob([new Uint8Array(70_000)], { type: mime }));
        }),
    );
    const view = renderEditor();
    const photo = new File([new Uint8Array(3_000_000)], "IMG_0420.JPG", { type: "image/jpeg" });
    fireEvent.change(slot(view, "等待中").getByLabelText("更換頭像"), { target: { files: [photo] } });
    await waitFor(() => expect(slot(view, "等待中").getByRole("button", { name: "處理中…" })).toBeTruthy());
    finishEncode();
    await waitFor(() => expect(view.onUpload).toHaveBeenCalledOnce());
    const [sent, state] = view.onUpload.mock.calls[0];
    expect([sent.name, sent.type, sent.size, state]).toEqual(["IMG_0420.jpg", "image/jpeg", 70_000, "waiting"]);
  });

  it("keeps the visually hidden inputs out of the keyboard tab order", () => {
    const view = renderEditor();
    const tabIndexes = view.getAllByLabelText("更換頭像").map((el) => el.getAttribute("tabindex"));
    expect(tabIndexes).toEqual(["-1", "-1", "-1", "-1"]);
  });

  it("returns focus to the same slot's upload action after removal", async () => {
    const view = renderEditor(undefined, undefined, "", { idle: "blob:idle" });
    const idle = slot(view, "閒置");
    const remove = idle.getByRole("button", { name: "移除" });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(view.onRemove).toHaveBeenCalledWith("idle"));
    const upload = idle.getByRole("button", { name: "更換" });
    await waitFor(() => expect(document.activeElement).toBe(upload));
  });
});

describe("AvatarSettingsButton", () => {
  function renderButton() {
    const onUpload = vi.fn(async (_file: File, _state?: string) => {});
    const onRemove = vi.fn(async (_state?: string) => {});
    const view = render(
      <I18nProvider>
        <AvatarSettingsButton kind="staff" onUpload={onUpload} onRemove={onRemove}>
          <span data-testid="avatar-trigger-surface" />
        </AvatarSettingsButton>
      </I18nProvider>,
    );
    return { ...view, onUpload, onRemove, trigger: view.getByRole("button", { name: "設定頭像" }) };
  }

  it("clicking the avatar surface opens the 頭像 dialog and uploads through its slots", async () => {
    const view = renderButton();
    // The button wraps exactly what the caller passed (the avatar) and nothing else.
    expect(view.trigger.innerHTML).toBe('<span data-testid="avatar-trigger-surface"></span>');
    expect(view.trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".avatar-editor")).toBeNull();

    fireEvent.click(view.getByTestId("avatar-trigger-surface"));
    const dialog = screen.getByRole("dialog", { name: "頭像" });
    expect(view.trigger.getAttribute("aria-expanded")).toBe("true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(
      Array.from(dialog.querySelectorAll(".avatar-editor__label")).map((l) => l.textContent),
    ).toEqual(["預設", "閒置", "等待中", "工作中"]);

    const file = new File([new Uint8Array([0x89, 0x50])], "me.png", { type: "image/png" });
    fireEvent.change(
      within(within(dialog).getByRole("group", { name: "等待中" })).getByLabelText("更換頭像"),
      { target: { files: [file] } },
    );
    await waitFor(() => expect(view.onUpload).toHaveBeenLastCalledWith(file, "waiting"));
  });

  it("closes on Escape and on the close button, returning focus to the avatar", () => {
    const view = renderButton();
    fireEvent.click(view.trigger);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view.trigger);

    fireEvent.click(view.trigger);
    fireEvent.click(screen.getByRole("button", { name: "關閉" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(view.trigger);
  });

  it("closes on a press outside the box but not on one inside it", () => {
    const view = renderButton();
    fireEvent.click(view.trigger);
    const dialog = screen.getByRole("dialog", { name: "頭像" });
    const box = dialog.querySelector(".avatar-settings__box")!;

    fireEvent.pointerDown(box);
    fireEvent.pointerUp(box);
    fireEvent.click(box);
    expect(screen.queryByRole("dialog")).not.toBeNull();

    fireEvent.pointerDown(box);
    fireEvent.pointerUp(dialog);
    fireEvent.click(dialog);
    expect(screen.queryByRole("dialog")).not.toBeNull();

    fireEvent.pointerDown(dialog);
    fireEvent.pointerUp(dialog);
    fireEvent.click(dialog);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
