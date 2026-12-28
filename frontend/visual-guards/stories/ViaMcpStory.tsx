// CT story: what the owner sent through a connected AI tool, in the REAL
// <ChatArea> — messages of every kind that starts with the tool's name, twins
// typed in OffiCraft to measure against, and an answered card.
import { I18nProvider } from "../../src/i18n";
import { api } from "../../src/api";
import type { ChatMessage, ReplyCard } from "../../src/api/adapter";
import { ChatArea } from "../../src/components/ChatArea";
import { ReplyCardsProvider } from "../../src/hooks/useReplyCards";
import type { Member } from "../../src/types";
import "../../src/components/chrome.css";
import "../../src/components/office.css";

const PEER = "m-cccccccccccc";
const TS = 1798450000;
const LONG_NAME = "Seth's second Claude on the office laptop";
const TEXT = "再幫我跟大家說一聲：會議改到下午三點，地點不變，資料請在兩點前放進共享資料夾，來不及的先告訴我。";

const mine = (id: string, body: string, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id, from: "owner", to: PEER, body, ts: TS, attachments: [], replyCardId: null, ...over,
});
const log: ChatMessage[] = [
  mine("typed", TEXT),
  mine("text", TEXT, { viaMcp: "Claude" }),
  mine("link", "[會議室的預約頁](https://example.com/room) 先幫我看一下。", { viaMcp: "Claude" }),
  mine("short", "好，謝謝", { viaMcp: "我的手機" }),
  mine("long-name", "好", { viaMcp: LONG_NAME }),
  mine("quote", "改到三點。", {
    viaMcp: "Claude", replyTo: "p1",
    replyToChat: { id: "p1", from: PEER, fromName: "Cara", to: "owner", toName: "", content: "明天的會議要改到幾點？", deleted: false },
  } as Partial<ChatMessage>),
  mine("list", "請準備：\n\n- 上週的數字\n- 這週的計畫", { viaMcp: "Claude" }),
  mine("image", "", {
    viaMcp: "Claude",
    attachments: [{ id: "att-i", url: "/api/chat/attachment/att-i", filename: "room.png", mime: "image/png", isImage: true }],
  } as Partial<ChatMessage>),
  mine("file", "", {
    viaMcp: "Claude",
    attachments: [{ id: "att-f", url: "/api/chat/attachment/att-f", filename: "會議資料.pdf", mime: "application/pdf", isImage: false }],
  } as Partial<ChatMessage>),
  { ...mine("card", "明天的會議要改到下午三點嗎？"), from: PEER, to: "owner", replyCardId: "rc-1a2b3c", replyCardStatus: "answered" },
  mine("unread", "收到了嗎", { viaMcp: "Claude", ts: TS + 60 }),
];
const card: ReplyCard = {
  id: "rc-1a2b3c", from: PEER, kind: "decision", summary: "明天的會議要改到下午三點嗎？", body: "",
  options: [{ text: "改到下午三點", aiPick: true }, { text: "維持原本時間", aiPick: false }],
  selectMode: "single", status: "answered", attachments: [], createdTs: TS, answeredTs: TS + 30, chatMessageId: "card",
  answer: { optionIdxs: [0], text: "", attachments: [], answeredVia: LONG_NAME },
} as ReplyCard;

api.listChat = async () => log;
api.listChatWindow = async () => [];
api.listChatReads = async () => [{ readerId: PEER, peerId: "owner", lastReadTs: TS }];
api.markChatRead = async () => undefined as never;
api.subscribeEvents = () => () => {};
api.getReplyCard = async () => card;

const peer = { id: PEER, name: "Cara", role: "assistant", roleName: "助理", status: "online", lifecycle: "online", kind: "staff" } as Member;

export function ViaMcpStory() {
  return (
    <I18nProvider>
      <ReplyCardsProvider>
        <div className="app" style={{ height: 2600 }}>
          <main className="app__main">
            <div className="office">
              <aside className="office__members" />
              <section className="office__chat">
                <ChatArea member={peer} members={[peer]} workers={[]} rosterSettled />
              </section>
            </div>
          </main>
        </div>
      </ReplyCardsProvider>
    </I18nProvider>
  );
}
