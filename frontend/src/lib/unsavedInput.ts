import { hasAnyChatDraft } from "./chatDraftStore";

type TextField = HTMLInputElement | HTMLTextAreaElement | HTMLElement;

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export function asTextField(target: EventTarget | null): TextField | null {
  if (target instanceof HTMLTextAreaElement) return target;
  if (target instanceof HTMLInputElement) return NON_TEXT_INPUT_TYPES.has(target.type) ? null : target;
  if (target instanceof HTMLElement && target.isContentEditable) return target;
  return null;
}

function currentText(field: TextField): string {
  return field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
    ? field.value
    : field.textContent ?? "";
}

/** Remembers what each text field held when it was focused, so that a field
 * typed into and not yet put back reads as unsaved work. */
export function trackUnsavedTextFields(doc: Document): {
  hasEditedField: () => boolean;
  stop: () => void;
} {
  const textAtFocus = new Map<TextField, string>();
  const onFocusIn = (e: Event) => {
    const field = asTextField(e.target);
    if (field && !textAtFocus.has(field)) textAtFocus.set(field, currentText(field));
  };
  doc.addEventListener("focusin", onFocusIn, true);
  return {
    hasEditedField: () => {
      for (const [field, before] of textAtFocus) {
        if (!field.isConnected) textAtFocus.delete(field);
        else if (currentText(field) !== before) return true;
      }
      return false;
    },
    stop: () => doc.removeEventListener("focusin", onFocusIn, true),
  };
}

const unsavedWork = new Set<() => boolean>();

/** Work held outside text fields (e.g. 傳承 changes staged before 儲存變更). While a
 * registered check says true, neither a newer build nor another tab joining
 * the encrypted channel reloads the page on its own. Returns the release. */
export function registerUnsavedWork(check: () => boolean): () => void {
  unsavedWork.add(check);
  return () => {
    unsavedWork.delete(check);
  };
}

export function hasRegisteredUnsavedWork(): boolean {
  for (const check of unsavedWork) if (check()) return true;
  return false;
}

let pageTextFieldEdited: (() => boolean) | null = null;

/** Starts watching this page's text fields for hasUnsentInput. Returns the stop. */
export function trackPageTextFields(): () => void {
  const fields = trackUnsavedTextFields(document);
  pageTextFieldEdited = fields.hasEditedField;
  return () => {
    fields.stop();
    if (pageTextFieldEdited === fields.hasEditedField) pageTextFieldEdited = null;
  };
}

/** Something on this page a reload would lose: a chat draft, a text field
 * typed into (only while trackPageTextFields runs), or registered work. */
export function hasUnsentInput(): boolean {
  return hasAnyChatDraft() || (pageTextFieldEdited?.() ?? false) || hasRegisteredUnsavedWork();
}
