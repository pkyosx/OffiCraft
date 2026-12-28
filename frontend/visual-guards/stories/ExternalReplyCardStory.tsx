// CT stories for external reply cards: the answer page, and the card as a task
// shows it before, while and after someone outside is asked, and once the owner
// answered it, every free text one unbreakable token; and ordinary and external
// cards side by side in a chat and on the 請示 page.
import { I18nProvider } from "../../src/i18n";
import { ExternalAskPage } from "../../src/components/ExternalAskPage";
import { ChatReplyCard } from "../../src/components/ChatReplyCard";
import { ReplyCardHead } from "../../src/components/ReplyCardBody";
import { ReplyCardQuoteProvider } from "../../src/components/ChatSelectionReply";
import { RepliesPage } from "../../src/components/RepliesPage";
import { TaskReplyCard } from "../../src/components/TaskReplyCard";
import { ReplyCardsProvider } from "../../src/hooks/useReplyCards";
import { __injectMockReplyCard, mockApi } from "../../src/api/mock";
import type { ReplyCard } from "../../src/api/adapter";
import "../../src/components/office.css"; // the attachment chips a card draws
import "../../src/components/tasks.css";

const LONG = "x".repeat(160);
const TOKEN = "story-token";
const PICTURE =
  "data:image/svg+xml," +
  encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#8ab"/></svg>');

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
      waitingFor: `${LONG.slice(0, 20)} https://x.example/${LONG}`,
      allowAttachments: id === "rc-asked",
      answeredTs: null,
      link: `https://station.example/ask#${id === "rc-asked" ? TOKEN : id}`,
    },
    ...over,
  });
  const theirs = {
    external: { waitingFor: LONG, allowAttachments: false, answeredTs: now - 90, link: "https://station.example/ask#x" },
    externalAnswer: {
      optionIdxs: [0],
      text: LONG,
      attachments: [
        { id: "att-picture", url: PICTURE, filename: "plan.svg", mime: "image/svg+xml", isImage: true },
        { id: "att-file", url: "/api/chat/attachment/att-file", filename: `${LONG}.pdf`, mime: "application/pdf", isImage: false },
      ],
      secretProvided: false,
    },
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
  __injectMockReplyCard(card("rc-review", { ...theirs, external: { ...theirs.external, waitingFor: "Amy" } }));
  __injectMockReplyCard(card("rc-answered", { ...theirs, status: "answered", answeredTs: now - 60 }));
  __injectMockReplyCard(card("rc-expired", { status: "expired", expiredTs: now - 60 }));
  __injectMockReplyCard(card("rc-plain-expired", { external: null, status: "expired", expiredTs: now - 60 }));
}

/** A secret from outside under review; the eye shows `value`, or fails without one. */
export function ExternalSecretReviewStory({ value }: { value?: string }) {
  const now = Date.now() / 1000;
  mockApi.revealExternalSecret = async () => {
    if (value === undefined) throw new TypeError("offline");
    return value;
  };
  __injectMockReplyCard({
    id: "rc-secret",
    from: "mira",
    kind: "secret",
    summary: "Key?",
    body: "Why",
    options: [],
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: now - 600,
    answeredTs: null,
    chatMessageId: "msg-secret",
    answer: null,
    secret: { state: "waiting", providedTs: null, retrievedTs: null, expiresTs: null },
    external: { waitingFor: "Amy", allowAttachments: false, answeredTs: now - 90, link: null },
    externalAnswer: { optionIdxs: null, text: "", attachments: [], secretProvided: true },
  });
  return (
    <I18nProvider>
      <TaskReplyCard replyCardId="rc-secret" />
    </I18nProvider>
  );
}

/** One external card in a task that somebody outside has answered: under the owner's
 * review unless `over` settles it. */
