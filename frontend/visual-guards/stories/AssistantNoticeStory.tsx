import "../../src/styles/global.css";
import "../../src/components/profile-dropdown.css";
import { AssistantNotice } from "../../src/components/AssistantNotice";
import { I18nProvider } from "../../src/i18n";

/** The dialog opened from inside the avatar menu. */
export function AssistantNoticeStory() {
  return (
    <I18nProvider>
      <div style={{ position: "relative", height: 40 }}>
        <div className="profile-dd" style={{ minHeight: 600 }}>
          <AssistantNotice text="已交由 Mira 處理：協助加入加密通道。全部加入後，Mira 會在聊天室告訴你。" onClose={() => {}} />
        </div>
      </div>
    </I18nProvider>
  );
}
