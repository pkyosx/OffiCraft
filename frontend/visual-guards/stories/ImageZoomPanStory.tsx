// CT story for T-7e68 — zoomed image panning. The image is deliberately much
// wider and taller than the overlay frame and carries a distinctly coloured
// square in each corner, so "can the user reach the corner" is a question about
// real geometry rather than about which CSS property is written down.
//
// The page around the overlay is made tall on purpose: wheel-zoom must not take
// the page with it, and that is only observable when there is a page to scroll.
import { useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { MarkdownPreviewOverlay } from "../../src/components/MarkdownPreviewOverlay";

const W = 1600;
const H = 1000;
const M = 120;
const corner = (x: number, y: number, fill: string) =>
  `%3Crect x='${x}' y='${y}' width='${M}' height='${M}' fill='${fill}'/%3E`;

export const ZOOM_PAN_IMAGE =
  `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='${W}' height='${H}'%3E` +
  `%3Crect width='100%25' height='100%25' fill='%23163a5f'/%3E` +
  corner(0, 0, "%23ff3b30") +
  corner(W - M, 0, "%2334c759") +
  corner(0, H - M, "%23ffcc00") +
  corner(W - M, H - M, "%23af52de") +
  `%3C/svg%3E`;

export function ImageZoomPanStory() {
  return (
    <I18nProvider>
      <div style={{ height: "3000px" }} />
      <MarkdownPreviewOverlay
        title="wide-shot.png"
        url={ZOOM_PAN_IMAGE}
        attachmentId="att-zoom-pan"
        mime="image/png"
        onClose={() => {}}
      />
    </I18nProvider>
  );
}

// A SHORT wide image — 4:1, so the frame's width is what fits it and the 70vh
// height cap never binds. The other story is the opposite case, and the
// difference is not cosmetic: with the zoom carried in a transform over a
// separately-sized parent, THIS aspect ratio is the one where the stylesheet's
// percentage caps let the image grow a second time and paint at 4× while the
// readout said 200%. Guarding only the tall image misses it entirely.
export const WIDE_SHORT_IMAGE =
  `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1600' height='400'%3E` +
  `%3Crect width='100%25' height='100%25' fill='%23163a5f'/%3E` +
  `%3Crect x='0' y='0' width='80' height='80' fill='%23ff3b30'/%3E` +
  `%3Crect x='1520' y='320' width='80' height='80' fill='%23af52de'/%3E%3C/svg%3E`;

export function WideShortImageZoomStory() {
  return (
    <I18nProvider>
      <MarkdownPreviewOverlay
        title="panorama.png"
        url={WIDE_SHORT_IMAGE}
        attachmentId="att-wide-short"
        mime="image/png"
        onClose={() => {}}
      />
    </I18nProvider>
  );
}

// The image preview as a multi-attachment caller opens it: AttachmentStrip and
// ChatGalleryPanel always pass a pager, so the header carries the position
// counter as well as the zoom group and the actions. With `mixedSizes` the
// item it opens on (2) is the short wide 1600×400 image and the next one (3) a
// portrait 1000×1600 one, so paging really changes the image and the frame's
// 100% height; otherwise every item is the same picture.
const PORTRAIT_IMAGE =
  `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='1000' height='1600'%3E` +
  `%3Crect width='100%25' height='100%25' fill='%23163a5f'/%3E` +
  `%3Crect x='0' y='0' width='80' height='80' fill='%23ff3b30'/%3E` +
  `%3Crect x='920' y='1520' width='80' height='80' fill='%23af52de'/%3E%3C/svg%3E`;

export function ImageZoomPagerStory({ title, mixedSizes }: { title?: string; mixedSizes?: boolean }) {
  const items = ["one.png", "two.png", "three.png", "four.png", "five.png"];
  const urls = mixedSizes
    ? [ZOOM_PAN_IMAGE, WIDE_SHORT_IMAGE, PORTRAIT_IMAGE, ZOOM_PAN_IMAGE, ZOOM_PAN_IMAGE]
    : undefined;
  const [index, setIndex] = useState(1);
  return (
    <I18nProvider>
      <MarkdownPreviewOverlay
        title={title ?? items[index]}
        url={urls?.[index] ?? ZOOM_PAN_IMAGE}
        attachmentId={`att-pager-${index}`}
        mime="image/png"
        pager={{ index, total: items.length, onGo: setIndex }}
        onClose={() => {}}
      />
    </I18nProvider>
  );
}
