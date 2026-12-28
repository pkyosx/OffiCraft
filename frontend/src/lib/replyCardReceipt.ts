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
  ReplyCardExternalAnswerView,
  ReplyCardExternalPatch,
  ReplyCardExternalReceipt,
  ReplyCardRow,
  ReplyCardSecretView,
  ReplyCardWriteReceipt,
} from "../api/adapter";

/** The receipt carries no `secret` block, so the transition is read off it here;
 * the surfaces re-read the card for the deadline it just fixed. An empty answer
 * only ever comes from a provide: the answer route refuses one. No answer at all,
 * or one that only adds, is the external person's, confirmed: `external` says what
 * that one was, when the caller knows. */
function secretAfterWrite(
  before: ReplyCardSecretView | null | undefined,
  receipt: ReplyCardWriteReceipt,
  external?: ReplyCardExternalAnswerView | null,
): ReplyCardSecretView | null | undefined {
  if (!before) return before;
  if (receipt.status === "expired") {
    return { ...before, state: "expired", expiresTs: null };
  }
  if (receipt.status !== "answered") return before;
  const answer = receipt.ownerAdded ? null : receipt.answer;
  if (!answer && !external) return before;
  const worded = answer
    ? !!answer.text || (answer.optionIdxs?.length ?? 0) > 0 || (answer.attachments?.length ?? 0) > 0
    : !external!.secretProvided;
  if (worded) return { ...before, state: "replied" };
  if (before.state === "waiting") {
    return { ...before, state: "provided", providedTs: receipt.answeredTs };
  }
  return { ...before, expiresTs: null };
}

/** Whether a settled card can still change on screen: a secret's retrieval and
 * destruction, the end of an external link and whom an external card waits for
 * move no status, so the status guards would miss them. */
export function settledCardMayStillChange(card: ReplyCard | null | undefined): boolean {
  if (card?.external) return true;
  const secret = card?.secret;
  if (!secret) return false;
  return secret.state === "provided" || (secret.state === "retrieved" && secret.expiresTs !== null);
}

/** A secret nobody retrieved in time, as opposed to a card somebody voided: only
 * the first was ever answered. */
export function secretLapsed(
  card: Pick<ReplyCardRow, "kind" | "status" | "answeredTs"> | null | undefined,
): boolean {
  return card?.kind === "secret" && card.status === "expired" && card.answeredTs !== null;
}

/** The answer is the owner's own, not an external one he confirmed. */
function ownerDecided(receipt: ReplyCardWriteReceipt): boolean {
  return receipt.answer !== null && !receipt.ownerAdded;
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
    ...externalAfterWrite(before, receipt),
    // The owner's own answer deletes the external one.
    ...(before.externalAnswer && ownerDecided(receipt) ? { externalAnswer: null } : {}),
    ...(before.secret ? { secret: secretAfterWrite(before.secret, receipt, before.externalAnswer) } : {}),
  };
}

/** Voiding ends the link with the card; an answered card's link goes on. Every
 * write replaces the whole answer, so an earlier addition goes with it. */
function externalAfterWrite(
  before: Pick<ReplyCardRow, "external">,
  receipt: ReplyCardWriteReceipt,
): Pick<ReplyCardRow, "external"> {
  if (!before.external) return { external: before.external };
  const { ownerAdded: _, ...settings } = before.external;
  const kept = { external: { ...settings, ...(receipt.ownerAdded ? { ownerAdded: receipt.ownerAdded } : {}) } };
  return receipt.status === "expired" ? withoutExternalLink(kept) : kept;
}

/** `before` once its link has stopped working. */
export function withoutExternalLink<T extends Pick<ReplyCardRow, "external">>(before: T): T {
  return before.external ? { ...before, external: { ...before.external, link: null } } : before;
}

/** `before` as an ordinary card again. */
export function withoutExternalSide<T extends Pick<ReplyCardRow, "external">>(before: T): T {
  return { ...before, external: null };
}

/** `before` as an external card with what was just written; the receipt does not
 * repeat it. */
export function mergeReplyCardExternal<T extends Pick<ReplyCard, "external">>(
  before: T,
  receipt: ReplyCardExternalReceipt,
  write: ReplyCardExternalPatch
): T {
  return {
    ...before,
    external: {
      ...before.external,
      waitingFor: write.waitingFor ?? before.external?.waitingFor ?? "",
      allowAttachments: write.allowAttachments ?? before.external?.allowAttachments ?? false,
      link: receipt.link,
      answeredTs: before.external?.answeredTs ?? null,
    },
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
    ownerAnswered: ownerDecided(receipt),
    ...externalAfterWrite(before, receipt),
    ...(before.secret ? { secret: secretAfterWrite(before.secret, receipt) } : {}),
  };
}
