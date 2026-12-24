// CT stories for external reply cards: the answer page, and the card as a task
// shows it before, while and after someone outside is asked, and once the owner
// answered it, every free text one unbreakable token.
import { I18nProvider } from "../../src/i18n";
import { ExternalAskPage } from "../../src/components/ExternalAskPage";
import { TaskReplyCard } from "../../src/components/TaskReplyCard";
import { __injectMockReplyCard } from "../../src/api/mock";
import type { ReplyCard } from "../../src/api/adapter";
import "../../src/components/office.css"; // the attachment chips a card draws
import "../../src/components/tasks.css";

const LONG = "x".repeat(160);
const TOKEN = "story-token";

let seeded = false;
function seed() {
  if (seeded) return;
  seeded = true;
  const now = Date.now() / 1000;
  const card = (id: string, over: Partial<ReplyCard>): ReplyCard => ({
    id,
    from: "mira",
    kind: "decision",
    summary: LONG,
    body: LONG,
    options: [
      { text: LONG, aiPick: true },
      { text: "B", aiPick: false },
    ],
    selectMode: "multi",
    status: "waiting",
    attachments: [
      { id: "att-1", filename: `${LONG}.csv`, mime: "text/csv", isImage: false, url: "/api/external-cards/x/attachments/att-1" },
    ],
    createdTs: now - 600,
    answeredTs: null,
    chatMessageId: `msg-${id}`,
    answer: null,
    external: {
      message: LONG,
      externalNote: LONG,
      answeredTs: null,
      link: `https://station.example/ask#${id === "rc-asked" ? TOKEN : id}`,
    },
    ...over,
  });
  const theirs = {
    external: { message: LONG, externalNote: LONG, answeredTs: now - 90, link: "https://station.example/ask#x" },
    externalAnswer: { optionIdxs: [0], text: LONG, secretProvided: false },
  };
  __injectMockReplyCard(card("rc-plain", { external: null }));
  __injectMockReplyCard(
    card("rc-plain-answered", {
      external: null,
      status: "answered",
      answeredTs: now - 60,
      answer: { optionIdxs: [0], text: "", attachments: [] },
    }),
  );
  __injectMockReplyCard(card("rc-asked", {}));
  __injectMockReplyCard(card("rc-review", theirs));
  __injectMockReplyCard(card("rc-answered", { ...theirs, status: "answered", answeredTs: now - 60 }));
}

export function ExternalAskStory() {
  seed();
  window.history.replaceState({}, "", `/ask#${TOKEN}`);
  return (
    <I18nProvider visitorLanguage="zh">
      <ExternalAskPage />
    </I18nProvider>
  );
}

export function ExternalTaskCardsStory() {
  seed();
  return (
    <I18nProvider>
      <div data-testid="column" style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%" }}>
        {["rc-plain", "rc-asked", "rc-review", "rc-answered", "rc-plain-answered"].map((id) => (
          <TaskReplyCard key={id} replyCardId={id} />
        ))}
      </div>
    </I18nProvider>
  );
}
