import { api } from "../api";
import type { ReplyCardExternalReceipt, ReplyCardExternalTexts } from "../api/adapter";
import { isHttpStatus } from "../api/errors";
import { externalBaseUrl } from "./externalCard";
import { reportExternalBaseUrl } from "./publicAddressReport";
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

/** Hand a waiting card to someone outside. A station that lost the address this
 * browser reported once gets it again. */
export async function turnReplyCardExternal(
  id: string,
  texts: ReplyCardExternalTexts,
): Promise<ReplyCardExternalReceipt> {
  try {
    return await api.makeReplyCardExternal(id, texts);
  } catch (e) {
    if (!isHttpStatus(e, 409) || !(await refusedForAddress(id).catch(() => false))) throw e;
    const baseUrl = externalBaseUrl(window.location);
    if (baseUrl === null) throw new NoPublicAddressError();
    await reportExternalBaseUrl(baseUrl);
    return api.makeReplyCardExternal(id, texts);
  }
}
