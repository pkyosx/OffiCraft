// The question before a reply card's action that cannot be taken back.

import { useI18n } from "../i18n";
import type { ReplyCardRow } from "../api/adapter";
import { awaitsConfirmation } from "../lib/externalCard";
import { ConfirmModal } from "./ConfirmModal";

export type ReplyCardConfirmKind = "expire" | "turnBack" | "revokeLink";

export function ReplyCardConfirm({
  kind,
  card,
  busy,
  onCancel,
  onConfirm,
}: {
  kind: ReplyCardConfirmKind;
  card: Pick<ReplyCardRow, "summary" | "status" | "external">;
  busy: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t, msg } = useI18n();
  const words = {
    expire: {
      testId: "expire-confirm",
      title: msg.replyExpireConfirmTitle(card.summary),
      body: card.external ? t.replies.externalExpireConfirmBody : t.replies.expireConfirmBody,
      confirmLabel: t.replies.expire,
    },
    turnBack: {
      testId: "turn-back-confirm",
      title: msg.replyTurnBackTitle(card.summary),
      body: awaitsConfirmation(card) ? t.replies.turnBackAnsweredBody : t.replies.turnBackBody,
      confirmLabel: t.replies.turnBack,
      // 「取消」 beside 「取消分享」 would not say which of the two stops sharing.
      cancelLabel: t.replies.turnBackKeep,
    },
    revokeLink: {
      testId: "revoke-link-confirm",
      title: msg.replyRevokeLinkTitle(card.summary),
      body: t.replies.revokeLinkBody,
      confirmLabel: t.replies.expire,
    },
  }[kind];
  return (
    <ConfirmModal
      cancelLabel={t.common.cancel}
      {...words}
      confirmTestId={`${words.testId}-btn`}
      busy={busy}
      danger
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}
