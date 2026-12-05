// M2-5 multi-attachment chat: one message may carry MULTIPLE files/images.
// Covers the composer staging list (pick several / paste several / drop), the
// count cap notice, the send payload (ALL staged attachments ride the SAME
// message), the per-message multi-attachment rendering, and the M2-4 composer
// lock interaction (a locked composer stages nothing — not even via drop).

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, fireEvent, waitFor, act } from "@testing-library/react";
import { I18nProvider } from "../i18n";
import { ChatArea } from "./ChatArea";
import type { Member } from "../types";
import type { ChatAttachmentInput, ChatMessage } from "../api/adapter";
import { api } from "../api";
import {
  resetChatDrafts,
  updateChatDraftAttachments,
} from "../lib/chatDraftStore";
import { resetOutgoing } from "../lib/outbox";
import { hasRegisteredUnsavedWork } from "../lib/unsavedInput";

let messages: ChatMessage[] = [];
const send = vi.fn<
  (
    body: string,
    attachments?: ChatAttachmentInput[],
    replyTo?: string,
    replyExcerpt?: string,
    onPosted?: (id: string) => void,
  ) => Promise<void>
>(() => Promise.resolve());

vi.mock("../hooks/useChat", () => ({
  useChat: () => ({
    messages,
    peerLastReadTs: 0,
    send,
    markRead: vi.fn(() => Promise.resolve()),
  }),
}));

function mkMember(lifecycle: Member["lifecycle"]): Member {
  return {
    id: "m1",
    name: "Mira",
    role: "assistant",
    status: lifecycle === "online" ? "online" : "offline",
    lifecycle,
    model: "opus",
    effort: "medium",
    kind: "staff",
    desiredMachineId: "",
    machine: null,
    account: null,
    contextPct: null,
    estimatedCost: null,
    bankedCost: null,
    terminalAttachCommand: "tmux -L officraft attach -t member-m1",
    refocusSince: null,
    lastOp: "",
    lastOpOk: null,
    lastOpLog: "",
    lastOpAt: null,
    unreadCount: 0,
  };
}

function renderChat(member: Member = mkMember("online")) {
  return render(
    <I18nProvider>
      <ChatArea member={member} />
    </I18nProvider>,
  );
}

function pngFile(name: string): File {
  // A tiny fake png — content doesn't matter for staging, only type/size.
  return new File([new Uint8Array([137, 80, 78, 71])], name, {
    type: "image/png",
  });
}

function txtFile(name: string): File {
  return new File(["hello"], name, { type: "text/plain" });
}

function movFile(name: string): File {
  return new File(["moov"], name, { type: "video/quicktime" });
}

/** Count staged preview tiles (image thumbs + file chips). */
function previewCount(container: HTMLElement): number {
  return container.querySelectorAll(
    ".chat__preview-thumb, .chat__preview-file",
  ).length;
}

/** A file of `bytes` without allocating them: staging and the progress text
 * only read `size`. */
function bigFile(name: string, bytes: number): File {
  const f = txtFile(name);
  Object.defineProperty(f, "size", { value: bytes });
  return f;
}

function outgoingRows(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-testid="outgoing-message"]'));
}

function ownMessage(id: string, body: string, attachmentIds: string[]): ChatMessage {
  return {
    id,
    from: "owner",
    to: "m1",
    body,
    ts: Date.now() / 1000,
    replyCardId: null,
    attachments: attachmentIds.map((a) => ({
      id: a,
      url: `/api/chat/attachment/${a}`,
      filename: "rec.mov",
      mime: "video/quicktime",
      isImage: false,
    })),
  };
}

