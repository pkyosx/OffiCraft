// CT story: a chat message and a reply-card answer that failed to send, in
// their real classes, at the width the guard sets. The chat row is the shared
// `OutgoingBubble` inside the production `.chat__body > .chat__messages`
// chain; the card is the real `ReplyCardWaitingBody`, whose outbox slot is
// seeded with an answer whose send is refused. A failed message also sits in
// the task card's `.task-card__outgoing`, where a touch screen keeps 刪除 up.
// `uploadedBytes` is how far the short-captioned 85 MB file has uploaded.
import { useState } from "react";
import { I18nProvider } from "../../src/i18n";
import { OutgoingBubble } from "../../src/components/OutgoingAttachments";
import { ReplyCardWaitingBody } from "../../src/components/ReplyCardBody";
import { replyCardAnswerDraftKey } from "../../src/lib/chatDraftStore";
import { sendOutgoing, type OutgoingMessage } from "../../src/lib/outbox";
import type { ReplyCard } from "../../src/api/adapter";
import "../../src/components/card-composer.css";

const LONG_NAME = "screen-recording-1205-the-second-take-with-the-error-from-the-start.mov";
const SIZE = 50646630;

function chatMessage(state: "sending" | "failed"): OutgoingMessage {
  return {
    id: `out-${state}`,
    text: "錄好的螢幕錄影傳給你，第 2 段開始是出錯的地方",
    files: [
      {
        key: `f-${state}`,
        file: new Blob(["x"]),
        previewUri: "",
        filename: LONG_NAME,
        size: SIZE,
        isImage: false,
        sentBytes: state === "sending" ? 21286093 : 0,
        uploadedId: null,
      },
    ],
    payload: null,
    state,
    postedId: null,
    deliverAttempted: false,
  };
}

// A 2×2 PNG, the thumbnail staging reads for an image.
const PNG_URI =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGNwaDgARAwQCgAoDgYBQzpj2gAAAABJRU5ErkJggg==";

const TEXT_ONLY: OutgoingMessage = {
  id: "out-text",
  text: "這句沒有附件",
  files: [],
  payload: null,
  state: "failed",
  postedId: null,
  deliverAttempted: true,
};

const PROGRESS_SIZE = 89128960;

function progressMessage(sentBytes: number): OutgoingMessage {
  return {
    id: "out-progress",
    text: "螢幕錄影",
    files: [
      {
        key: "f-progress",
        file: new Blob(["x"]),
        previewUri: "",
        filename: "rec-0042.mp4",
        size: PROGRESS_SIZE,
        isImage: false,
        sentBytes,
        uploadedId: null,
      },
    ],
    payload: null,
    state: "sending",
    postedId: null,
    deliverAttempted: false,
  };
}

const IMAGE_SENDING: OutgoingMessage = {
  id: "out-image-sending",
  text: "",
  files: [
    {
      key: "f-image-sending",
      file: new Blob(["x"]),
      previewUri: PNG_URI,
      filename: "IMG_0043.png",
      size: 2048,
      isImage: true,
      sentBytes: 1024,
      uploadedId: null,
    },
  ],
  payload: null,
  state: "sending",
  postedId: null,
  deliverAttempted: false,
};

const IMAGE: OutgoingMessage = {
  id: "out-image",
  text: "",
  files: [
    {
      key: "f-image",
      file: new Blob(["x"]),
      previewUri: PNG_URI,
      filename: "IMG_0042.png",
      size: 2048,
      isImage: true,
      sentBytes: 0,
      uploadedId: null,
    },
  ],
  payload: null,
  state: "failed",
  postedId: null,
  deliverAttempted: false,
};

const CARD: ReplyCard = {
  id: "rc-outgoing",
  from: "mira",
  kind: "decision",
  summary: "轉向測試：長聊天室的請示卡影片",
  body: "",
  options: [
    { text: "影片看完了，沒有關閉", aiPick: true },
    { text: "轉向時畫面關掉了", aiPick: false },
  ],
  selectMode: "single",
  status: "waiting",
  attachments: [],
  createdTs: Date.now() / 1000 - 600,
  answeredTs: null,
  chatMessageId: "msg-outgoing",
  answer: null,
  task: null,
};

export function OutgoingFailedStory({ uploadedBytes = 4500000 }: { uploadedBytes?: number }) {
  useState(() =>
    sendOutgoing(
      replyCardAnswerDraftKey(CARD.id),
      {
        text: "附上我手機的錄影，直轉橫、橫轉直各試了三次都正常。",
        files: [
          {
            key: "f-card",
            file: new Blob(["x"]),
            previewUri: "",
            filename: LONG_NAME,
            size: SIZE,
            isImage: false,
          },
        ],
        payload: { optionIdxs: [0], replyExcerpt: "" },
      },
      { deliver: () => Promise.reject(new Error("refused")) },
    ),
  );
  return (
    <I18nProvider>
      <div className="chat__body">
        <div className="chat__messages" data-testid="chat-messages">
          {(["sending", "failed"] as const).map((state) => (
            <OutgoingBubble
              key={state}
              message={chatMessage(state)}
              body={<div className="chat__msg-text doc-md">{chatMessage(state).text}</div>}
              onResend={() => {}}
              onDiscard={() => {}}
            />
          ))}
          {[TEXT_ONLY, IMAGE, IMAGE_SENDING, progressMessage(uploadedBytes)].map((m) => (
            <OutgoingBubble
              key={m.id}
              message={m}
              body={<div className="chat__msg-text doc-md">{m.text}</div>}
              onResend={() => {}}
              onDiscard={() => {}}
            />
          ))}
        </div>
      </div>
      <article className="task-card" data-testid="task-card">
        <div className="task-card__outgoing">
          <OutgoingBubble
            message={{ ...TEXT_ONLY, id: "out-task" }}
            body={<div className="chat__msg-text doc-md">{TEXT_ONLY.text}</div>}
            onResend={() => {}}
            onDiscard={() => {}}
          />
        </div>
      </article>
      <div className="replies">
        <article className="reply-card" data-testid="card">
          <ReplyCardWaitingBody card={CARD} onAnswer={async () => {}} />
        </article>
      </div>
    </I18nProvider>
  );
}
