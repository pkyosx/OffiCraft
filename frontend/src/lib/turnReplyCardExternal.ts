import { api } from "../api";
import type { ReplyCardExternalReceipt, ReplyCardExternalWrite, ReplyCardRow } from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { awaitsConfirmation, awaitsExternal, externalBaseUrl } from "./externalCard";
import { TERMINAL_TASK_STATUSES } from "./taskStatus";

/** The station knows no address other people can open it on, and this page is
 * not on one either. */
export class NoPublicAddressError extends Error {}

/** A 409 is also how the station says that somebody else handled the card; the
 * card itself tells the two apart. */
async function refusedForAddress(id: string): Promise<boolean> {
  const card = await api.getReplyCard(id);
  return (
    card.status === "waiting" && !card.external && !TERMINAL_TASK_STATUSES.has(card.task?.status ?? "")
  );
}

/** Hand a waiting card to someone outside. A station that has lost its
 * address gets this page's again. */
export async function turnReplyCardExternal(
  id: string,
  write: ReplyCardExternalWrite,
): Promise<ReplyCardExternalReceipt> {
  try {
    return await api.makeReplyCardExternal(id, write);
  } catch (e) {
    if (!isHttpStatus(e, 409) || !(await refusedForAddress(id).catch(() => false))) throw e;
    const baseUrl = externalBaseUrl();
    if (baseUrl === null) throw new NoPublicAddressError();
    await api.putExternalBaseUrl(baseUrl);
    return api.makeReplyCardExternal(id, write);
  }
}

/** The person outside answered after the owner last read the card. */
class AnsweredMeanwhileError extends Error {}

/** Take a card back from someone outside. The server takes an answered card back
 * too and discards the answer, so one the owner has not seen is looked for first.
 * One that arrives after that look is still lost. */
export async function turnReplyCardBack(
  card: Pick<ReplyCardRow, "id" | "status" | "external">,
): Promise<void> {
  if (awaitsExternal(card) && awaitsConfirmation(await api.getReplyCard(card.id))) {
    throw new AnsweredMeanwhileError();
  }
  await api.turnBackExternalReplyCard(card.id);
}

/** Whether a write failed because the card is no longer as it was read. */
export function cardChangedMeanwhile(e: unknown): boolean {
  return isHttpStatus(e, 409) || e instanceof AnsweredMeanwhileError;
}
