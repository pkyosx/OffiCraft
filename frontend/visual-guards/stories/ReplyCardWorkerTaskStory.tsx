// CT story: the asking outsource worker's CURRENT TASK under the asker's name
// in the 請示卡's person block.
//
// Same philosophy as ReplyCardOpenerStory: RepliesPage owns live hooks this
// story does not wire up, so it reproduces the REAL DOM skeleton
// (PersonBlock / .reply-card__worker-task) against the
// REAL replies.css + office.css, and mounts the REAL components RepliesPage
// renders — `OutsourceTaskLine` and `CurrentTaskTitle`, not a hand-copied
// approximation, so a mutant in either can redden this guard.
//
// ⚠️ KNOWN BOUNDARY: the SKELETON is a copy. If RepliesPage moves the line out
// of the person block, this guard keeps measuring the old arrangement and
// stays green. What it does cover is the thing jsdom cannot see at all: with
// both stylesheets loaded and real layout in play, does the title actually
// clamp here the way it does in the rail, and does the card survive a long
// title at phone width without pushing the card into horizontal scroll.
import { I18nProvider } from "../../src/i18n";
import { CurrentTaskTitle } from "../../src/components/CurrentTaskTitle";
import { OutsourceTaskLine } from "../../src/components/OutsourcePanel";
import { PersonBlock } from "../../src/components/PersonBlock";
import { JumpToMessageIcon } from "../../src/components/replyCardActionIcons";
import { mkWorker, VERY_LONG_TITLE } from "./currentTaskFixtures";
import "../../src/components/replies.css";
import "../../src/components/card-head.css";
import "../../src/components/office.css";

export function ReplyCardWorkerTaskStory({
  codename = "O-30",
  taskNo = "t-3ed85291a010",
}: {
  codename?: string;
  taskNo?: string;
}) {
  const worker = mkWorker({ codename, taskNo });
  return (
    <I18nProvider>
      <div className="replies" style={{ padding: 12 }}>
        <article className="reply-card" data-testid="card">
          <header className="reply-card__head">
            <div className="reply-card__head-end">
              <div className="reply-card__actions">
                <button
                  type="button"
                  className="card-head__icon-btn"
                  aria-label="跳到原訊息"
                  title="跳到原訊息"
                >
                  <JumpToMessageIcon size={14} />
                </button>
              </div>
              <span className="reply-card__waited">已等你 25m</span>
            </div>
          </header>
          <PersonBlock
            name={codename}
            avatar={{ kind: "outsource" }}
            openLabel="傳訊息給開卡人"
            onOpen={() => {}}
            sub={
              <div className="reply-card__worker-task">
                <OutsourceTaskLine
                  worker={worker}
                  onOpenTask={() => {}}
                  idPrefix="reply-card-rc-1"
                />
                <CurrentTaskTitle
                  title={VERY_LONG_TITLE}
                  clamp
                  testid="reply-card-task-title-rc-1"
                />
              </div>
            }
          />
          <div className="reply-card__summary">要照這個方向做嗎？</div>
        </article>
      </div>
    </I18nProvider>
  );
}
