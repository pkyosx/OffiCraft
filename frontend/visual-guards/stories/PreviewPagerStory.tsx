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

const PAGED_LINES = ["Title", "本週進度：附件預覽已經上線，手機與電腦都看得到完整內容。", "下一步是補上說明。"];

/** One of several attachments, so the paging chevrons are drawn. */
export function PreviewPagerFileStory({
  type,
  repeat = 1,
  comments = false,
}: {
  type: "markdown" | "plain" | "image";
  repeat?: number;
  comments?: boolean;
}) {
  const lines = Array.from({ length: repeat }, () => PAGED_LINES).flat();
  const file = {
    markdown: { name: "note.md", mime: "text/markdown", body: "# " + lines.join("\n\n") },
    plain: { name: "note.txt", mime: "text/plain", body: lines.join("\n") },
    image: {
      name: "pic.svg",
      mime: "image/svg+xml",
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="500"><rect width="900" height="500" fill="#789"/></svg>',
    },
  }[type];
  const url = `data:${file.mime};charset=utf-8,${encodeURIComponent(file.body)}`;
  return (
    <I18nProvider>
      <MarkdownPreviewOverlay
        title={file.name}
        url={type === "image" ? undefined : url}
        imageSrc={type === "image" ? url : undefined}
        mime={file.mime}
        attachmentId="att-ct-paged"
        docComments={comments ? { recipient: { id: "m-mira", name: "Mira", roster: "active" } } : undefined}
        pager={{ index: 1, total: 3, onGo: () => {} }}
        onClose={() => {}}
      />
    </I18nProvider>
  );
}
