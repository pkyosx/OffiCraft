import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CANVAS_STILL_TOKEN, isAnimatedImage, stillFrameUrl, watchStillCanvas } from "./stillCanvas";
import { TINY_PNG } from "./paintFixtures";
import type { ThemeBundle } from "./themeBundleCore";

function realCanvas(file: string): string {
  const b = JSON.parse(readFileSync(resolve(__dirname, "../../../themes", file), "utf8")) as ThemeBundle;
  return b.backgrounds!.canvas!;
}

function chunk(type: string, data: number[] = []): number[] {
  const n = data.length;
  return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255, ...[...type].map((c) => c.charCodeAt(0)), ...data, 0, 0, 0, 0];
}

function dataUri(mime: string, bytes: number[]): string {
  return `data:${mime};base64,${btoa(String.fromCharCode(...bytes))}`;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const IHDR = chunk("IHDR", [0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
const ACTL = chunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0]);
const IDAT = chunk("IDAT", [0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1]);
const IEND = chunk("IEND");
const TEXT = chunk("tEXt", Array.from({ length: 300 }, () => 0x41));

function riff(fourcc: string, payload: number[]): number[] {
  const p = payload.length;
  const body = [..."WEBP", ...fourcc].map((c) => c.charCodeAt(0)).concat([p & 255, (p >>> 8) & 255, 0, 0], payload);
  const n = body.length;
  return [..."RIFF"].map((c) => c.charCodeAt(0)).concat([n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24], body);
}

const GIF_HEADER = [..."GIF89a"].map((c) => c.charCodeAt(0));
// 1×1 screen with a 2-colour global table.
const GIF_SCREEN = [1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255];
const GIF_FRAME = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0x02, 0x02, 0x44, 0x01, 0x00];
const GIF_LOOP = [0x21, 0xff, 0x0b, ..."NETSCAPE2.0"].map((c) => (typeof c === "string" ? c.charCodeAt(0) : c)).concat([0x03, 0x01, 0, 0, 0x00]);
const GIF_DELAY = [0x21, 0xf9, 0x04, 0x04, 0x0a, 0x00, 0x00, 0x00];
// A local colour table on the second frame, so the walk must skip it.
const GIF_FRAME_LCT = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0x80, 0, 0, 0, 9, 9, 9, 0x02, 0x02, 0x44, 0x01, 0x00];
const GIF_END = [0x3b];

describe("isAnimatedImage", () => {
  it("is true for an animated WebP, including the shipped desk and seasonal canvases", () => {
    expect(isAnimatedImage(realCanvas("modern-office-desk-day.theme.json"))).toBe(true);
    expect(isAnimatedImage(realCanvas("thanksgiving-2026-night.theme.json"))).toBe(true);
    expect(isAnimatedImage(dataUri("image/webp", riff("VP8X", [0x12, 0, 0, 0, 0, 0, 0, 0, 0, 0])))).toBe(true);
  });

  it("is true for an APNG, also when another chunk sits between IHDR and acTL", () => {
    expect(isAnimatedImage(dataUri("image/png", [...PNG_SIG, ...IHDR, ...ACTL, ...IDAT, ...IEND]))).toBe(true);
    expect(isAnimatedImage(dataUri("image/png", [...PNG_SIG, ...IHDR, ...TEXT, ...ACTL, ...IDAT, ...IEND]))).toBe(true);
  });

  it("is true for a GIF with more than one frame, with or without the loop extension", () => {
    expect(
      isAnimatedImage(
        dataUri("image/gif", [...GIF_HEADER, ...GIF_SCREEN, ...GIF_LOOP, ...GIF_DELAY, ...GIF_FRAME, ...GIF_DELAY, ...GIF_FRAME_LCT, ...GIF_END])
      )
    ).toBe(true);
    expect(
      isAnimatedImage(dataUri("image/gif", [...GIF_HEADER, ...GIF_SCREEN, ...GIF_FRAME, ...GIF_FRAME, ...GIF_END]))
    ).toBe(true);
  });

  it("is false for a one-frame GIF, also one carrying the loop extension, and for a cut-off GIF", () => {
    expect(isAnimatedImage(dataUri("image/gif", [...GIF_HEADER, ...GIF_SCREEN, ...GIF_FRAME, ...GIF_END]))).toBe(false);
    expect(
      isAnimatedImage(dataUri("image/gif", [...GIF_HEADER, ...GIF_SCREEN, ...GIF_LOOP, ...GIF_DELAY, ...GIF_FRAME, ...GIF_END]))
    ).toBe(false);
    expect(isAnimatedImage(dataUri("image/gif", [...GIF_HEADER, ...GIF_SCREEN, ...GIF_FRAME.slice(0, 12)]))).toBe(false);
  });

  it("is false for still PNG, JPEG and WebP images", () => {
    expect(isAnimatedImage(dataUri("image/png", [...PNG_SIG, ...IHDR, ...IDAT, ...IEND]))).toBe(false);
    expect(isAnimatedImage(dataUri("image/png", [...PNG_SIG, ...IHDR, ...IDAT, ...ACTL, ...IEND]))).toBe(false);
    expect(isAnimatedImage(TINY_PNG)).toBe(false);
    expect(isAnimatedImage("data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcG")).toBe(false);
    expect(isAnimatedImage(dataUri("image/webp", riff("VP8 ", Array(10).fill(0))))).toBe(false);
    expect(isAnimatedImage(dataUri("image/webp", riff("VP8X", [0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0])))).toBe(false);
  });
});

