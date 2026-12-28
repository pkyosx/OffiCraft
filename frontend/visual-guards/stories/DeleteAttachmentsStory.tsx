import { I18nProvider } from "../../src/i18n";
import { AttachmentStrip } from "../../src/components/AttachmentStrip";
import { ChatGalleryPanel } from "../../src/components/ChatGalleryPanel";
import { MarkdownPreviewOverlay } from "../../src/components/MarkdownPreviewOverlay";
import { TaskCard } from "../../src/components/TaskCard";
import "../../src/components/office.css";
import "../../src/components/replies.css";
import type { Member } from "../../src/types";
import { FILES, IMAGE_DATA_URL, LONG_NAME, SOON } from "./deleteAttachmentsData";
import { MIRA, mkTask, NOOP, serveArtifacts, WORKERS } from "./taskFixtures";

/** The gallery in the pane it is positioned against. */
export function GalleryStory() {
  return (
    <I18nProvider>
      <div className="chat" style={{ position: "relative", height: "100vh", width: "100%" }}>
        <ChatGalleryPanel member={{ id: "mira", name: "Mira" } as Member} onClose={() => {}} />
      </div>
    </I18nProvider>
  );
}

const PREVIEW = {
  title: LONG_NAME,
  attachmentId: "att-many",
  canDelete: true,
  pager: { index: 0, total: 12, onGo: () => {} },
  onClose: () => {},
};

export function PreviewStory({ kind }: { kind: "text" | "image" }) {
  return (
    <I18nProvider>
      {kind === "image" ? (
        <MarkdownPreviewOverlay {...PREVIEW} url={IMAGE_DATA_URL} mime="image/svg+xml" />
      ) : (
        <MarkdownPreviewOverlay
          {...PREVIEW}
          url={"data:text/markdown;charset=utf-8," + encodeURIComponent("# 關卡")}
          mime="text/markdown"
          docComments={{ recipient: { id: "mira", name: "Mira", roster: "active" } }}
        />
      )}
    </I18nProvider>
  );
}

const TASK = serveArtifacts(
  mkTask({
    id: "t-delete",
    taskNo: "t-delete",
    title: "關卡",
    artifactCount: 1,
    artifacts: [
      {
        id: "ta-gone",
        kind: "image",
        url: "",
        name: LONG_NAME,
        description: "",
        filename: "shot.png",
        mime: "image/png",
        attachmentId: "att-gone",
        deleted: SOON,
        createdTs: 0,
        createdBy: "mira",
        versionCount: 2,
      },
    ],
  }),
);

/** Deleted files in each box that holds them, in its real ancestors. */
export function DeletedFilesStory() {
  return (
    <I18nProvider>
      <div className="app">
        <main className="app__main">
          <div className="chat__messages">
            {["", " chat__msg--me"].map((who) => (
              <div className={`chat__msg${who}`} key={who}>
                <div className="chat__msg-line">
                  <div className="chat__msg-content">
                    <div className="chat__msg-bubble">
                      <AttachmentStrip
                        attachments={FILES}
                        className="chat__msg-attachments"
                        itemClassName="chat__msg-attachment"
                        imageClassName="chat__msg-image"
                      />
                    </div>
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="reply-card">
            <AttachmentStrip
              attachments={FILES}
              className="reply-card__answer-atts"
              imageClassName="reply-card__answer-image"
            />
          </div>
          <TaskCard
            task={TASK}
            members={[MIRA]}
            workers={WORKERS}
            nowTs={3000}
            onTerminate={NOOP as never}
            onMarkDuplicate={NOOP as never}
            onSetPriority={NOOP as never}
            onSendMessage={NOOP as never}
            onReassign={NOOP as never}
            onHydrate={async () => TASK}
          />
        </main>
      </div>
    </I18nProvider>
  );
}
