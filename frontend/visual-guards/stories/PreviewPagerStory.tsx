// CT story: the preview overlay carrying a pager (T-51 ①), with the caller's
// list state held here — exactly as `ChatGalleryPanel` holds it — so a step
// really re-renders the overlay with a new item instead of merely calling a spy.
//
// It exists for one question jsdom cannot answer: **does the keyboard survive
// using the buttons?** Stepping to the last item disables the button under the
// pointer, and a real browser blurs a focused element when it is disabled —
// jsdom does not, so only a real Chromium can tell the two bindings apart.
import { useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { MarkdownPreviewOverlay } from "../../src/components/MarkdownPreviewOverlay";

/** A 1x1 PNG per item, so the overlay renders a real <img> without a server. */
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

export function PreviewPagerStory({
  start = 0,
  withBackgroundInput = false,
}: {
  start?: number;
  /** A text field BEHIND the overlay. The overlay is deliberately not a focus
   * trap, so this is reachable — and the paging keys listen on `document`,
   * which hears a key being typed into it. */
  withBackgroundInput?: boolean;
}) {
  const items = ["one.png", "two.png", "three.png"];
  const [index, setIndex] = useState(start);
  return (
    <I18nProvider>
      {withBackgroundInput && (
        <input aria-label="background field" defaultValue="abcdef" />
      )}
      <MarkdownPreviewOverlay
        title={items[index]}
        imageSrc={PNG}
        pager={{ index, total: items.length, onGo: setIndex }}
        onClose={() => {}}
      />
    </I18nProvider>
  );
}

const LINES = ["Title", "本週進度：附件預覽已經上線，手機與電腦都看得到完整內容。", "下一步是補上說明。"];

const FILES = {
  markdown: { mime: "text/markdown", body: (lines: string[]) => "# " + lines.join("\n\n") },
  plain: { mime: "text/plain", body: (lines: string[]) => lines.join("\n") },
  json: { mime: "application/json", body: (lines: string[]) => JSON.stringify(lines) },
  video: { mime: "video/mp4", body: () => "" },
  image: {
    mime: "image/svg+xml",
    body: () =>
      '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500"><rect width="900" height="500" fill="#789"/></svg>',
  },
};

/** One of several attachments, so the paging chevrons are drawn. */
export function PreviewPagerFileStory({
  type,
  repeat = 1,
}: {
  type: keyof typeof FILES;
  repeat?: number;
}) {
  const { mime, body } = FILES[type];
  const dataUrl = `data:${mime};charset=utf-8,${encodeURIComponent(
    body(Array.from({ length: repeat }, () => LINES).flat()),
  )}`;
  const shared = {
    title: `note.${type}`,
    pager: { index: 1, total: 3, onGo: () => {} },
    onClose: () => {},
  };
  return (
    <I18nProvider>
      {type === "image" ? (
        <MarkdownPreviewOverlay {...shared} imageSrc={dataUrl} />
      ) : (
        <MarkdownPreviewOverlay {...shared} url={dataUrl} mime={mime} attachmentId="att-ct-paged" />
      )}
    </I18nProvider>
  );
}
