import { describe, expect, it, vi } from "vitest";
import { fitAvatarFile, MAX_AVATAR_SOURCE_BYTES, MAX_AVATAR_SOURCE_PIXELS, type AvatarCodec } from "./avatarFit";
import { MAX_AVATAR_BYTES } from "./themeBundle";

const OVER = MAX_AVATAR_BYTES + 1;

function fileOf(size: number, name: string, type: string) {
  return new File([new Uint8Array(size)], name, { type });
}

function fakeCodec(
  sizeFor: (edge: number, quality: number, mime: string) => number,
  opts: { width?: number; height?: number; producedMime?: (mime: string) => string } = {},
) {
  const release = vi.fn();
  const codec: AvatarCodec = {
    load: vi.fn(async () => ({ width: opts.width ?? 3000, height: opts.height ?? 4000, release })),
    encode: vi.fn(async (_image, _side, edge, mime, quality) => {
      const type = opts.producedMime?.(mime) ?? mime;
      return new Blob([new Uint8Array(sizeFor(edge, quality, type))], { type });
    }),
  };
  return { codec, release };
}

describe("fitAvatarFile", () => {
  it("returns a file already within the limit untouched without decoding it", async () => {
    const { codec } = fakeCodec(() => 1);
    for (const file of [
      fileOf(MAX_AVATAR_BYTES, "me.png", "image/png"),
      fileOf(MAX_AVATAR_BYTES, "me.jpg", "image/jpeg"),
      fileOf(MAX_AVATAR_BYTES, "wave.gif", "image/gif"),
    ]) {
      const result = await fitAvatarFile(file, codec);
      expect(result).toEqual({ kind: "ok", file });
      if (result.kind === "ok") expect(result.file).toBe(file);
    }
    expect(codec.load).not.toHaveBeenCalled();
  });

  it("refuses an unsupported type, an over-limit GIF and a file past the source size ceiling without loading them", async () => {
    const { codec } = fakeCodec(() => 1);
    expect(await fitAvatarFile(fileOf(10, "x.svg", "image/svg+xml"), codec)).toEqual({ kind: "unsupported" });
    expect(await fitAvatarFile(fileOf(OVER, "wave.gif", "image/gif"), codec)).toEqual({ kind: "tooLarge" });
    expect(await fitAvatarFile(fileOf(MAX_AVATAR_SOURCE_BYTES + 1, "huge.png", "image/png"), codec)).toEqual({ kind: "tooLarge" });
    expect(codec.load).not.toHaveBeenCalled();
  });

  it("re-encodes an over-limit 48 MP phone JPEG as a 512 px square JPEG cropped from the short side", async () => {
    const { codec, release } = fakeCodec(() => 90_000, { width: 8000, height: 6000 });
    const result = await fitAvatarFile(fileOf(MAX_AVATAR_SOURCE_BYTES, "IMG_0001.JPG", "image/jpeg"), codec);
    expect(result.kind).toBe("ok");
    if (result.kind !== "ok") return;
    expect([result.file.name, result.file.type, result.file.size]).toEqual(["IMG_0001.jpg", "image/jpeg", 90_000]);
    expect(vi.mocked(codec.encode).mock.calls.map((c) => c.slice(1))).toEqual([[6000, 512, "image/jpeg", 0.86]]);
    expect(release).toHaveBeenCalledOnce();
  });

  it("re-encodes an over-limit PNG or WEBP as WEBP, keeping transparency", async () => {
    for (const [name, type] of [["shot.png", "image/png"], ["pic.webp", "image/webp"]]) {
      const { codec } = fakeCodec(() => 40_000);
      const result = await fitAvatarFile(fileOf(OVER, name, type), codec);
      expect(result.kind === "ok" && [result.file.name.split(".").pop(), result.file.type]).toEqual([
        "webp",
        "image/webp",
      ]);
    }
  });

  it("steps quality then size down until the result fits, and labels the file with the type actually produced", async () => {
    const { codec } = fakeCodec((edge, quality) => (edge <= 256 && quality <= 0.72 ? MAX_AVATAR_BYTES : OVER));
    const result = await fitAvatarFile(fileOf(OVER, "me.jpeg", "image/jpeg"), codec);
    expect(result.kind === "ok" && result.file.size).toBe(MAX_AVATAR_BYTES);
    expect(vi.mocked(codec.encode).mock.calls.map((c) => [c[2], c[4]])).toEqual([
      [512, 0.86], [512, 0.72], [512, 0.58],
      [384, 0.86], [384, 0.72], [384, 0.58],
      [256, 0.86], [256, 0.72],
    ]);

    const png = fakeCodec((edge) => (edge <= 192 ? 200_000 : OVER), { producedMime: () => "image/png" });
    const fallback = await fitAvatarFile(fileOf(OVER, "a.png", "image/png"), png.codec);
    expect(fallback.kind === "ok" && [fallback.file.name, fallback.file.type]).toEqual(["a.png", "image/png"]);
    expect(vi.mocked(png.codec.encode).mock.calls.map((c) => c[2])).toEqual([512, 384, 256, 192]);
  });

  it("never upscales a source smaller than 512 px", async () => {
    const { codec } = fakeCodec(() => 1000, { width: 300, height: 200 });
    await fitAvatarFile(fileOf(OVER, "small.png", "image/png"), codec);
    expect(vi.mocked(codec.encode).mock.calls[0].slice(1, 3)).toEqual([200, 200]);
  });

  it("reports too large when nothing fits, loading fails, the image has even one pixel row more than the ceiling, or the encoder gives back nothing or a type the server does not take", async () => {
    const never = fakeCodec(() => OVER);
    expect(await fitAvatarFile(fileOf(OVER, "a.jpg", "image/jpeg"), never.codec)).toEqual({ kind: "tooLarge" });
    expect(never.codec.encode).toHaveBeenCalledTimes(15);
    expect(never.release).toHaveBeenCalledOnce();

    const broken = fakeCodec(() => 1);
    vi.mocked(broken.codec.load).mockRejectedValue(new Error("bad image"));
    expect(await fitAvatarFile(fileOf(OVER, "a.jpg", "image/jpeg"), broken.codec)).toEqual({ kind: "tooLarge" });
    expect(broken.codec.encode).not.toHaveBeenCalled();

    const atCeiling = fakeCodec(() => 1, { width: MAX_AVATAR_SOURCE_PIXELS / 5000, height: 5000 });
    expect(await fitAvatarFile(fileOf(OVER, "pano.jpg", "image/jpeg"), atCeiling.codec)).toMatchObject({ kind: "ok" });

    const huge = fakeCodec(() => 1, { width: MAX_AVATAR_SOURCE_PIXELS / 5000, height: 5001 });
    expect(await fitAvatarFile(fileOf(OVER, "pano.jpg", "image/jpeg"), huge.codec)).toEqual({ kind: "tooLarge" });
    expect(huge.codec.encode).not.toHaveBeenCalled();
    expect(huge.release).toHaveBeenCalledOnce();

    const empty = fakeCodec(() => 1);
    vi.mocked(empty.codec.encode).mockResolvedValue(null);
    expect(await fitAvatarFile(fileOf(OVER, "a.jpg", "image/jpeg"), empty.codec)).toEqual({ kind: "tooLarge" });

    for (const produced of ["", "image/bmp", "image/gif"]) {
      const odd = fakeCodec(() => 1, { producedMime: () => produced });
      expect(await fitAvatarFile(fileOf(OVER, "a.jpg", "image/jpeg"), odd.codec), produced).toEqual({ kind: "tooLarge" });
    }
  });
});
