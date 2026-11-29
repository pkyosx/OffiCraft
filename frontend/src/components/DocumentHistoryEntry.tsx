// components/DocumentHistoryEntry.tsx — 版本紀錄 的唯一入口 (T-1f39, owner
// 2026-07-31).
//
// 這支檔案守三件事：
//   1. 版本紀錄是文件第一行、緊接在鉛筆後面的 file-clock 圖示鈕（DocHeadIcons），
//      不必進編輯模式就能開。編輯中不畫它（那一格換成 取消／完成編輯），或被編輯
//      視窗蓋住，所以還原不會被之後存下的舊草稿蓋回去。站在哪一份文件的標題列，就是哪一份的歷史。
//   2. **點了才打 API**。`useDocumentHistory` 的 enabled 就是這件事本身；沒點開
//      的編輯面一通請求都不發。
//   3. **重置變成清單最後一項「預設內容」**。有 seed 預設的文件（`onReset`）才有
//      這一項；沒有的（自訂角色、自訂任務手冊）不能長出一個按了會被拒絕的入口。它現在
//      是重置的唯一入口，所以走跟還原一模一樣的破壞性確認框。
//
// 清單列本身沿用原本卡片的內容（時間／修改者／逐欄預覽／超上限的不可還原徽章），點一列進 DocumentHistoryModal 讀、比、還原，讀完可以退回清單。
//
// T-40f0（owner rc-28885813e065 ①）:「預設內容」那一列**行為與其他版本完全一致**。
// 在此之前它是唯一一列點下去直接跳還原確認的——因為 seed 的內容根本沒交到前端，
// 伺服器只在「重置之後」才吐出它。現在它一樣先進 DocumentHistoryModal（帶 `seed`），
// 先看得到內容與差異，還原仍在同一個破壞性確認框後面。
// 🔴 兩件事刻意沒變：那一列站的位置（入口不變、不會更難找），以及「預設內容不做別人
//    的人質」——它仍然在 GET 版本清單失敗時照樣長出來，而且 seed 內容自己那個 GET
//    失敗時，還原照樣按得下去（modal 的 `seedUnavailable` 誠實說明看不到，而不是
//    假裝這個版本是空白的）。

import { useState } from "react";
import { useI18n } from "../i18n";
import type { DocumentHistoryEntryView, DocumentKind } from "../types";
import {
  useDocumentHistory,
  useDocumentRevision,
} from "../hooks/useDocumentHistory";
import { useDocumentSeed } from "../hooks/useDocumentSeed";
import { useMembers } from "../hooks/useMembers";
import { useServerSettings } from "../hooks/useServerSettings";
import { useOwnerDisplayName } from "../hooks/useOwnerName";
import { OWNER_ACTOR_ID, actorDisplayName } from "../lib/actorLabel";
import { capForKind, contentSizes, docCapBlockedFields } from "../api/docCap";
import type { DocCaps } from "../api/docCap";
import { TASK_EVENT_CAP_CHARS_DEFAULT } from "../api/docCap";
import { documentHasContent } from "../lib/docHistoryFields";
import { formatAbsolute } from "../lib/dateFormat";
import { DocumentHistoryModal } from "./DocumentHistoryModal";
import { HistoryListWindow } from "./HistoryWindow";
import { HistoryIconButton } from "./DocHeadIcons";
// The list wears the modal shell (`.doc-hist-modal*`) and the row atoms that
// still live in the settings sheet (`.doc-hist__*`, `.doc-btn`, `.set-badge`),
// so it imports BOTH — the styleOwnership rule: draw a sheet's classes, own its
// import.
import "./doc-hist-modal.css";
import "./settings.css";

