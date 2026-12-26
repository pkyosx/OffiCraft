import { api } from "../api";
import type { ReplyCard, ReplyCardExternalReceipt, ReplyCardExternalWrite } from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { awaitsConfirmation, externalBaseUrl } from "./externalCard";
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

/** Whether a write failed because the card is no longer as it was read. */
export function cardChangedMeanwhile(e: unknown): boolean {
  return isHttpStatus(e, 409);
}

/** The card as it is now, when an approval was refused because the external
 * person had changed the answer the owner had read (`answeredTs`); null when it
 * failed for another reason. */
export async function cardWithChangedAnswer(
  e: unknown,
  id: string,
  answeredTs: number,
): Promise<ReplyCard | null> {
  if (!cardChangedMeanwhile(e)) return null;
  const card = await api.getReplyCard(id).catch(() => null);
  return card && awaitsConfirmation(card) && card.external?.answeredTs !== answeredTs ? card : null;
}
