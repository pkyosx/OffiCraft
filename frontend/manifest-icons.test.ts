import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

type Icon = { src: string; sizes: string; type: string; purpose?: string };

const PUBLIC = join(__dirname, "public");
const icons = (JSON.parse(readFileSync(join(PUBLIC, "manifest.webmanifest"), "utf8")) as { icons: Icon[] }).icons;

function pngSize(src: string): string {
  const png = readFileSync(join(PUBLIC, src));
  return `${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`;
}

describe("manifest icons", () => {
  // Without a maskable icon, Chrome on macOS 15 and older puts the full square
  // in the Dock, with sharp corners and larger than every other app.
  it.each(["any", "maskable"])("offers a 192 and a 512 icon for purpose %s", (purpose) => {
    const sizes = icons.filter((icon) => (icon.purpose ?? "any") === purpose).map((icon) => icon.sizes);
    expect(sizes).toEqual(["192x192", "512x512"]);
  });

  it("declares the size each file really has", () => {
    expect(icons.map((icon) => pngSize(icon.src))).toEqual(icons.map((icon) => icon.sizes));
  });
});