export interface DocumentHistoryEntryProps {
  kind: DocumentKind;
  /** "global" | role key | task id | type_key. A role journal is addressed by
   * the BARE role key; the old "<role_key>::<task_type>" shape is refused by
   * the server. */
  docKey: string;
  /** Names the document the list belongs to, in the list's own header. */
  title: string;
  /** Appended to the icon's accessible name (see `HistoryIconButton`). */
  subject?: string;
  /** Overrides the one-line note under that header (the 任務定義 page needs it:
   * its 用途／識別鍵 edits are not versioned at all). */
  note?: string;
  /**
   * The LIVE document values, under the same wire field names the revisions
   * use. TWO jobs: the `before` side of the server size cap, and the `after`
   * side of the modal's diff. Pass `undefined` while the doc is still loading:
   * the list then abstains from marking rather than judging every revision
   * against an empty document, and the diff says it cannot compare yet instead
   * of claiming the whole document was deleted. See api/docCap.ts.
   */
  currentContent?: Record<string, string>;
  /**
   * True when THIS document can be deleted whole from the cockpit (a custom
   * task manual, a custom role). Such a delete keeps no history, so the list states
   * that limit — otherwise it reads as a general undo. Left false where no
   * delete flow exists (global context, seed roles): a footnote that
   * is false for the document on screen is worse than no footnote.
   */
  docDeletable?: boolean;
  /** Re-read the document this entry sits in, after a successful restore of
   * `restored` (undefined when the version's content was never read). */
  onRestored?: (restored?: Record<string, string>) => Promise<unknown> | void;
  /**
   * Restore the FILE SEED — the document's shipped default. Present only where
   * one exists; where it does not (custom roles, custom task manuals) the
   * 預設內容 row must not appear, because the server refuses that reset. This is
   * now the ONLY reset affordance in the cockpit.
   */
  onReset?: () => Promise<unknown> | void;
  /** Replaces the 預設內容 confirmation where the reset rewrites more than
   * this document. */
  seedConfirm?: string;
  /** Dead while the surrounding editor has a write in flight. */
  disabled?: boolean;
}

