// What an INLINE reply card (in chat, in a task's step) offers beyond answering:
// the head's buttons with a mouse, the same list in the long-press menu on a
// touch-only screen, and the questions both of them ask. The 請示 page draws many
// cards from one place and wires the same parts itself (RepliesPage).

import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type { ReplyCard, ReplyCardAdditionInput, ReplyCardExternalPatch, ReplyCardExternalWrite, ReplyCardRow } from "../api/adapter";
import { replyCardActionKeys, type ReplyCardActionKey } from "../lib/externalCard";
import {
  mergeReplyCardExternal,
  mergeReplyCardWrite,
  withoutExternalLink,
  withoutExternalSide,
} from "../lib/replyCardReceipt";
import { cardChangedMeanwhile, cardWithChangedAnswer, turnReplyCardExternal } from "../lib/turnReplyCardExternal";
import {
  ChatMessageCopyButton,
  ChatMessageCopyStatus,
  replyCardQuestionText,
  useMessageCopy,
} from "./ChatMessageCopyButton";
import type { PressMenuItem } from "./ChatMessagePressMenu";
import { ReplyCardConfirm, type ReplyCardConfirmKind } from "./ReplyCardConfirm";
import {
  ReplyCardExternalLinkWindow,
  ReplyCardMakeExternalWindow,
  type ExternalLinkWindow,
  type MakeExternalWindow,
} from "./ReplyCardExternal";
import { CopyIcon } from "./icons";
import {
  ExpireActionIcon,
  JumpToMessageIcon,
  MakeExternalActionIcon,
  RevokeLinkActionIcon,
  ShowExternalLinkActionIcon,
  TurnBackActionIcon,
} from "./replyCardActionIcons";
import "./card-head.css";
import "./replies.css";

const ACTION_TEST_IDS: Partial<Record<ReplyCardActionKey, string>> = {
  makeExternal: "make-external-card",
  showLink: "external-link-card",
  turnBack: "turnBack-card",
  revokeLink: "revokeLink-card",
  jump: "jump-card",
};

type CardFacts = Pick<ReplyCardRow, "id" | "status" | "summary" | "external">;

export interface InlineReplyCardHost {
  cardId: string;
  /** What is known of the card; nothing is offered before that. */
  card: CardFacts | undefined;
  /** Absent where the card already sits in its chat. */
  onJump?: () => void;
  expireTestId: string;
  /** Offer 複製整張卡片內容 too, where no menu around the card already does. */
  withCopy?: boolean;
  /** Fold a write of ours into the card on screen, dropping any read in flight. */
  onWrite: (fold: (card: ReplyCard) => ReplyCard) => void;
  /** Read the card again; it reports its own failure. */
  reread: () => Promise<void>;
  onError: (message: string | null) => void;
}

export interface InlineReplyCardActions {
  /** The head's buttons, in the approved order. */
  buttons: ReactNode;
  /** The same list for the long-press menu. */
  pressItems: PressMenuItem[];
  /** Drawn wherever the card is, outside it. */
  dialogs: ReactNode;
  updateExternal: (change: ReplyCardExternalPatch) => Promise<void>;
  /** False: nothing was confirmed, because the answer had changed; the card shows
   * the new one. */
  confirmExternal: (answeredTs: number, addition?: ReplyCardAdditionInput) => Promise<boolean>;
}

