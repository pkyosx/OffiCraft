// CT story: the real <ChatArea> + useChat + outbox against an api seam whose
// uploads the spec settles through `window.__outgoingFollow`; the send's own
// refresh brings the stored message in.
//
// Every commit a thread read brings is held for 40ms, as on a phone: long
// enough for the browser to paint and dispatch scroll events before React runs
// that commit's passive effects. On a fast desktop that window closes and the
// order the guard is about never happens.
import { useLayoutEffect, useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { ChatArea } from "../../src/components/ChatArea";
import { api } from "../../src/api";
import type { ChatMessage } from "../../src/api/adapter";
import type { Member } from "../../src/types";
import "../../src/components/office.css";

const OWNER = "owner";
const PEER = "m-dddddddddddd";
const SLOW_COMMIT_MS = 40;

const log: ChatMessage[] = [];
const base = Math.floor(Date.now() / 1000) - 3600;
for (let i = 0; i < 30; i += 1) {
  log.push({
    id: `F${i}`,
    from: i % 2 === 0 ? PEER : OWNER,
    to: i % 2 === 0 ? OWNER : PEER,
    body: `第 ${i} 則（一般）—— 一句普通長度的內容，好讓每一列都有真的高度。`,
    ts: base + i,
    attachments: [],
    replyCardId: null,
  });
}

type Upload = { resolve: (id: string) => void; reject: (e: Error) => void };

declare global {
  interface Window {
    __outgoingFollow: { uploads: Upload[] };
  }
}

window.__outgoingFollow = { uploads: [] };

let slowCommit: () => void = () => {};

api.listChat = async () => {
  await new Promise((r) => setTimeout(r, 20));
  slowCommit();
  return log.slice(-30);
};
api.listChatWindow = async () => [];
api.listChatReads = async () => [];
api.markChatRead = async () => undefined as never;
api.subscribeEvents = () => () => {};
api.listChatAttachments = async () => [];
api.uploadAttachment = (_file, _filename, onProgress) =>
  new Promise<string>((resolve, reject) => {
    onProgress?.(1024);
    window.__outgoingFollow.uploads.push({ resolve, reject });
  });
api.postChat = async (msg) => {
  const id = `P${log.length}`;
  log.push({
    id,
    from: OWNER,
    to: msg.to,
    body: msg.body,
    ts: Math.floor(Date.now() / 1000),
    attachments: (msg.attachments ?? []).map((a) => ({
      id: a.id,
      filename: "screen-recording.mp4",
      mime: "video/mp4",
      isImage: false,
      url: `/api/chat/attachment/${a.id}`,
    })),
    replyCardId: null,
  });
  return id;
};

const peer: Member = {
  id: PEER,
  name: "Kai",
  role: "assistant",
  status: "online",
  lifecycle: "online",
  model: "opus",
  effort: "medium",
  kind: "staff",
  desiredMachineId: "",
  machine: null,
  account: null,
  contextPct: null,
  estimatedCost: null,
  bankedCost: null,
  terminalAttachCommand: "",
  refocusSince: null,
  lastOp: "",
  lastOpOk: null,
  lastOpLog: "",
  lastOpAt: null,
  unreadCount: 0,
};

function SlowCommit() {
  const [n, setN] = useState(0);
  slowCommit = () => setN((x) => x + 1);
  useLayoutEffect(() => {
    const until = performance.now() + SLOW_COMMIT_MS;
    while (performance.now() < until);
  }, [n]);
  return null;
}

export function ChatOutgoingFollowStory({ widthPx, heightPx }: { widthPx: number; heightPx: number }) {
  return (
    <I18nProvider>
      <div
        style={{
          width: widthPx,
          height: heightPx,
          display: "grid",
          gridTemplateColumns: "1fr",
          background: "var(--color-main-bg)",
        }}
      >
        <SlowCommit />
        <ChatArea key={peer.id} member={peer} members={[peer]} workers={[]} />
      </div>
    </I18nProvider>
  );
}
