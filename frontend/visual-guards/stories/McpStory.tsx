// CT story for talking to members from an AI tool: the real settings page with a
// connection that covers every staff member by name, the real allow page, and the
// robot before 已讀 on a message and before 你選的 on an answered card.
import { useEffect, useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { __injectMockReplyCard, __resetMock, mockApi } from "../../src/api/mock";
import { ChatReplyCard } from "../../src/components/ChatReplyCard";
import { McpConsentPage } from "../../src/components/McpConsentPage";
import { SettingsPage } from "../../src/components/SettingsPage";
import { ViaMcpIcon } from "../../src/components/ViaMcpIcon";
import { ReplyCardsProvider } from "../../src/hooks/useReplyCards";

const CARD_ID = "rc-via-mcp";

function Marks() {
  return (
    <ReplyCardsProvider>
      <div className="chat__body">
        <div className="chat__messages">
          <div className="chat__msg chat__msg--me">
            <div className="chat__msg-line">
              <div className="chat__msg-sidemeta">
                <span className="chat__msg-marks" data-testid="marks">
                  <ViaMcpIcon tool="Claude" on="message" />
                  <span className="chat__msg-read">已讀</span>
                </span>
                <span className="chat__msg-time">11:59 PM</span>
              </div>
              <div className="chat__msg-content">
                <div className="chat__msg-bubble">{"幫我問一下明天的會議改到幾點。".repeat(6)}</div>
              </div>
            </div>
          </div>
          <div className="chat__msg chat__msg--card">
            <div className="chat__msg-line">
              <div className="chat__msg-content">
                <ChatReplyCard replyCardId={CARD_ID} fallbackSummary="要現在同步嗎？" initialStatus="answered" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </ReplyCardsProvider>
  );
}

export function McpStory({ mode }: { mode: "settings" | "consent" | "marks" }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void (async () => {
      __resetMock();
      const staff = (await mockApi.listMembers()).filter((m) => m.kind === "staff").map((m) => m.id);
      for (const c of await mockApi.listMcpConnections())
        await mockApi.updateMcpConnection(c.id, { allMembers: false, allOutsource: true, memberIds: staff });
      __injectMockReplyCard({
        id: CARD_ID,
        from: "mira",
        kind: "decision",
        summary: "要現在同步嗎？",
        body: "",
        options: [{ text: "同步", aiPick: true }, { text: "先不要", aiPick: false }],
        selectMode: "single",
        status: "answered",
        attachments: [],
        createdTs: 1786000000,
        answeredTs: Date.now() / 1000 - 600,
        chatMessageId: "msg-via-mcp",
        answer: { optionIdxs: [0], text: "", attachments: [], answeredVia: "Claude" },
      });
      setReady(true);
    })();
  }, []);
  if (!ready) return null;
  return (
    <I18nProvider>
      {mode === "settings" && (
        <div className="app">
          <main className="app__main">
            <SettingsPage />
          </main>
        </div>
      )}
      {mode === "consent" && <McpConsentPage query="?state=1" goTo={() => {}} />}
      {mode === "marks" && <Marks />}
    </I18nProvider>
  );
}
