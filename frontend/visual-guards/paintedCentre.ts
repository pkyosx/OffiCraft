import type { Locator, Page } from "@playwright/test";

/** An icon, badge or button, and the text on the same line as it. `text` may
 * also be an input. */
export interface PaintedRow {
  what: string;
  mark: Locator;
  text: Locator;
}

/** How far each mark is painted below the letters beside it, in CSS px. Read
 * from pixels, because a box does not show the browser rounding it as it
 * paints. The page is left redrawn, so this comes last in a test. */
export async function paintedOffsets(page: Page, rows: PaintedRow[]) {
  const nodes = await Promise.all(
    rows.map(async ({ mark, text }) => ({ mark: await mark.elementHandle(), text: await text.elementHandle() })),
  );
  // A mark becomes a solid block, so that a lopsided drawing does not count,
  // and the character nearest to it one that fills its height evenly.
  const areas = await page.evaluate(async (nodes) => {
    await document.fonts.ready;
    const evenGlyph = (ch: string) => (/\p{Script=Han}/u.test(ch) ? "國" : "H");
    const drawn = nodes.map(({ mark, text }) => {
      if (mark instanceof SVGElement) mark.innerHTML = '<rect x="-50%" y="-50%" width="200%" height="200%" fill="#000" stroke="none"/>';
      else mark!.setAttribute("style", "background: #000; border-color: #000; opacity: 1");
      mark!.setAttribute("data-painted", "mark");
      if (text instanceof HTMLInputElement) {
        text.value = "國";
        text.setAttribute("data-painted", "text");
        return { mark: mark!, letters: () => text.getBoundingClientRect() };
      }
      const walker = document.createTreeWalker(text!, NodeFilter.SHOW_TEXT);
      const texts: Text[] = [];
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        if (node.data.trim() && !mark!.contains(node)) texts.push(node);
      }
      const markFirst = mark!.getBoundingClientRect().left < text!.getBoundingClientRect().left;
      const node = markFirst ? texts[0] : texts[texts.length - 1];
      const at = markFirst ? node.data.search(/\S/) : node.data.trimEnd().length - 1;
      node.data = node.data.slice(0, at) + evenGlyph(node.data[at]) + node.data.slice(at + 1);
      node.parentElement!.setAttribute("data-painted", "text");
      const letters = () => {
        const range = document.createRange();
        range.setStart(node, at);
        range.setEnd(node, at + 1);
        return range.getBoundingClientRect();
      };
      return { mark: mark!, letters };
    });
    const area = (r: DOMRect) => ({ left: r.left, right: r.right, top: r.top + scrollY - 2, bottom: r.bottom + scrollY + 2 });
    return drawn.map(({ mark, letters }) => ({ mark: area(mark.getBoundingClientRect()), letters: area(letters()) }));
  }, nodes);

  const shoot = async () => (await page.screenshot({ fullPage: true, animations: "disabled" })).toString("base64");
  const withInk = await shoot();
  await page.addStyleTag({
    content: `[data-painted="mark"] { visibility: hidden !important }
      [data-painted="text"] { -webkit-text-fill-color: transparent !important }`,
  });
  const without = await shoot();

  const lows = await page.evaluate(
    async ({ withInk, without, areas }) => {
      const pixels = async (png: string) => {
        const img = new Image();
        img.src = `data:image/png;base64,${png}`;
        await img.decode();
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        const ctx = canvas.getContext("2d")!;
        ctx.drawImage(img, 0, 0);
        return ctx.getImageData(0, 0, img.width, img.height);
      };
      const a = await pixels(withInk);
      const b = await pixels(without);
      const dpr = devicePixelRatio;
      // The middle of what the two pictures do not share inside `r`, with
      // half-covered edge rows counted by coverage.
      const inkMiddle = (r: { left: number; right: number; top: number; bottom: number }) => {
        const top = Math.max(0, Math.floor(r.top * dpr));
        const rows: number[] = [];
        for (let y = top; y < Math.min(a.height, Math.ceil(r.bottom * dpr)); y++) {
          let most = 0;
          for (let x = Math.ceil(r.left * dpr); x < Math.floor(r.right * dpr); x++) {
            const i = (y * a.width + x) * 4;
            most = Math.max(most, [0, 1, 2].reduce((sum, c) => sum + Math.abs(a.data[i + c] - b.data[i + c]), 0));
          }
          rows.push(most);
        }
        const max = Math.max(...rows);
        if (!(max >= 30)) return NaN;
        const cover = rows.map((v) => v / max);
        const first = cover.findIndex((v) => v > 0.12);
        const last = cover.length - 1 - [...cover].reverse().findIndex((v) => v > 0.12);
        return (top + (first + 1 - cover[first] + last + cover[last]) / 2) / dpr;
      };
      return areas.map(({ mark, letters }) => inkMiddle(mark) - inkMiddle(letters));
    },
    { withInk, without, areas },
  );
  return rows.map(({ what }, i) => ({ what, low: lows[i] }));
}
