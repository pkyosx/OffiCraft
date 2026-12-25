// The external answer page's calls. Written by hand, not through the typed
// client: its auth middleware would put the sign-in this browser may hold on a
// request whose only credential is the link, and would hold the request while
// this page's credential route is "none".

import type { components } from "./generated/schema";
import type { ExternalCardAnswerInput, ExternalCardAnswerView, ExternalCardView } from "./adapter";
import type { WireExternalCard, WireExternalCardAnswerPost } from "./wire";
import { apiErrorFromResponse } from "./client";
import { toReplyCardOption } from "./mappers";

type WireAttachment = components["schemas"]["ExternalCardAttachmentDTO"];
type WireAnswer = components["schemas"]["ExternalCardAnswerDTO"];

const cardPath = (token: string) => `/api/external-cards/${encodeURIComponent(token)}`;

const toAnswer = (w: WireAnswer | null | undefined): ExternalCardAnswerView | null =>
  w
    ? {
        optionIdxs: w.option_idxs,
        text: w.text ?? "",
        attachmentNames: w.attachment_names ?? [],
        secretProvided: w.secret_provided ?? false,
      }
    : null;

export function toExternalCard(token: string, w: WireExternalCard): ExternalCardView {
  return {
    state: w.state,
    kind: w.kind,
    summary: w.summary ?? "",
    body: w.body ?? "",
    options: w.options.map(toReplyCardOption),
    selectMode: w.select_mode,
    attachments: w.attachments.map((a: WireAttachment) => ({
      id: a.id,
      filename: a.filename,
      mime: a.mime,
      isImage: a.is_image,
      url: `${cardPath(token)}/attachments/${encodeURIComponent(a.id)}`,
    })),
    textMaxChars: w.text_max_chars ?? 0,
    attachmentLimits: w.attachment_limits
      ? { maxCount: w.attachment_limits.max_count, maxBytes: w.attachment_limits.max_bytes }
      : null,
    externalAnswer: toAnswer(w.external_answer),
    look: w.look
      ? {
          theme: w.look.theme,
          schedule: w.look.schedule.map(({ start, theme }) => ({ start, theme })),
          seasonal: w.look.seasonal,
          customThemes: w.look.custom_themes.map((c) => ({
            colors: c.colors,
            hasBackground: c.has_background,
            backgroundMode: c.background_mode,
          })),
        }
      : null,
  };
}

/** `shownPath` goes into the error's message, and from there into the console:
 * it names the route, never the link's token. */
async function request(path: string, shownPath: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, { cache: "no-store", ...init });
  if (!res.ok) {
    const body: unknown = await res.json().catch(() => null);
    throw apiErrorFromResponse(res.status, init?.method ?? "GET", shownPath, body);
  }
  return res;
}

export async function fetchExternalCard(token: string): Promise<ExternalCardView> {
  const res = await request(cardPath(token), "/api/external-cards/{token}", {
    headers: { Accept: "application/json" },
  });
  return toExternalCard(token, (await res.json()) as WireExternalCard);
}

export async function fetchExternalCardBackground(token: string, index: number): Promise<Blob> {
  const res = await request(
    `${cardPath(token)}/backgrounds/${index}`,
    "/api/external-cards/{token}/backgrounds/{index}",
  );
  return res.blob();
}

async function post(token: string, leaf: "answer" | "secret", body: object | FormData): Promise<void> {
  const isForm = body instanceof FormData;
  await request(`${cardPath(token)}/${leaf}`, `/api/external-cards/{token}/${leaf}`, {
    method: "POST",
    // The browser names a form's type itself, with the boundary in it.
    headers: { ...(isForm ? {} : { "Content-Type": "application/json" }), Accept: "application/json" },
    body: isForm ? body : JSON.stringify(body),
  });
}

export async function postExternalCardAnswer(
  token: string,
  answer: ExternalCardAnswerInput,
): Promise<void> {
  const body: WireExternalCardAnswerPost = {
    option_idxs: answer.optionIdxs?.length ? answer.optionIdxs : null,
    text: answer.text ?? "",
  };
  if (!answer.files?.length) return post(token, "answer", body);
  const form = new FormData();
  // The server takes the answer first, then the files.
  form.append("answer", JSON.stringify(body));
  for (const { file, filename } of answer.files) form.append("files", file, filename);
  await post(token, "answer", form);
}

export async function postExternalCardSecret(token: string, value: string): Promise<void> {
  const body: components["schemas"]["ReplyCardSecretProvideDTO"] = { value };
  await post(token, "secret", body);
}
