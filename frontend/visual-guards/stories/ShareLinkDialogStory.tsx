import { I18nProvider } from "../../src/i18n";
import { MarkdownPreviewOverlay } from "../../src/components/MarkdownPreviewOverlay";


const DATA_URL = "data:text/markdown;charset=utf-8," + encodeURIComponent("# 交付清單\n\n內容");

export function ShareLinkDialogStory({ name }: { name: string }) {
  return (
    <I18nProvider>
      <MarkdownPreviewOverlay
        title={name}
        url={DATA_URL}
        attachmentId={"att-" + "0123456789ab".repeat(8)}
        mime="text/markdown"
        onClose={() => {}}
      />
    </I18nProvider>
  );
}
