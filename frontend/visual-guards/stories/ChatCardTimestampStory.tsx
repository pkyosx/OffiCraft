import { useEffect, useRef, useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { ChatReplyCard } from "../../src/components/ChatReplyCard";
import {
  ChatSelectionReply,
  ReplyCardQuoteProvider,
} from "../../src/components/ChatSelectionReply";
import { __injectMockReplyCard, __resetMock } from "../../src/api/mock";
import type { ReplyCard } from "../../src/api/adapter";
import type { ReplyCardState } from "../../src/components/ReplyCardBody";
import { ReplyCardsProvider } from "../../src/hooks/useReplyCards";

const SUMMARY_LINE = "要現在把這份設定同步到 Jira 嗎？";

// A summary is agent-written markdown, and a fenced block in it is common; this
// line has no break opportunity, so it is wider than the card at every width.
const UNBREAKABLE_CODE =
  "officraft-sync--target=jira--project=DEMO--fields=summary,description,labels,assignee,priority,components,fixVersions,duedate,reporter,watchers,attachments,subtasks,issuelinks,worklog--transition=in-review--notify=reporter,watchers--dry-run=false";

const CARD: ReplyCard = {
  id: "rc-chat-timestamp",
  from: "mira",
  kind: "decision",
  summary: `${SUMMARY_LINE}\n\n\`\`\`\n${UNBREAKABLE_CODE}\n\`\`\``,
  body: "同步之前先確認一次，這段內容讓卡片保持接近真實回覆卡的高度。",
  options: [{ text: "核可，同步上去", aiPick: true }, { text: "先不要", aiPick: false }],
  selectMode: "single",
  status: "waiting",
  attachments: [],
  createdTs: 1786000000,
  answeredTs: null,
  chatMessageId: "msg-chat-timestamp",
  answer: null,
};

const LONG_SUMMARY_LINE = SUMMARY_LINE.repeat(12);

// The multi-select twin, for the 全選 / 清除 line on the chat card's narrow
// content column.
const MULTI_CARD: ReplyCard = {
  ...CARD,
  options: [
    { text: "核可，同步上去", aiPick: true },
    { text: "只同步標籤", aiPick: false },
    { text: "先不要", aiPick: false },
  ],
  selectMode: "multi",
};

function cardInState(state: ReplyCardState): ReplyCard {
  const now = Date.now() / 1000;
  const base = { ...CARD, id: `rc-chat-${state}` };
  switch (state) {
    case "waiting":
      return base;
    case "external":
      return {
        ...base,
        external: {
          waitingFor: "Amy（PM）",
          allowAttachments: false,
          answeredTs: null,
          link: "https://station.example/ask#0",
        },
      };
    case "snoozed":
      return { ...base, snoozedUntilTs: now + 3600 };
    case "answered":
      return {
        ...base,
        status: "answered",
        answeredTs: now - 600,
        answer: { optionIdxs: [0], text: "", attachments: [] },
      };
    case "expired":
      return { ...base, status: "expired", expiredTs: now - 600 };
  }
}

function ChatCardMessage({
  status,
  id = CARD.id,
  summary = SUMMARY_LINE,
}: {
  status: ReplyCard["status"];
  id?: string;
  summary?: string;
}) {
  return (
    <div className="chat__msg chat__msg--card" data-testid="chat-card-row">
      <div className="chat__msg-meta">
        <span className="chat__msg-name">Mira</span>
      </div>
      <div className="chat__msg-line">
        <div className="chat__msg-content">
          <ChatReplyCard
            replyCardId={id}
            fallbackSummary={summary}
            initialStatus={status}
          />
        </div>
        <div className="chat__msg-sidemeta">
          <span className="chat__msg-time" data-testid="chat-card-time">
            01:11 AM
          </span>
        </div>
      </div>
    </div>
  );
}

/** `answered`: the same card, answered ten minutes ago. `states`: instead,
 * one folded card per state, each with a summary too long for one line. */
export function ChatCardTimestampStory({
  answered = false,
  states,
  multi = false,
}: {
  answered?: boolean;
  states?: ReplyCardState[];
  /** The waiting card is multi-select instead. */
  multi?: boolean;
}) {
  const [seeded, setSeeded] = useState(false);
  const messagesRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    __resetMock();
    if (states) {
      for (const state of states) __injectMockReplyCard(cardInState(state));
      setSeeded(true);
      return;
    }
    __injectMockReplyCard(
      answered
        ? {
            ...CARD,
            status: "answered",
            answeredTs: Date.now() / 1000 - 600,
            answer: { optionIdxs: [0], text: "", attachments: [] },
          }
        : multi
          ? MULTI_CARD
          : CARD,
    );
    setSeeded(true);
  }, [answered, states, multi]);

  if (!seeded) return null;

  return (
    <I18nProvider>
      <div className="app">
        <main className="app__main" data-testid="app-main">
          <div className="office" style={{ height: "100%" }}>
            <aside className="office__members" aria-hidden="true" />
            <section className="office__chat">
              <div className="chat">
                <ReplyCardQuoteProvider>
                  <ChatSelectionReply root={messagesRef} />
                  <div className="chat__body">
                    <div
                      className="chat__messages"
                      data-testid="chat-messages"
                      ref={messagesRef}
                    >
                      {states ? (
                        <ReplyCardsProvider>
                          {states.map((state) => (
                            <ChatCardMessage
                              key={state}
                              id={cardInState(state).id}
                              status={cardInState(state).status}
                              summary={LONG_SUMMARY_LINE}
                            />
                          ))}
                        </ReplyCardsProvider>
                      ) : (
                        <ChatCardMessage status={answered ? "answered" : "waiting"} />
                      )}
                    </div>
                  </div>
                </ReplyCardQuoteProvider>
              </div>
            </section>
          </div>
        </main>
      </div>
    </I18nProvider>
  );
}