describe("ChatArea multi-attachment composer", () => {
  beforeEach(() => {
    messages = [];
    send.mockReset();
    send.mockImplementation(() => Promise.resolve());
    resetOutgoing();
    resetChatDrafts();
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("offers images, videos and documents to the picker and stages SEVERAL picked files at once", async () => {
    const { container } = renderChat();
    const input = container.querySelector(
      ".chat__file-input",
    ) as HTMLInputElement;
    expect(input).toBeTruthy();
    expect(input.multiple).toBe(true);
    expect(input.accept).toBe(
      "image/*,video/*,.pdf,.txt,.log,.csv,.json,.md,.zip,.doc,.docx,.xls,.xlsx,.ppt,.pptx",
    );

    fireEvent.change(input, {
      target: { files: [pngFile("a.png"), txtFile("b.txt"), movFile("IMG_0001.MOV")] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(3));
    // Mixed kinds: one image thumb + two file chips.
    expect(container.querySelectorAll(".chat__preview-thumb").length).toBe(1);
    expect(container.querySelectorAll(".chat__preview-file").length).toBe(2);
  });

  it("stages EVERY pasted image on a multi-image clipboard, naming a nameless one so it stays an image", async () => {
    const { container } = renderChat();
    const input = container.querySelector(".chat__input") as HTMLTextAreaElement;
    const items = [pngFile("p1.png"), pngFile("")].map((f) => ({
      type: f.type,
      getAsFile: () => f,
    }));
    fireEvent.paste(input, { clipboardData: { items } });
    await waitFor(() => expect(previewCount(container)).toBe(2));
    expect(container.querySelectorAll(".chat__preview-thumb").length).toBe(2);

    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockImplementation(async (_file, name) => `att-${name}`);
    fireEvent.click(container.querySelector(".chat__send") as HTMLElement);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls.map(([, name]) => name)).toEqual(["p1.png", "pasted-image.png"]);
    expect(send.mock.calls[0][1]).toEqual([{ id: "att-p1.png" }, { id: "att-pasted-image.png" }]);
  });

  it("uploads each staged file's own bytes, then sends ALL of them on ONE message, and clears the stage at once", async () => {
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockImplementation(async (_file, name) => `att-${name}`);
    const { container } = renderChat();
    const a = pngFile("a.png");
    const b = txtFile("b.txt");
    fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [a, b] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(2));

    const draft = container.querySelector(".chat__input") as HTMLTextAreaElement;
    fireEvent.change(draft, { target: { value: "here you go" } });
    fireEvent.click(container.querySelector(".chat__send") as HTMLElement);
    expect(previewCount(container)).toBe(0);
    expect(draft.value).toBe("");

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(upload.mock.calls.map(([file, name]) => [file, name])).toEqual([
      [a, "a.png"],
      [b, "b.txt"],
    ]);
    expect(send.mock.calls[0].slice(0, 4)).toEqual([
      "here you go",
      [{ id: "att-a.png" }, { id: "att-b.txt" }],
      undefined,
      undefined,
    ]);
  });

  it("shows a sending message at the bottom whose upload rings advance with each file's upload, with the file's name and total size, an image's thumbnail, and 傳送中… in the time's place", async () => {
    let progress: (sent: number) => void = () => {};
    vi.spyOn(api, "uploadAttachment").mockImplementation((_file, _name, onProgress) => {
      progress = onProgress!;
      return new Promise<string>(() => {});
    });
    messages = [ownMessage("c-1", "之前的", [])];
    const { container } = renderChat();
    fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [bigFile("screen-recording-1205.mov", 50646630), pngFile("shot.png")] },
    });
    await waitFor(() =>
      expect(container.querySelector(".chat__preview-image")?.getAttribute("src")).toBe(
        "data:image/png;base64,iVBORw==",
      ),
    );
    fireEvent.change(container.querySelector(".chat__input") as HTMLTextAreaElement, {
      target: { value: "錄好的螢幕錄影" },
    });
    fireEvent.click(container.querySelector(".chat__send") as HTMLElement);
    act(() => progress(21286093));
    const ringValues = () =>
      Array.from(outgoingRows(container)[0].querySelectorAll('[role="progressbar"]')).map((r) => [
        r.getAttribute("aria-label"),
        r.getAttribute("aria-valuenow"),
      ]);
    expect(ringValues()).toEqual([
      ["screen-recording-1205.mov", "42"],
      ["shot.png", "0"],
    ]);
    act(() => progress(48000000));
    expect(ringValues()).toEqual([
      ["screen-recording-1205.mov", "94"],
      ["shot.png", "0"],
    ]);

    const rows = Array.from(container.querySelectorAll<HTMLElement>(".chat__messages [data-msg-id]"));
    expect(rows.map((r) => r.dataset.msgId)).toEqual(["c-1", "out-" + rows[1].dataset.msgId!.slice(4)]);
    const row = outgoingRows(container)[0];
    expect(row.dataset.state).toBe("sending");
    expect(row.querySelector('[data-testid="outgoing-sending"]')?.textContent).toBe("傳送中…");
    expect(row.querySelector('[data-testid="outgoing-file"]')?.textContent).toBe(
      "screen-recording-1205.mov48.3 MB",
    );
    expect(row.querySelector("img.chat__msg-image")?.getAttribute("src")).toBe(
      "data:image/png;base64,iVBORw==",
    );
    expect(send).not.toHaveBeenCalled();
  });

  it("replaces the sending message with the stored one, never showing both", async () => {
    vi.spyOn(api, "uploadAttachment").mockResolvedValue("att-1");
    const view = renderChat();
    send.mockImplementation((_body, _atts, _rt, _ex, onPosted) => {
      messages = [ownMessage("c-9", "here you go", ["att-1"])];
      onPosted!("c-9");
      return new Promise<void>(() => {});
    });
    fireEvent.change(view.container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [txtFile("rec.mov")] },
    });
    await waitFor(() => expect(previewCount(view.container)).toBe(1));
    fireEvent.change(view.container.querySelector(".chat__input") as HTMLTextAreaElement, {
      target: { value: "here you go" },
    });
    fireEvent.click(view.container.querySelector(".chat__send") as HTMLElement);

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(
      Array.from(view.container.querySelectorAll<HTMLElement>(".chat__messages [data-msg-id]")).map(
        (r) => r.dataset.msgId,
      ),
    ).toEqual(["c-9"]);
  });

  it.each([["upload"], ["post"]])(
    "leaving the room during the %s and coming back after it lands shows the message once, with nothing left sending or unsaved",
    async (phase) => {
      let finishUpload: (id: string) => void = () => {};
      vi.spyOn(api, "uploadAttachment").mockImplementation(
        () => new Promise<string>((r) => (finishUpload = r)),
      );
      let finishPost: () => void = () => {};
      send.mockImplementation(async (_body, _atts, _rt, _ex, onPosted) => {
        if (phase === "post") await new Promise<void>((r) => (finishPost = r));
        onPosted!("c-9");
      });
      const view = renderChat();
      fireEvent.change(view.container.querySelector(".chat__file-input") as HTMLInputElement, {
        target: { files: [txtFile("rec.mov")] },
      });
      await waitFor(() => expect(previewCount(view.container)).toBe(1));
      fireEvent.click(view.container.querySelector(".chat__send") as HTMLElement);
      await waitFor(() => expect(outgoingRows(view.container)).toHaveLength(1));

      if (phase === "upload") view.unmount();
      await act(async () => finishUpload("att-1"));
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      if (phase === "post") {
        view.unmount();
        await act(async () => finishPost());
      }
      messages = [ownMessage("c-9", "", ["att-1"])];

      const back = renderChat();
      await waitFor(() => expect(hasRegisteredUnsavedWork()).toBe(false));
      expect(outgoingRows(back.container)).toEqual([]);
      expect(
        Array.from(back.container.querySelectorAll<HTMLElement>(".chat__messages [data-msg-id]")).map(
          (r) => r.dataset.msgId,
        ),
      ).toEqual(["c-9"]);
    },
  );

  it("a sent message that never reaches the thread stops showing as sending after 10 seconds", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      vi.spyOn(api, "uploadAttachment").mockResolvedValue("att-1");
      send.mockImplementation(async (_body, _atts, _rt, _ex, onPosted) => onPosted!("c-9"));
      const { container } = renderChat();
      fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
        target: { files: [txtFile("rec.mov")] },
      });
      await waitFor(() => expect(previewCount(container)).toBe(1));
      fireEvent.click(container.querySelector(".chat__send") as HTMLElement);
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(outgoingRows(container).map((r) => r.dataset.state)).toEqual(["sending"]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(outgoingRows(container)).toEqual([]);
      expect(hasRegisteredUnsavedWork()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a failed upload marks the message not sent with the resend button, and a resend delivers it", async () => {
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValue("att-2");
    const { container } = renderChat();
    fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [bigFile("rec.mov", 50646630)] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(1));
    fireEvent.click(container.querySelector(".chat__send") as HTMLElement);

    const resend = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>('[data-testid="outgoing-resend"]');
      if (!el) throw new Error("not failed yet");
      return el;
    });
    expect(resend.getAttribute("aria-label")).toBe("重新傳送");
    expect(outgoingRows(container)[0].querySelector('[data-testid="outgoing-file"]')?.textContent).toBe(
      "rec.mov未送出 · 48.3 MB",
    );
    expect(send).not.toHaveBeenCalled();

    fireEvent.click(resend);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send.mock.calls[0][1]).toEqual([{ id: "att-2" }]);
    expect(upload).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(outgoingRows(container)).toEqual([]));
  });

  it("resending a message whose file already uploaded sends the message again without uploading the file again", async () => {
    const upload = vi.spyOn(api, "uploadAttachment").mockResolvedValue("att-3");
    vi.spyOn(api, "listChatAttachments").mockResolvedValue([]);
    send.mockRejectedValueOnce(new Error("http 502"));
    const { container } = renderChat();
    fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [txtFile("rec.mov")] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(1));
    fireEvent.click(container.querySelector(".chat__send") as HTMLElement);
    const resend = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>('[data-testid="outgoing-resend"]');
      if (!el) throw new Error("not failed yet");
      return el;
    });

    fireEvent.click(resend);
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1][1]).toEqual([{ id: "att-3" }]);
    expect(upload).toHaveBeenCalledTimes(1);
  });

  it("a resend finds the message already stored with the same file and sends nothing more", async () => {
    vi.spyOn(api, "uploadAttachment").mockResolvedValue("att-4");
    const gallery = vi
      .spyOn(api, "listChatAttachments")
      .mockResolvedValue(
        ownMessage("c-4", "", ["att-4"]).attachments.map((a) => ({
          ...a,
          messageId: "c-4",
          from: "owner",
          fromName: "",
          to: "m1",
          ts: Date.now() / 1000,
        })),
      );
    send.mockRejectedValueOnce(new Error("timeout"));
    const { container } = renderChat();
    fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [txtFile("rec.mov")] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(1));
    fireEvent.click(container.querySelector(".chat__send") as HTMLElement);
    const resend = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>('[data-testid="outgoing-resend"]');
      if (!el) throw new Error("not failed yet");
      return el;
    });

    fireEvent.click(resend);
    await waitFor(() => expect(outgoingRows(container)).toEqual([]));
    expect(gallery.mock.calls).toEqual([["m1"]]);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("deleting a failed message from its toolbar only takes it off the screen", async () => {
    vi.spyOn(api, "uploadAttachment").mockRejectedValue(new Error("network"));
    const { container } = renderChat();
    fireEvent.change(container.querySelector(".chat__input") as HTMLTextAreaElement, {
      target: { value: "沒送出去" },
    });
    fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [txtFile("rec.mov")] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(1));
    fireEvent.click(container.querySelector(".chat__send") as HTMLElement);
    const del = await waitFor(() => {
      const el = container.querySelector<HTMLButtonElement>('[data-testid="outgoing-message"] .chat__msg-delete');
      if (!el) throw new Error("not failed yet");
      return el;
    });

    fireEvent.click(del);
    expect(outgoingRows(container)).toEqual([]);
    expect((container.querySelector(".chat__input") as HTMLTextAreaElement).value).toBe("");
    expect(send).not.toHaveBeenCalled();
  });

  it("removes ONE staged attachment without touching its siblings", async () => {
    const { container } = renderChat();
    const fileInput = container.querySelector(
      ".chat__file-input",
    ) as HTMLInputElement;
    fireEvent.change(fileInput, {
      target: { files: [txtFile("keep.txt"), txtFile("drop.txt")] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(2));

    const chips = container.querySelectorAll(".chat__preview-file");
    const dropChip = Array.from(chips).find((c) =>
      c.textContent?.includes("drop.txt"),
    ) as HTMLElement;
    fireEvent.click(
      dropChip.querySelector(".chat__preview-remove--inline") as HTMLElement,
    );
    await waitFor(() => expect(previewCount(container)).toBe(1));
    expect(container.textContent).toContain("keep.txt");
    expect(container.textContent).not.toContain("drop.txt");
  });

  it("caps the staged count at 10 and surfaces a notice for the overflow", async () => {
    const { container } = renderChat();
    const fileInput = container.querySelector(
      ".chat__file-input",
    ) as HTMLInputElement;
    const files = Array.from({ length: 11 }, (_, i) => txtFile(`f${i}.txt`));
    fireEvent.change(fileInput, { target: { files } });
    await waitFor(() => expect(previewCount(container)).toBe(10));
    // The 11th is refused with a visible too-many notice.
    const err = container.querySelector(".chat__preview-error");
    expect(err).toBeTruthy();
    expect(err?.textContent).toContain("10");
  });

  it("refuses a picked video over 100 MB with a too-large notice that stays while the rest of the pick stages and clears on the next pick", async () => {
    const { container } = renderChat();
    const tooLarge = movFile("RPReplay_Final1.MOV");
    Object.defineProperty(tooLarge, "size", { value: 100 * 1024 * 1024 + 1 });
    const atLimit = movFile("IMG_0002.MOV");
    Object.defineProperty(atLimit, "size", { value: 100 * 1024 * 1024 });
    fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [tooLarge, atLimit, txtFile("notes.txt")] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(2));
    expect(container.querySelector(".chat__preview-error")?.textContent).toBe(
      "檔案太大（上限 100 MB）",
    );

    fireEvent.change(container.querySelector(".chat__file-input") as HTMLInputElement, {
      target: { files: [txtFile("later.txt")] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(3));
    expect(container.querySelector(".chat__preview-error")).toBeNull();
  });

  it("refuses to SEND an over-cap draft, and says why (R11-3)", async () => {
    // A draft is allowed over the cap — a file already read is data somebody is
    // holding, not a rule to enforce (R10-3). What that used to buy was worse
    // than the loss it replaced: the send button was lit, the server 400'd the
    // send, and this app has no toast, no error row and no rejection reporter,
    // so every press did nothing with nothing on screen to explain it.
    resetChatDrafts();
    updateChatDraftAttachments("m1", () =>
      Array.from({ length: 12 }, (_, i) => ({
        key: `k${i}`,
        file: new Blob(["hi"]),
        previewUri: "",
        filename: `f${i}.txt`,
        size: 2,
        isImage: false,
      })),
    );
    const { container } = renderChat();

    // Every file the owner left is still there — nothing was destroyed.
    await waitFor(() => expect(previewCount(container)).toBe(12));
    expect(
      (container.querySelector(".chat__send") as HTMLButtonElement).disabled,
    ).toBe(true);
    const err = container.querySelector(".chat__preview-error");
    expect(err?.textContent).toContain("10");

    // Removing the overflow makes it sendable again — the notice is a way out,
    // not a dead end.
    const removes = container.querySelectorAll(".chat__preview-remove");
    fireEvent.click(removes[0]);
    fireEvent.click(removes[1]);
    await waitFor(() => expect(previewCount(container)).toBe(10));
    expect(
      (container.querySelector(".chat__send") as HTMLButtonElement).disabled,
    ).toBe(false);
    expect(container.querySelector(".chat__preview-error")).toBeNull();
  });

  it("stages dropped files (drag-drop onto the chat window)", async () => {
    const { container } = renderChat();
    const chat = container.querySelector(".chat") as HTMLElement;
    fireEvent.drop(chat, {
      dataTransfer: { files: [pngFile("d.png"), txtFile("d.txt")] },
    });
    await waitFor(() => expect(previewCount(container)).toBe(2));
  });
});

describe("ChatArea multi-attachment vs composer lock (M2-4)", () => {
  beforeEach(() => {
    messages = [];
    send.mockClear();
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("locked composer offers NO attach affordances at all", () => {
    // T-94c1: offline/stopped are now UNLOCKED (typable + queue); only
    // waking/stopping stay locked, so this "locked" test uses `stopping`.
    const { container } = renderChat(mkMember("stopping"));
    expect(container.querySelector(".chat__composer-locked")).toBeTruthy();
    expect(container.querySelector(".chat__attach")).toBeNull();
    expect(container.querySelector(".chat__file-input")).toBeNull();
    expect(container.querySelector(".chat__input")).toBeNull();
  });

  it("a drop while locked stages NOTHING (still empty once unlocked)", async () => {
    // T-94c1: `stopping` is the locked state now (offline/stopped unlocked).
    const { container, rerender } = renderChat(mkMember("stopping"));
    const chat = container.querySelector(".chat") as HTMLElement;
    fireEvent.drop(chat, {
      dataTransfer: { files: [pngFile("sneak.png")] },
    });

    // Unlock (member back online) — the same component instance keeps its
    // state, so anything staged during the lock would surface now. It must not.
    rerender(
      <I18nProvider>
        <ChatArea member={mkMember("online")} />
      </I18nProvider>,
    );
    // Give any (wrongly) started FileReader a beat to land, then assert empty.
    await new Promise((r) => setTimeout(r, 30));
    expect(previewCount(container)).toBe(0);
  });
});

describe("ChatArea multi-attachment message rendering", () => {
  beforeEach(() => {
    messages = [];
    send.mockClear();
    localStorage.clear();
    Element.prototype.scrollIntoView = vi.fn();
  });

  it("renders EVERY attachment of one message (images + file chips)", () => {
    localStorage.setItem("oc_token", "jwt-1");
    messages = [
      {
        id: "msg1",
        from: "owner",
        to: "m1",
        body: "bundle",
        ts: 1000,
        replyCardId: null,
        attachments: [
          {
            id: "a1",
            url: "/api/chat/attachment/a1",
            filename: "",
            mime: "image/png",
            isImage: true,
          },
          {
            id: "a2",
            url: "/api/chat/attachment/a2",
            filename: "notes.pdf",
            mime: "application/pdf",
            isImage: false,
          },
          {
            id: "a3",
            url: "/api/chat/attachment/a3",
            filename: "",
            mime: "image/jpeg",
            isImage: true,
          },
        ],
      },
    ];
    const { container } = renderChat();
    const imgs = container.querySelectorAll("img.chat__msg-image");
    expect(imgs.length).toBe(2);
    // Each image src is individually token-authed (gated blob per attachment).
    expect(imgs[0].getAttribute("src")).toBe(
      "/api/chat/attachment/a1?token=jwt-1",
    );
    expect(imgs[1].getAttribute("src")).toBe(
      "/api/chat/attachment/a3?token=jwt-1",
    );
    const chip = container.querySelector(".chat__msg-file") as HTMLButtonElement;
    expect(chip).toBeTruthy();
    expect(chip.getAttribute("type")).toBe("button");
    expect(chip.textContent).toContain("notes.pdf");
    // The text body still renders alongside the whole bundle.
    expect(container.textContent).toContain("bundle");
  });

  it("keeps a long stored filename in the shrinkable, horizontally-scrollable chip contract", () => {
    const filename = "a-very-long-mobile-attachment-filename-that-must-truncate-before-it-pushes-the-timestamp-out-of-the-row.zip";
    messages = [{
      id: "long-file", from: "m1", to: "owner", body: "", ts: 1,
      replyCardId: null,
      attachments: [{ id: "att-long", url: "/api/chat/attachment/att-long", filename, mime: "application/zip", isImage: false }],
    }];
    const { container } = renderChat();
    const chip = container.querySelector(".chat__msg-file")!;
    const name = container.querySelector(".chat__msg-file-name")!;
    expect(chip.getAttribute("type")).toBe("button");
    expect(name.textContent).toBe(filename);
    // CSS guard: this exact span is the flex item that owns the filename's
    // horizontal scroll; the phone-width Chromium guard verifies geometry.
    expect(name.classList.contains("chat__msg-file-name")).toBe(true);
  });

  it("renders a stored .log from the chat row as literal text, not markdown", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      text: async () => "# log heading\nraw *asterisks* stay literal",
    })) as unknown as typeof fetch;
    messages = [{
      id: "log-file", from: "m1", to: "owner", body: "", ts: 1,
      replyCardId: null,
      attachments: [{ id: "att-log", url: "/api/chat/attachment/att-log", filename: "agent.log", mime: "text/plain", isImage: false }],
    }];
    const { container } = renderChat();
    fireEvent.click(container.querySelector("button.chat__msg-file")!);
    await waitFor(() =>
      expect(document.body.querySelector("pre.md-preview__text")?.textContent).toContain("raw *asterisks* stay literal"),
    );
    expect(document.body.querySelector(".md-preview__md")).toBeNull();
    globalThis.fetch = originalFetch;
  });
});