type StubFrame = { width: number; height: number; alpha: number; close(): void };

function stubFrameEncoder(): { convertedFrames: () => number } {
  let converted = 0;
  vi.stubGlobal("createImageBitmap", async (blob: Blob) => ({
    width: 4,
    height: 3,
    alpha: (await blob.text()).includes("TRANSPARENT") ? 0 : 255,
    close() {},
  }));
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      constructor(
        readonly width: number,
        readonly height: number
      ) {}
      getContext() {
        let drawn: StubFrame | undefined;
        const { width, height } = this;
        return {
          drawImage(frame: StubFrame) {
            drawn = frame;
          },
          getImageData() {
            const data = new Uint8ClampedArray(width * height * 4);
            for (let i = 3; i < data.length; i += 4) data[i] = drawn?.alpha ?? 0;
            return { data };
          },
        };
      }
      async convertToBlob() {
        converted++;
        return new Blob(["still"], { type: "image/webp" });
      }
    }
  );
  vi.spyOn(URL, "createObjectURL").mockImplementation(() => `blob:still-${converted}`);
  return { convertedFrames: () => converted };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("stillFrameUrl", () => {
  it("converts an image once per page and hands every caller the same blob URL", async () => {
    const enc = stubFrameEncoder();
    const uri = dataUri("image/webp", riff("VP8X", [0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    const [a, b] = await Promise.all([stillFrameUrl(uri), stillFrameUrl(uri)]);
    expect(a).toBe("blob:still-1");
    expect(b).toBe("blob:still-1");
    expect(await stillFrameUrl(uri)).toBe("blob:still-1");
    expect(enc.convertedFrames()).toBe(1);
  });

  it("resolves null for an image that is not animated without converting it, and a blob URL for an animated GIF", async () => {
    const enc = stubFrameEncoder();
    expect(await stillFrameUrl(dataUri("image/gif", [...GIF_HEADER, ...GIF_SCREEN, ...GIF_FRAME, ...GIF_END]))).toBeNull();
    expect(await stillFrameUrl(dataUri("image/png", [...PNG_SIG, ...IHDR, ...IDAT, ...IEND]))).toBeNull();
    expect(enc.convertedFrames()).toBe(0);
    expect(
      await stillFrameUrl(dataUri("image/gif", [...GIF_HEADER, ...GIF_SCREEN, ...GIF_FRAME, ...GIF_FRAME, ...GIF_END]))
    ).toBe("blob:still-1");
  });

  it("resolves null when the browser cannot decode the image, and a blob URL once it can", async () => {
    vi.stubGlobal("createImageBitmap", async () => {
      throw new DOMException("bad image", "InvalidStateError");
    });
    expect(await stillFrameUrl(dataUri("image/webp", riff("VP8X", [0x02, 1, 0, 0, 0, 0, 0, 0, 0, 0])))).toBeNull();
    stubFrameEncoder();
    expect(await stillFrameUrl(dataUri("image/webp", riff("VP8X", [0x02, 2, 0, 0, 0, 0, 0, 0, 0, 0])))).toBe("blob:still-1");
  });

  it("resolves null for a fully transparent first frame without encoding it, and a blob URL for a visible one", async () => {
    const enc = stubFrameEncoder();
    const transparent = riff("VP8X", [0x02, 3, 0, 0, 0, 0, 0, 0, 0, 0]).concat([..."TRANSPARENT"].map((c) => c.charCodeAt(0)));
    expect(await stillFrameUrl(dataUri("image/webp", transparent))).toBeNull();
    expect(enc.convertedFrames()).toBe(0);
    expect(await stillFrameUrl(dataUri("image/webp", riff("VP8X", [0x02, 4, 0, 0, 0, 0, 0, 0, 0, 0])))).toBe("blob:still-1");
  });
});

function stubDevice(touch: boolean) {
  const listeners = new Set<(e: MediaQueryListEvent) => void>();
  const mql = {
    matches: touch,
    addEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: (e: MediaQueryListEvent) => void) => listeners.delete(fn),
  };
  vi.stubGlobal("matchMedia", (q: string) => (q === "(hover: none)" ? mql : { ...mql, matches: false }));
  return {
    switchToTouch() {
      mql.matches = true;
      for (const fn of [...listeners]) fn({ matches: true } as MediaQueryListEvent);
    },
  };
}

function animatedBundle(seed: number, mode?: "sides"): ThemeBundle {
  return {
    id: "anim",
    name: "Anim",
    colors: {},
    backgrounds: { canvas: dataUri("image/webp", riff("VP8X", [0x02, seed, 0, 0, 0, 0, 0, 0, 0, 0])) },
    ...(mode ? { backgroundModes: { canvas: mode } } : {}),
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("watchStillCanvas", () => {
  it("auto on a touch device writes the still with the theme's layering and reports the token", async () => {
    stubFrameEncoder();
    stubDevice(true);
    const root = document.createElement("div");
    const applied: string[] = [];
    watchStillCanvas(root, animatedBundle(10, "sides"), "auto", (t) => applied.push(t));
    await flush();
    expect(root.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe('url("blob:still-1"), url("blob:still-1")');
    expect(applied).toEqual([CANVAS_STILL_TOKEN]);
  });

  it("auto on a mouse device converts only once the primary input becomes touch", async () => {
    const enc = stubFrameEncoder();
    const device = stubDevice(false);
    const root = document.createElement("div");
    watchStillCanvas(root, animatedBundle(11), "auto", () => {});
    await flush();
    expect(enc.convertedFrames()).toBe(0);
    device.switchToTouch();
    await flush();
    expect(root.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe('url("blob:still-1")');
  });

  it("still on a mouse device writes the still at once and keeps it after the primary input becomes touch", async () => {
    const enc = stubFrameEncoder();
    const device = stubDevice(false);
    const root = document.createElement("div");
    const applied: string[] = [];
    watchStillCanvas(root, animatedBundle(14), "still", (t) => applied.push(t));
    await flush();
    expect(root.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe('url("blob:still-1")');
    expect(applied).toEqual([CANVAS_STILL_TOKEN]);
    device.switchToTouch();
    await flush();
    expect(enc.convertedFrames()).toBe(1);
    expect(applied).toEqual([CANVAS_STILL_TOKEN]);
  });

  it("play writes nothing on a touch device, nor after the primary input becomes touch, while auto on the same image does", async () => {
    const enc = stubFrameEncoder();
    const device = stubDevice(false);
    const touch = document.createElement("div");
    const switched = document.createElement("div");
    const auto = document.createElement("div");
    watchStillCanvas(switched, animatedBundle(15), "play", () => {});
    device.switchToTouch();
    watchStillCanvas(touch, animatedBundle(15), "play", () => {});
    await flush();
    expect(touch.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe("");
    expect(switched.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe("");
    expect(enc.convertedFrames()).toBe(0);
    watchStillCanvas(auto, animatedBundle(15), "auto", () => {});
    await flush();
    expect(auto.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe('url("blob:still-1")');
    expect(enc.convertedFrames()).toBe(1);
  });

  it("after cancel writes nothing in auto or still, while an uncancelled watch on the same image does", async () => {
    stubFrameEncoder();
    stubDevice(true);
    const cancelled = document.createElement("div");
    const cancelledStill = document.createElement("div");
    const kept = document.createElement("div");
    const applied: string[] = [];
    watchStillCanvas(cancelled, animatedBundle(12), "auto", (t) => applied.push(t))();
    watchStillCanvas(cancelledStill, animatedBundle(12), "still", (t) => applied.push(t))();
    watchStillCanvas(kept, animatedBundle(12), "auto", () => {});
    await flush();
    expect(cancelled.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe("");
    expect(cancelledStill.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe("");
    expect(applied).toEqual([]);
    expect(kept.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe('url("blob:still-1")');
  });

  it("leaves a still-image canvas alone on a touch device", async () => {
    const enc = stubFrameEncoder();
    stubDevice(true);
    const root = document.createElement("div");
    const still = { ...animatedBundle(13), backgrounds: { canvas: dataUri("image/webp", riff("VP8 ", Array(10).fill(13))) } };
    watchStillCanvas(root, still, "auto", () => {});
    watchStillCanvas(document.createElement("div"), animatedBundle(13), "auto", () => {});
    await flush();
    expect(root.style.getPropertyValue(CANVAS_STILL_TOKEN)).toBe("");
    expect(enc.convertedFrames()).toBe(1);
  });
});
