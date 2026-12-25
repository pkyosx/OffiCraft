import type { ReplyCard, ReplyCardExternalAnswerView, ReplyCardRow } from "../api/adapter";
import { stationPublicOrigin } from "../consoleShell/station";
import { isLoopbackHost } from "./httpsRedirect";

/** Waiting for someone outside OffiCraft instead of the owner. */
export function awaitsExternal(card: Pick<ReplyCardRow, "status" | "external">): boolean {
  return card.status === "waiting" && card.external != null && card.external.answeredTs === null;
}

/** An external answer the owner has yet to confirm or replace. */
export function awaitsConfirmation(card: Pick<ReplyCardRow, "status" | "external">): boolean {
  return card.status === "waiting" && card.external?.answeredTs != null;
}

/** The external person's answer when it is the card's answer: still to be
 * confirmed, or confirmed. Null once the owner answered instead. */
export function standingExternalAnswer(
  card: Pick<ReplyCard, "answer" | "externalAnswer">,
): ReplyCardExternalAnswerView | null {
  return card.answer === null ? (card.externalAnswer ?? null) : null;
}

/** What a full card says that the light row carries too. */
export function rowFactsOf(
  card: ReplyCard,
): Pick<ReplyCardRow, "status" | "external" | "ownerAnswered"> {
  return { status: card.status, external: card.external, ownerAnswered: card.answer !== null };
}

export type Answerer = "me" | "external";
export const ANSWERERS: readonly Answerer[] = ["me", "external"];

export type ReplyCardActionKey =
  | "makeExternal"
  | "showLink"
  | "turnBack"
  | "revokeLink"
  | "jump"
  | "snooze"
  | "expire";

/** What a card offers, in the order the owner approved for the head's buttons
 * and the long-press menu alike. Each surface draws the ones it has. */
export function replyCardActionKeys(
  card: Pick<ReplyCardRow, "status" | "external">,
): ReplyCardActionKey[] {
  const link: ReplyCardActionKey[] = card.external?.link ? ["showLink"] : [];
  if (awaitsExternal(card)) link.push("turnBack");
  else if (link.length > 0) link.push("revokeLink");
  if (card.status !== "waiting") return [...link, "jump"];
  return [...(card.external ? link : (["makeExternal"] as const)), "jump", "snooze", "expire"];
}

/** Whose answer a card is about: an external card stays the external person's
 * until the owner answers it himself. */
export function answererOf(
  card: Pick<ReplyCardRow, "status" | "external" | "ownerAnswered">,
): Answerer {
  if (!card.external) return "me";
  return card.status === "answered" && card.ownerAnswered ? "me" : "external";
}

/** The origin other people can open this station on, taken from the console the
 * owner has open; null when nobody else could open it. */
export function externalBaseUrl(
  station: Pick<URL, "protocol" | "host" | "origin"> = new URL(stationPublicOrigin()),
): string | null {
  return station.protocol === "https:" && !isLoopbackHost(station.host) ? station.origin : null;
}

/** The external answer page's address: a real path, because the browser that
 * opens it has no session, with the link's token in the hash, so opening or
 * previewing the address tells no server the token. The page's own reads and
 * its answer do send it, in the request's path. */
export const EXTERNAL_ASK_PATH = "/ask";

/** The token when `loc` is that page ("" when the address lost it), else null. */
export function externalAskToken(loc: Pick<Location, "pathname" | "hash">): string | null {
  if (loc.pathname !== EXTERNAL_ASK_PATH && loc.pathname !== `${EXTERNAL_ASK_PATH}/`) return null;
  return loc.hash.replace(/^#/, "");
}
