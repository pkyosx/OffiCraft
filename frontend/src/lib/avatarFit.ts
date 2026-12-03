import { AVATAR_MIME_WHITELIST, MAX_AVATAR_BYTES } from "./themeBundle";

const AVATAR_MIMES = new Set<string>(AVATAR_MIME_WHITELIST);

export const AVATAR_FIT_EDGES = [512, 384, 256, 192, 128] as const;
export const AVATAR_FIT_QUALITIES = [0.86, 0.72, 0.58] as const;
export const MAX_AVATAR_SOURCE_BYTES = 25 * 1024 * 1024;
export const MAX_AVATAR_SOURCE_PIXELS = 50_000_000;

export interface LoadedImage {
  width: number;
  height: number;
  release(): void;
}

export interface AvatarCodec<T extends LoadedImage = LoadedImage> {
  /** Reads the image's size without asking for its pixels; drawing decodes them. */
  load(file: Blob): Promise<T>;
  /** Draws the centered `side`×`side` square of `image` at `edge`×`edge`. The
   * blob's own type is what the browser actually produced, which may differ
   * from `mime` (some browsers fall back to PNG for WEBP). */
  encode(image: T, side: number, edge: number, mime: string, quality: number): Promise<Blob | null>;
}

export type AvatarFitResult =
  | { kind: "ok"; file: File }
  | { kind: "unsupported" }
  | { kind: "tooLarge" };

function outputMime(sourceMime: string): string {
  return sourceMime === "image/jpeg" ? "image/jpeg" : "image/webp";
}

function renamed(name: string, mime: string): string {
  const ext = mime === "image/jpeg" ? "jpg" : mime.slice("image/".length);
  const stem = name.replace(/\.[^./]*$/, "") || "avatar";
  return `${stem}.${ext}`;
}

/** Returns the file to upload: untouched when it is already accepted as is,
 * otherwise a square re-encode that fits MAX_AVATAR_BYTES. An over-limit GIF is
 * refused rather than re-encoded, because a re-encode would freeze its animation.
 * A source past MAX_AVATAR_SOURCE_BYTES or MAX_AVATAR_SOURCE_PIXELS is refused
 * before its pixels are decoded, which could otherwise exhaust a phone's memory. */
export async function fitAvatarFile(file: File, codec: AvatarCodec = browserAvatarCodec): Promise<AvatarFitResult> {
  if (!AVATAR_MIMES.has(file.type)) return { kind: "unsupported" };
  if (file.size <= MAX_AVATAR_BYTES) return { kind: "ok", file };
  if (file.type === "image/gif" || file.size > MAX_AVATAR_SOURCE_BYTES) return { kind: "tooLarge" };

  let image: LoadedImage;
  try {
    image = await codec.load(file);
  } catch {
    return { kind: "tooLarge" };
  }
  try {
    const side = Math.min(image.width, image.height);
    if (!(side > 0) || image.width * image.height > MAX_AVATAR_SOURCE_PIXELS) return { kind: "tooLarge" };
    const wanted = outputMime(file.type);
    const edges = [...new Set(AVATAR_FIT_EDGES.map((edge) => Math.min(edge, side)))];
    for (const edge of edges) {
      for (const quality of AVATAR_FIT_QUALITIES) {
        const blob = await codec.encode(image, side, edge, wanted, quality);
        if (!blob || !AVATAR_MIMES.has(blob.type) || blob.type === "image/gif") break;
        if (blob.size > 0 && blob.size <= MAX_AVATAR_BYTES) {
          return { kind: "ok", file: new File([blob], renamed(file.name, blob.type), { type: blob.type }) };
        }
        if (blob.type === "image/png") break;
      }
    }
    return { kind: "tooLarge" };
  } catch {
    return { kind: "tooLarge" };
  } finally {
    image.release();
  }
}

interface BrowserImage extends LoadedImage {
  element: HTMLImageElement;
}

/** An <img> is drawn with its EXIF orientation applied, and drawImage keeps
 * it, so a rotated phone photo comes out upright. */
export const browserAvatarCodec: AvatarCodec<BrowserImage> = {
  async load(file) {
    const url = URL.createObjectURL(file);
    const element = new Image();
    try {
      await new Promise<void>((resolve, reject) => {
        element.onload = () => resolve();
        element.onerror = () => reject(new Error("unreadable image"));
        element.src = url;
      });
    } catch (err) {
      URL.revokeObjectURL(url);
      throw err;
    }
    return {
      element,
      width: element.naturalWidth,
      height: element.naturalHeight,
      release: () => URL.revokeObjectURL(url),
    };
  },
  encode(image, side, edge, mime, quality) {
    const canvas = document.createElement("canvas");
    canvas.width = edge;
    canvas.height = edge;
    const ctx = canvas.getContext("2d");
    if (!ctx) return Promise.resolve(null);
    ctx.imageSmoothingQuality = "high";
    const sx = (image.width - side) / 2;
    const sy = (image.height - side) / 2;
    ctx.drawImage(image.element, sx, sy, side, side, 0, 0, edge, edge);
    return new Promise((resolve) => canvas.toBlob(resolve, mime, quality));
  },
};