export function DocumentHistoryEntry(props: DocumentHistoryEntryProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <HistoryIconButton
        testId={`doc-history-entry-${props.kind}`}
        subject={props.subject}
        disabled={props.disabled}
        onClick={() => setOpen(true)}
      />
      {/* Mounted only while open: the icon sits on every card in read mode,
        * and the list's hooks (roster, settings, history) must not fire a
        * request per card just because the card is on screen. */}
      {open && <DocumentHistoryWindows {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function DocumentHistoryWindows({
  kind,
  docKey,
  title,
  note,
  currentContent,
  docDeletable,
  onRestored,
  onReset,
  seedConfirm,
  onClose,
}: DocumentHistoryEntryProps & { onClose: () => void }) {
  const { t, msg } = useI18n();
  // What the reader is showing: one retained revision, or the shipped default.
  // A discriminated union rather than two booleans — "both at once" is not a
  // state this surface can be in, so it must not be representable.
  const [reading, setReading] = useState<
    | { kind: "version"; version: DocumentHistoryEntryView }
    | { kind: "seed" }
    | null
  >(null);

  // 點了才載入 — 這是 owner 裁定的字面意思，不是效能微調。
  const { versions, loading, error, restore } = useDocumentHistory(
    kind,
    docKey,
    { enabled: true }
  );
  // Identity only — this list never shows presence or unread counts, so the
  // light roster is the right pull (no refetch when anyone speaks in chat).
  const { members } = useMembers({ light: true });
  // The cap is a SETTING (T-3aeb), so the un-restorable marking has to follow
  // the LIVE value: judging by the shipped default would grey out revisions the
  // server accepts the moment the owner raises it. `undefined` until it loads,
  // which makes the marking abstain (api/docCap.ts).
  //
  // T-ae38: one value PER SEGMENT, and which one judges this list is a property
  // of `kind`. Handing one number down would have judged a Duty revision by the
  // Insight cap — a 4,000-char role definition would read as restorable while
  // the server refuses it at 1,000.
  const settings = useServerSettings().settings;
  const docCaps: DocCaps | undefined = settings ? {
    duty: settings.docCapCharsDuty,
    insight: settings.docCapCharsInsight,
    manualSop: settings.docCapCharsManualSop,
    systemInteraction: settings.docCapCharsSystemInteraction,
    bootSequence: settings.docCapCharsBootSequence,
    offboard: settings.docCapCharsOffboard,
    // T-3201: not a setting on either side — the server reads
    // `taskEventCapCharsDefault` straight off a constant, so the constant IS
    // the live value and there is no knob for this one to lag behind.
    taskEvent: TASK_EVENT_CAP_CHARS_DEFAULT,
  } : undefined;
  // The shipped default, so the 預設內容 row can be READ and COMPARED like every
  // other row (T-40f0). Fetched only where that row exists (`onReset`); this
  // component is mounted only while the list is open (「點了才打 API」).
  const seedDoc = useDocumentSeed(kind, docKey, {
    enabled: onReset !== undefined,
  });
  // T-1170 「要看內文時真的去取內文」: the list carries no text, so the reader's
  // document is fetched for the revision that was actually picked — and only
  // then. `null` while the list is up or the 預設內容 row is being read (that
  // row's content is the seed, which has its own read above).
  const revision = useDocumentRevision(
    kind,
    docKey,
    reading?.kind === "version" ? reading.version.id : null
  );


  // 🔴 owner 設過的暱稱，不是主題的預設稱謂。`t.user` 是主題給「人類」的預設
  // 字（預設「CEO（你）」、仙俠主題「市長（你）」），而他真正設的名字在
  // /api/settings（hooks/useOwnerName）。兩處各印一套，同一個人在同一個畫面上
  // 就有兩個名字 —— 聊天區那一格是同一個毛病，一起修。
  // 載入失敗與「沒設過」一樣落回 t.user，絕不編造名字（useOwnerName 的規則）。
  const ownerDisplayName = useOwnerDisplayName(t.user);
  const actorLine = (actorId: string) =>
    // 座艙自己寫的版本掛的是 owner token 的 sub，名冊裡永遠查不到 —— 沒有這一支
    // 分岔，owner 在自己的修改上看到的只有 "owner" 四個字母 (裁定 2026-07-31)。
    actorId === OWNER_ACTOR_ID
      ? ownerDisplayName
      : msg.docHistoryActor(actorDisplayName(actorId, members), actorId);

  const nowSecs = Date.now() / 1000;
  const fieldLabel = (name: string) =>
    (t.settings.historyField as Record<string, string>)[name] ?? name;

  const closeAll = onClose;

  return (
    <>
      {reading === null && (
        <HistoryListWindow
          title={title}
          note={note ?? t.settings.historySub}
          onClose={onClose}
        >
          {loading && (
            <div className="doc-hist__empty">
              {t.settings.historyLoading}
            </div>
          )}
          {/* A failed load is reported, but it does NOT take 預設內容 with
            * it. That row is the only reset affordance left in the cockpit
            * and it needs no server data at all — gating it on this GET
            * made 重置 the hostage of an unrelated request. */}
          {!loading && error && (
            <div className="set-error">{t.settings.historyError}</div>
          )}
          {!loading && !error && versions.length === 0 && !onReset && (
            <div className="doc-hist__empty">{t.settings.historyEmpty}</div>
          )}
          {!loading && (versions.length > 0 || onReset) && (
            <ul className="doc-hist__list">
              {versions.map((v) => {
                const when = formatAbsolute(v.createdTs, nowSecs);
                const hasContent = documentHasContent(kind, v.sizes);
                // A revision the server WOULD refuse is still listed —
                // hiding it would deny the owner the one place that content
                // still exists. It is marked and told why HERE, and the
                // modal it opens repeats the verdict with a dead control.
                const blockedFields = docCapBlockedFields(
                  kind,
                  v.sizes,
                  currentContent,
                  docCaps
                );
                const blocked = blockedFields.length > 0;
                return (
                  <li
                    className={`doc-hist__item${blocked ? " doc-hist__item--blocked" : ""}`}
                    key={v.id}
                    data-testid={`doc-history-item-${v.id}`}
                    data-blocked={blocked ? "true" : undefined}
                  >
                    {/* The WHOLE row is the control — a blocked revision
                      * opens too, because reading it is precisely what is
                      * still possible when restoring it is not. */}
                    {/* role="button" rather than a real <button>: the row's
                      * body is a <dl> of previews, which a button may not
                      * contain (phrasing content only). */}
                    <div
                      className="doc-hist__row"
                      data-testid={`doc-history-open-${v.id}`}
                      role="button"
                      tabIndex={0}
                      title={t.settings.historyOpen}
                      onClick={() => setReading({ kind: "version", version: v })}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setReading({ kind: "version", version: v });
                        }
                      }}
                    >
                      <div className="doc-hist__meta">
                        <span className="doc-hist__when">{when}</span>
                        <span className="doc-hist__actor">
                          {t.settings.historyByLabel}{" "}
                          {actorLine(v.actorId)}
                        </span>
                        {blocked && (
                          <span className="set-badge set-badge--blocked">
                            {t.settings.historyBlockedBadge}
                          </span>
                        )}
                        <span className="doc-hist__open">
                          {t.settings.historyOpen}
                        </span>
                      </div>
                      {blocked && (
                        <div
                          className="doc-hist__blocked"
                          data-testid={`doc-history-blocked-${v.id}`}
                        >
                          {msg.docHistoryBlockedReason(
                            blockedFields.map(fieldLabel),
                            (docCaps && capForKind(kind, docCaps)) ?? 0
                          )}
                        </div>
                      )}
                      {/* NO content preview here (owner 2026-07-31:
                        * 「點了應該先挑選要看哪個版本就好，不用一次顯示多個
                        * 版本出來」). This list is a PICKER: several long
                        * revisions previewed at once is the wall of text
                        * the reader has to scroll past to reach the one
                        * they came for. The content lives one click deeper,
                        * where it gets the whole panel. The only thing kept
                        * beside the identity line is a revision that CANNOT
                        * be restored, which has to say so before the click,
                        * not after. */}
                      {!hasContent && (
                        <div className="doc-hist__empty">
                          {t.settings.historyNoContent}
                        </div>
                      )}
                    </div>
                  </li>
                );
              })}

              {/* 預設內容 — the file seed, at the BOTTOM because it is the
                * oldest thing this document has ever been, and the list is
                * newest-first. Only where a seed exists. */}
              {onReset && (
                <li
                  className="doc-hist__item doc-hist__item--seed"
                  data-testid="doc-history-seed"
                >
                  <div
                    className="doc-hist__row"
                    data-testid="doc-history-seed-open"
                    role="button"
                    tabIndex={0}
                    title={t.settings.historyOpen}
                    onClick={() => setReading({ kind: "seed" })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setReading({ kind: "seed" });
                      }
                    }}
                  >
                    <div className="doc-hist__meta">
                      <span className="doc-hist__when">
                        {t.settings.historySeedTitle}
                      </span>
                      {/* 「檢視這個版本」, the same affordance every other row
                        * offers — the row no longer promises a restore it is
                        * not about to perform (T-40f0). */}
                      <span className="doc-hist__open">
                        {t.settings.historyOpen}
                      </span>
                    </div>
                    <div className="doc-hist__seed-note">
                      {t.settings.historySeedNote}
                    </div>
                  </div>
                </li>
              )}
            </ul>
          )}
          {docDeletable && (
            <p
              className="doc-hist__scope"
              data-testid="doc-history-scope-note"
            >
              {t.settings.historyDeleteNote}
            </p>
          )}
        </HistoryListWindow>
      )}

      {reading && (
        <DocumentHistoryModal
          kind={kind}
          // The seed still rides in as a PSEUDO-version so the reader, the diff
          // and the cap verdict stay one code path. Its timestamp is the honest
          // "never" (`seed` makes the modal name it 預設內容 instead of
          // rendering a fabricated 修改者 line), and its content is `undefined`
          // only while the seed GET is in flight or failed — which is the case
          // `seedUnavailable` exists to state out loud rather than let it read
          // as 「這個版本沒有內容」.
          createdTs={reading.kind === "version" ? reading.version.createdTs : 0}
          // Same split for the cap verdict's input: the list already measured
          // the retained revision, and the seed is measured from the document
          // in hand (it is not a list row, so nothing measured it upstream).
          sizes={
            reading.kind === "version"
              ? reading.version.sizes
              : contentSizes(seedDoc.content ?? {})
          }
          content={
            reading.kind === "version" ? revision.content : seedDoc.content
          }
          contentLoading={reading.kind === "version" && revision.loading}
          seed={reading.kind === "seed"}
          seedUnavailable={
            reading.kind === "seed" && seedDoc.content === undefined
          }
          seedConfirm={seedConfirm}
          actorLine={
            reading.kind === "version" ? actorLine(reading.version.actorId) : ""
          }
          currentContent={currentContent}
          docCaps={docCaps}
          // Reading one version is a step INTO the list, so there is a step
          // back out of it — closing is what leaves the history altogether.
          onBack={() => setReading(null)}
          onClose={closeAll}
          onRestore={async () => {
            if (reading.kind === "seed") {
              // The reset, unchanged in everything but where its confirmation
              // lives: same call, same destructiveness, and it deliberately does
              // NOT run `onRestored` — the reset's own caller already re-reads
              // the document and leaves edit mode (SettingsPage's doReset).
              await onReset?.();
              return;
            }
            await restore(reading.version.id);
            // The document is ALREADY overwritten by the line above (useDocumentHistory's
            // own restore says the same about its list read). The host's re-read is a
            // separate step, and DocumentHistoryModal maps a rejection to 還原失敗 — the
            // owner then restores a second time and burns another retained slot.
            try {
              await onRestored?.(revision.content);
            } catch (e) {
              console.warn(
                "DocumentHistoryEntry: re-read after restore failed (the restore landed)",
                e
              );
            }
          }}
        />
      )}
    </>
  );
}