export function useInlineReplyCardActions({
  cardId,
  card,
  onJump,
  expireTestId,
  withCopy = false,
  onWrite,
  reread,
  onError,
}: InlineReplyCardHost): InlineReplyCardActions {
  const { t } = useI18n();
  const cardCopy = useMessageCopy();
  const [confirming, setConfirming] = useState<ReplyCardConfirmKind | null>(null);
  const [busy, setBusy] = useState(false);
  const [makeWindow, setMakeWindow] = useState<MakeExternalWindow | null>(null);
  const [linkWindow, setLinkWindow] = useState<ExternalLinkWindow | null>(null);

  /** Run a write; it may find that the card has changed since it was read. `failed` is
   * null for a write whose own control says that it failed. */
  async function write(run: () => Promise<void>, failed: string | null) {
    try {
      await run();
      onError(null);
    } catch (e) {
      console.warn("InlineReplyCardActions: write failed", e);
      if (cardChangedMeanwhile(e)) {
        onError(t.replies.externalStale);
        await reread();
      } else if (failed !== null) {
        onError(failed);
      }
      throw e;
    }
  }

  const updateExternal = (change: ReplyCardExternalPatch) =>
    write(async () => {
      const receipt = await api.updateReplyCardExternal(cardId, change);
      onWrite((c) => mergeReplyCardExternal(c, receipt, change));
    }, null);

  const makeExternal = (change: ReplyCardExternalWrite, fromMenu: boolean) =>
    write(async () => {
      const receipt = await turnReplyCardExternal(cardId, change);
      onWrite((c) => mergeReplyCardExternal(c, receipt, change));
      // A folded card may not have been read yet, so there was nothing to fold into.
      await reread();
      if (receipt.link) setLinkWindow({ cardId, link: receipt.link, answerable: true, fromMenu });
    }, null);

  const confirmExternal = async (answeredTs: number, addition?: ReplyCardAdditionInput) => {
    let confirmed = true;
    await write(async () => {
      try {
        const receipt = await api.confirmExternalAnswer(cardId, answeredTs, addition);
        onWrite((c) => mergeReplyCardWrite(c, receipt));
      } catch (e) {
        const changed = await cardWithChangedAnswer(e, cardId, answeredTs);
        if (!changed) throw e;
        // The answer's own place says that it has changed.
        onWrite(() => changed);
        confirmed = false;
      }
    }, t.replies.confirmExternalError);
    // A secret's deadline is not on the receipt.
    await reread();
    return confirmed;
  };

  const confirmed: Record<ReplyCardConfirmKind, () => Promise<void>> = {
    expire: () =>
      write(async () => {
        const receipt = await api.expireReplyCard(cardId);
        onWrite((c) => mergeReplyCardWrite(c, receipt));
      }, t.replies.expireError),
    turnBack: () =>
      write(async () => {
        await api.turnBackExternalReplyCard(cardId);
        onWrite(withoutExternalSide);
      }, t.replies.turnBackError),
    revokeLink: () =>
      write(async () => {
        await api.revokeExternalLink(cardId);
        onWrite(withoutExternalLink);
      }, t.replies.revokeLinkError),
  };

  async function onConfirmed(kind: ReplyCardConfirmKind) {
    setBusy(true);
    try {
      await confirmed[kind]();
    } catch {
      // `write` said what went wrong.
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  const link = card?.external?.link ?? "";
  const words: Partial<Record<ReplyCardActionKey, { label: string; Icon: typeof ExpireActionIcon; run: (fromMenu: boolean) => void }>> = {
    makeExternal: {
      label: t.replies.makeExternal,
      Icon: MakeExternalActionIcon,
      run: (fromMenu) => setMakeWindow({ cardId, fromMenu }),
    },
    showLink: {
      label: t.replies.externalLink,
      Icon: ShowExternalLinkActionIcon,
      run: (fromMenu) =>
        setLinkWindow({ cardId, link, answerable: card?.status === "waiting", fromMenu }),
    },
    turnBack: {
      label: t.replies.turnBack,
      Icon: TurnBackActionIcon,
      run: () => setConfirming("turnBack"),
    },
    revokeLink: {
      label: t.replies.revokeLink,
      Icon: RevokeLinkActionIcon,
      run: () => setConfirming("revokeLink"),
    },
    ...(onJump ? { jump: { label: t.replies.jumpToChat, Icon: JumpToMessageIcon, run: onJump } } : {}),
    expire: { label: t.replies.expire, Icon: ExpireActionIcon, run: () => setConfirming("expire") },
  };
  const offered = (card ? replyCardActionKeys(card) : []).flatMap((key) => {
    const action = words[key];
    return action ? [{ key, ...action }] : [];
  });

  const copyCard = () =>
    void cardCopy.copy(cardId, () => replyCardQuestionText(cardId, card?.summary ?? ""));
  const copyOffered = withCopy && card !== undefined;

  return {
    buttons: [
      ...offered.map(({ key, label, Icon, run }) => (
        <button
          key={key}
          type="button"
          className="card-head__icon-btn"
          data-testid={key === "expire" ? expireTestId : ACTION_TEST_IDS[key]}
          aria-label={label}
          data-hint={label}
          onClick={() => run(false)}
        >
          <Icon size={14} />
        </button>
      )),
      copyOffered && (
        <span className="reply-card__copy" key="copy">
          <ChatMessageCopyButton
            onCard
            state={cardCopy.stateOf(cardId)}
            onCopy={copyCard}
            idleLabel={t.replies.copyWholeCard}
          />
          <ChatMessageCopyStatus state={cardCopy.stateOf(cardId)} />
        </span>
      ),
    ],
    pressItems: [
      ...offered.map(({ key, label, Icon, run }) => ({
        key,
        label,
        icon: <Icon size={13} />,
        onSelect: () => run(true),
      })),
      ...(copyOffered
        ? [
            {
              key: "copy",
              label: t.replies.copyWholeCard,
              icon: <CopyIcon size={13} />,
              onSelect: copyCard,
            },
          ]
        : []),
    ],
    dialogs: (
      <>
        {confirming && card && (
          <ReplyCardConfirm
            kind={confirming}
            card={card}
            busy={busy}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void onConfirmed(confirming)}
          />
        )}
        {makeWindow && (
          <ReplyCardMakeExternalWindow
            shown={makeWindow}
            onSubmit={(change) => makeExternal(change, makeWindow.fromMenu)}
            onClose={() => setMakeWindow(null)}
          />
        )}
        {linkWindow && <ReplyCardExternalLinkWindow shown={linkWindow} onClose={() => setLinkWindow(null)} />}
      </>
    ),
    updateExternal,
    confirmExternal,
  };
}
