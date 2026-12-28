// lib/replyCardReceipt.ts — fold a reply-card WRITE answer into the card that
// is already on screen (T-91).
//
// answer / re-answer / expire act on a card somebody ELSE opened. The question,
// its options, its attachments and its task reference are unchanged by the act,
// so the write no longer echoes them (spec ReplyCardWriteReceiptDTO:
// what the write decides is `status`, `answer`, `answered_ts` / `expired_ts`,
// plus the task/step it released). The cockpit used to REPLACE the rendered card
// with whatever the write returned — ReplyCardBody renders `card.task.title` off
// exactly that object — so once the echo shrank, the card would have blanked
// itself with no error to show for it.
//
// So the two adoption points MERGE instead of replacing: the transition comes
// from the write, everything the write does not decide stays as it was read.
// The server HAS since shrunk the response (T-91 landed), so `receipt` is now
// typed as the narrow `ReplyCardWriteReceipt` rather than a whole `ReplyCard`.
// That type is what keeps this file honest: a receipt can no longer be stored
// where a card is rendered, so the blanking described above cannot come back by
// somebody deleting the merge and passing the write's answer straight through.
import type {
  ReplyCard,
  ReplyCardRow,
  ReplyCardSecretView,
  ReplyCardWriteReceipt,
  SseDelta,
} from "../api/adapter";

/** The receipt carries no `secret` block, so the transition is read off it here;
 * the surfaces re-read the card for the deadline it just fixed. An empty answer
 * only ever comes from a provide: the answer route refuses one. */
function secretAfterWrite(
  before: ReplyCardSecretView | null | undefined,
  receipt: ReplyCardWriteReceipt,
): ReplyCardSecretView | null | undefined {
  if (!before) return before;
  if (receipt.status === "expired") {
    return { ...before, state: "expired", expiresTs: null };
  }
  if (receipt.status !== "answered") return before;
  if (before.state === "waiting" || before.state === "replied") {
    const answer = receipt.answer;
    const worded =
      !!answer?.text || (answer?.optionIdxs?.length ?? 0) > 0 || (answer?.attachments?.length ?? 0) > 0;
    return worded
      ? { ...before, state: "replied" }
      : { ...before, state: "provided", providedTs: receipt.answeredTs };
  }
  return { ...before, expiresTs: null };
}

/** Whether a settled secret card can still change on screen: its retrieval and
 * its destruction move no status, so the status guards would miss both. */
export function secretCardMayStillChange(card: ReplyCard | null | undefined): boolean {
  const secret = card?.secret;
  if (!secret) return false;
  return secret.state === "provided" || (secret.state === "retrieved" && secret.expiresTs !== null);
}

/** Whether a `reply_card` event may have changed the files of a card already
 * read: deleting or restoring one moves neither its status nor its stamps, so
 * the status guards would miss it. Only the card the event names, or every other
 * settled card on screen would be read again too. */
export function cardFilesMayHaveChanged(
  card: ReplyCard | null | undefined,
  delta: SseDelta | undefined
): boolean {
  if (!card || card.attachments.length + (card.answer?.attachments.length ?? 0) === 0) return false;
  return delta?.resync === true || delta?.names.id === card.id;
}

/** `before` (the card on screen, read from the server) with ONLY the transition
 * the write just performed folded in. */
export function mergeReplyCardWrite(
  before: ReplyCard,
  receipt: ReplyCardWriteReceipt
): ReplyCard {
  return {
    ...before,
    status: receipt.status,
    answer: receipt.answer,
    answeredTs: receipt.answeredTs,
    expiredTs: receipt.expiredTs,
    ...(before.secret ? { secret: secretAfterWrite(before.secret, receipt) } : {}),
  };
}

/** The same fold onto a LIGHT PANE ROW (`ReplyCardRow`). A row has no `answer`
 * to update — the digest is not mapped and the expanded card is a full read —
 * so only the transition and its stamps move. Kept separate from the card merge
 * rather than made generic: the two shapes carry different fields, and one
 * signature that accepted either would be the first step back to storing a
 * receipt where a card is rendered. */
export function mergeReplyCardRowWrite(
  before: ReplyCardRow,
  receipt: ReplyCardWriteReceipt
): ReplyCardRow {
  return {
    ...before,
    status: receipt.status,
    answeredTs: receipt.answeredTs,
    expiredTs: receipt.expiredTs,
    // Answering or expiring clears a snooze server-side.
    snoozedUntilTs: null,
    ...(before.secret ? { secret: secretAfterWrite(before.secret, receipt) } : {}),
  };
}