export function ExternalAnsweredCardStory({ over = {} }: { over?: Partial<ReplyCard> }) {
  const now = Date.now() / 1000;
  __injectMockReplyCard({
    id: "rc-review",
    from: "mira",
    kind: "decision",
    summary: "紙舟展要用哪個場地？",
    body: "預計 60 人參加。",
    options: ["白室", "青室"].map((text) => ({ text, aiPick: false })),
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: now - 600,
    answeredTs: null,
    chatMessageId: "msg-review",
    answer: null,
    external: { waitingFor: "小禾（活動組）", allowAttachments: false, answeredTs: now - 90, link: "https://station.example/ask#review" },
    externalAnswer: { optionIdxs: [1], text: "不過要加 20 張椅子", attachments: [], secretProvided: false },
    ...over,
  });
  return (
    <I18nProvider>
      <TaskReplyCard replyCardId="rc-review" />
    </I18nProvider>
  );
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

/** An answer that can still be changed: the second of four options. */
export function ExternalAskChangeStory() {
  const now = Date.now() / 1000;
  __injectMockReplyCard({
    id: "rc-change",
    from: "mira",
    kind: "decision",
    summary: "Keep the field?",
    body: "Why",
    options: ["Keep", "Remove", "Later", "Ask Bo"].map((text) => ({ text, aiPick: false })),
    selectMode: "single",
    status: "waiting",
    attachments: [],
    createdTs: now - 600,
    answeredTs: null,
    chatMessageId: "msg-change",
    answer: null,
    external: { waitingFor: "Amy", allowAttachments: false, answeredTs: now - 90, link: "https://station.example/ask#change" },
    externalAnswer: { optionIdxs: [1], text: "", attachments: [], secretProvided: false },
  });
  window.history.replaceState({}, "", "/ask#change");
  return (
    <I18nProvider visitorLanguage="zh">
      <ExternalAskPage />
    </I18nProvider>
  );
}

/** The first line of a card in every state, external where that makes another state. */
export function ReplyCardStatesStory() {
  return (
    <I18nProvider>
      <div style={{ display: "flex", flexDirection: "column", gap: 12, background: "var(--color-card)" }}>
        {(
          [
            ["waiting", "waiting", false],
            ["external", "external", true],
            ["review", "waiting", true],
            ["snoozed", "snoozed", false],
            ["answered", "answered", false],
            ["expired", "expired", false],
          ] as const
        ).map(([id, state, external]) => (
          <article key={id} className="reply-card" data-reply-card-id={id}>
            <ReplyCardHead id={`rc-${id}`} state={state} external={external} lapsed={false}>
              {null}
            </ReplyCardHead>
          </article>
        ))}
      </div>
    </I18nProvider>
  );
}

/** The quiet number of the 請示 page's labels, on an idle and on the selected label. */
export function ReplyTabNumbersStory() {
  return (
    <div className="replies__tabs" style={{ display: "flex", gap: 12, background: "var(--color-bg)" }}>
      {["choice-chip", "choice-chip choice-chip--active"].map((chip) => (
        <button type="button" className={chip} key={chip}>
          <span className="replies__tab-quiet" data-testid="number">
            12
          </span>
        </button>
      ))}
    </div>
  );
}

export function ExternalTaskCardsStory() {
  seed();
  return (
    <I18nProvider>
      {/* A task's ordinary card is see-through: what shows under it is the task's own card. */}
      <div
        data-testid="column"
        style={{ display: "flex", flexDirection: "column", gap: 12, width: "100%", background: "var(--color-card)" }}
      >
        {["rc-plain", "rc-asked", "rc-review", "rc-answered", "rc-plain-answered"].map((id) => (
          <TaskReplyCard key={id} replyCardId={id} />
        ))}
      </div>
    </I18nProvider>
  );
}

const CHAT_CARDS = [
  ["rc-plain", "waiting"],
  ["rc-plain-answered", "answered"],
  ["rc-plain-expired", "expired"],
  ["rc-asked", "waiting"],
  ["rc-review", "waiting"],
  ["rc-answered", "answered"],
  ["rc-expired", "expired"],
] as const;

export function ExternalChatCardsStory() {
  seed();
  return (
    <I18nProvider>
      <ReplyCardsProvider>
        <ReplyCardQuoteProvider>
          {CHAT_CARDS.map(([id, status]) => (
            <ChatReplyCard
              key={id}
              replyCardId={id}
              fallbackSummary={id}
              initialStatus={status}
              initialExternal={!id.startsWith("rc-plain")}
            />
          ))}
        </ReplyCardQuoteProvider>
      </ReplyCardsProvider>
    </I18nProvider>
  );
}

export function ExternalDeskStory() {
  seed();
  return (
    <I18nProvider>
      <ReplyCardsProvider>
        <RepliesPage />
      </ReplyCardsProvider>
    </I18nProvider>
  );
}
