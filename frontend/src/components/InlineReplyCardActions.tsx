// What an INLINE reply card (in chat, in a task's step) offers beyond answering:
// the head's buttons with a mouse, the same list in the long-press menu on a
// touch-only screen, and the questions both of them ask. The 請示 page draws many
// cards from one place and wires the same parts itself (RepliesPage).

import { useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type { ReplyCard, ReplyCardExternalTexts, ReplyCardRow } from "../api/adapter";
import { awaitsExternal, replyCardActionKeys, type ReplyCardActionKey } from "../lib/externalCard";
import {
  mergeReplyCardExternal,
  mergeReplyCardWrite,
  withoutExternalLink,
  withoutExternalSide,
} from "../lib/replyCardReceipt";
import {
  cardChangedMeanwhile,
  NoPublicAddressError,
  turnReplyCardBack,
  turnReplyCardExternal,
} from "../lib/turnReplyCardExternal";
import {
  ChatMessageCopyButton,
  ChatMessageCopyStatus,
  replyCardQuestionText,
  useMessageCopy,
} from "./ChatMessageCopyButton";
import type { PressMenuItem } from "./ChatMessagePressMenu";
import { ReplyCardConfirm, type ReplyCardConfirmKind } from "./ReplyCardConfirm";
import { externalTextsKey, ReplyCardExternalLinkWindow, type ExternalLinkWindow } from "./ReplyCardExternal";
import { CopyIcon } from "./icons";
import {
  ExpireActionIcon,
  JumpToMessageIcon,
  MakeExternalActionIcon,
  ShowExternalLinkActionIcon,
  TurnBackActionIcon,
} from "./replyCardActionIcons";
import "./card-head.css";
import "./replies.css";

const ACTION_TEST_IDS: Partial<Record<ReplyCardActionKey, string>> = {
  makeExternal: "make-external-card",
  showLink: "external-link-card",
  turnBack: "turnBack-card",
  jump: "jump-card",
  revokeLink: "revokeLink-card",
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
  /** Changes when the texts' boxes in the card must pick up what was typed elsewhere. */
  textsKey: string;
  updateTexts: (texts: ReplyCardExternalTexts) => Promise<void>;
  confirmExternal: () => Promise<void>;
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
  const [confirming, setConfirming] = useState<{ kind: ReplyCardConfirmKind; fromMenu: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [linkWindow, setLinkWindow] = useState<ExternalLinkWindow | null>(null);

  /** Run a write; it may find that the card has changed since it was read. `failed` is
   * null for a write whose own box says that it failed. */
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
        onError(e instanceof NoPublicAddressError ? t.replies.makeExternalNeedsAddress : failed);
      }
      throw e;
    }
  }

  const updateTexts = (texts: ReplyCardExternalTexts) =>
    write(async () => {
      const receipt = await api.updateReplyCardExternal(cardId, texts);
      onWrite((c) => mergeReplyCardExternal(c, receipt, texts));
    }, null);

  const confirmExternal = async () => {
    await write(async () => {
      const receipt = await api.confirmExternalAnswer(cardId);
      onWrite((c) => mergeReplyCardWrite(c, receipt));
    }, t.replies.confirmExternalError);
    // A secret's deadline is not on the receipt.
    await reread();
  };

  const confirmed: Record<ReplyCardConfirmKind, (shown: CardFacts, fromMenu: boolean) => Promise<void>> = {
    makeExternal: (_, fromMenu) =>
      write(async () => {
        const receipt = await turnReplyCardExternal(cardId);
        onWrite((c) => mergeReplyCardExternal(c, receipt, {}));
        // A folded card may not have been read yet, so there was nothing to fold into.
        await reread();
        if (receipt.link)
          setLinkWindow({ cardId, link: receipt.link, answerable: true, fresh: true, fromMenu });
      }, t.replies.makeExternalError),
    expire: () =>
      write(async () => {
        const receipt = await api.expireReplyCard(cardId);
        onWrite((c) => mergeReplyCardWrite(c, receipt));
      }, t.replies.expireError),
    turnBack: (shown) =>
      write(async () => {
        await turnReplyCardBack(shown);
        onWrite(withoutExternalSide);
      }, t.replies.turnBackError),
    revokeLink: () =>
      write(async () => {
        await api.revokeExternalLink(cardId);
        onWrite(withoutExternalLink);
      }, t.replies.revokeLinkError),
  };

  async function onConfirmed(kind: ReplyCardConfirmKind, shown: CardFacts, fromMenu: boolean) {
    setBusy(true);
    try {
      await confirmed[kind](shown, fromMenu);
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
      run: (fromMenu) => setConfirming({ kind: "makeExternal", fromMenu }),
    },
    showLink: {
      label: t.replies.externalLink,
      Icon: ShowExternalLinkActionIcon,
      run: (fromMenu) =>
        setLinkWindow({ cardId, link, answerable: card !== undefined && awaitsExternal(card), fresh: false, fromMenu }),
    },
    turnBack: {
      label: t.replies.turnBack,
      Icon: TurnBackActionIcon,
      run: (fromMenu) => setConfirming({ kind: "turnBack", fromMenu }),
    },
    ...(onJump ? { jump: { label: t.replies.jumpToChat, Icon: JumpToMessageIcon, run: onJump } } : {}),
    expire: { label: t.replies.expire, Icon: ExpireActionIcon, run: (fromMenu) => setConfirming({ kind: "expire", fromMenu }) },
    revokeLink: {
      label: t.replies.expire,
      Icon: ExpireActionIcon,
      run: (fromMenu) => setConfirming({ kind: "revokeLink", fromMenu }),
    },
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
          title={label}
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
            kind={confirming.kind}
            card={card}
            busy={busy}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void onConfirmed(confirming.kind, card, confirming.fromMenu)}
          />
        )}
        {linkWindow && (
          <ReplyCardExternalLinkWindow
            shown={linkWindow}
            onSave={updateTexts}
            onClose={() => setLinkWindow(null)}
          />
        )}
      </>
    ),
    textsKey: externalTextsKey(linkWindow),
    updateTexts,
    confirmExternal,
  };
}
