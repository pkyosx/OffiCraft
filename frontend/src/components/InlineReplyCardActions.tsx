// What an INLINE reply card (in chat, in a task's step) offers beyond answering:
// the head's buttons with a mouse, the same list in the long-press menu on a
// touch-only screen, and the questions both of them ask. The 請示 page draws many
// cards from one place and wires the same parts itself (RepliesPage).

import { useEffect, useState, type ReactNode } from "react";
import { useI18n } from "../i18n";
import { api } from "../api";
import type { ReplyCard, ReplyCardExternalTexts, ReplyCardRow } from "../api/adapter";
import { replyCardActionKeys, type ReplyCardActionKey } from "../lib/externalCard";
import {
  mergeReplyCardExternal,
  mergeReplyCardWrite,
  withoutExternalLink,
  withoutExternalSide,
} from "../lib/replyCardReceipt";
import { cardChangedMeanwhile, turnReplyCardBack, turnReplyCardExternal } from "../lib/turnReplyCardExternal";
import {
  ChatMessageCopyButton,
  ChatMessageCopyStatus,
  replyCardQuestionText,
  useMessageCopy,
} from "./ChatMessageCopyButton";
import type { PressMenuItem } from "./ChatMessagePressMenu";
import { ReplyCardConfirm, type ReplyCardConfirmKind } from "./ReplyCardConfirm";
import { MakeExternalMenu } from "./ReplyCardExternal";
import { CopyIcon } from "./icons";
import {
  CopyExternalLinkActionIcon,
  ExpireActionIcon,
  JumpToMessageIcon,
  MakeExternalActionIcon,
  TurnBackActionIcon,
} from "./replyCardActionIcons";
import "./card-head.css";
import "./replies.css";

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
  /** Bring the long-press menu back with what the card offers now. */
  openPressMenu: () => void;
}

export interface InlineReplyCardActions {
  /** The head's buttons, in the approved order. */
  buttons: ReactNode;
  /** The same list for the long-press menu. */
  pressItems: PressMenuItem[];
  /** Drawn wherever the card is; `folded`: the head and its buttons are not. */
  dialogs: (folded: boolean) => ReactNode;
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
  openPressMenu,
}: InlineReplyCardHost): InlineReplyCardActions {
  const { t } = useI18n();
  const linkCopy = useMessageCopy();
  const cardCopy = useMessageCopy();
  const [confirming, setConfirming] = useState<ReplyCardConfirmKind | null>(null);
  const [busy, setBusy] = useState(false);
  // A pulse, as ReplyCardActionPopover asks for.
  const [makeRequested, setMakeRequested] = useState(false);
  useEffect(() => {
    if (makeRequested) setMakeRequested(false);
  }, [makeRequested]);

  // Opened once the card offers its new actions, not when the write returns: a
  // menu drawn from the old ones would offer 分享 again.
  const [pressMenuDue, setPressMenuDue] = useState(false);
  const handedOut = Boolean(card?.external);
  useEffect(() => {
    if (!pressMenuDue || !handedOut) return;
    setPressMenuDue(false);
    openPressMenu();
  }, [pressMenuDue, handedOut, openPressMenu]);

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
        onError(failed);
      }
      throw e;
    }
  }

  const makeExternal = (texts: ReplyCardExternalTexts) =>
    write(async () => {
      const receipt = await turnReplyCardExternal(cardId, texts);
      onWrite((c) => mergeReplyCardExternal(c, receipt, texts));
      // A folded card may not have been read yet, so there was nothing to fold into.
      await reread();
    }, null);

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

  const confirmed: Record<ReplyCardConfirmKind, (shown: CardFacts) => Promise<void>> = {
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

  async function onConfirmed(kind: ReplyCardConfirmKind, shown: CardFacts) {
    setBusy(true);
    try {
      await confirmed[kind](shown);
    } catch {
      // `write` said what went wrong.
    } finally {
      setBusy(false);
      setConfirming(null);
    }
  }

  const link = card?.external?.link ?? "";
  const words: Partial<Record<ReplyCardActionKey, { label: string; Icon: typeof ExpireActionIcon; run: () => void }>> = {
    makeExternal: {
      label: t.replies.makeExternal,
      Icon: MakeExternalActionIcon,
      run: () => setMakeRequested(true),
    },
    copyLink: {
      label: t.replies.copyExternalLink,
      Icon: CopyExternalLinkActionIcon,
      run: () => void linkCopy.copy(cardId, link),
    },
    turnBack: {
      label: t.replies.turnBack,
      Icon: TurnBackActionIcon,
      run: () => setConfirming("turnBack"),
    },
    ...(onJump ? { jump: { label: t.replies.jumpToChat, Icon: JumpToMessageIcon, run: onJump } } : {}),
    expire: { label: t.replies.expire, Icon: ExpireActionIcon, run: () => setConfirming("expire") },
    revokeLink: {
      label: t.replies.expire,
      Icon: ExpireActionIcon,
      run: () => setConfirming("revokeLink"),
    },
  };
  const offered = (card ? replyCardActionKeys(card) : []).flatMap((key) => {
    const action = words[key];
    return action ? [{ key, ...action }] : [];
  });

  const makeMenu = (withoutTrigger: boolean) => (
    <MakeExternalMenu
      key="makeExternal"
      cardId={cardId}
      onSubmit={makeExternal}
      onHandedOutFromPressMenu={() => setPressMenuDue(true)}
      withoutTrigger={withoutTrigger}
      openRequested={makeRequested}
    />
  );
  const copyButton = (copy: typeof linkCopy, label: string, onCopy: () => void, icon?: ReactNode) => (
    <span className="reply-card__copy" key={label}>
      <ChatMessageCopyButton
        onCard
        state={copy.stateOf(cardId)}
        onCopy={onCopy}
        idleLabel={label}
        idleIcon={icon}
      />
      <ChatMessageCopyStatus state={copy.stateOf(cardId)} />
    </span>
  );
  const copyCard = () =>
    void cardCopy.copy(cardId, () => replyCardQuestionText(cardId, card?.summary ?? ""));
  const copyOffered = withCopy && card !== undefined;

  return {
    buttons: [
      ...offered.map(({ key, label, Icon, run }) =>
        key === "makeExternal" ? (
          makeMenu(false)
        ) : key === "copyLink" ? (
          copyButton(linkCopy, label, run, <Icon size={14} />)
        ) : (
          <button
            key={key}
            type="button"
            className="card-head__icon-btn"
            data-testid={key === "expire" ? expireTestId : `${key}-card`}
            aria-label={label}
            title={label}
            onClick={run}
          >
            <Icon size={14} />
          </button>
        ),
      ),
      copyOffered && copyButton(cardCopy, t.replies.copyWholeCard, copyCard),
    ],
    pressItems: [
      ...offered.map(({ key, label, Icon, run }) => ({
        key,
        label,
        icon: <Icon size={13} />,
        onSelect: run,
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
    dialogs: (folded) => (
      <>
        {folded && offered.some(({ key }) => key === "makeExternal") && makeMenu(true)}
        {confirming && card && (
          <ReplyCardConfirm
            kind={confirming}
            card={card}
            busy={busy}
            onCancel={() => setConfirming(null)}
            onConfirm={() => void onConfirmed(confirming, card)}
          />
        )}
      </>
    ),
    updateTexts,
    confirmExternal,
  };
}
