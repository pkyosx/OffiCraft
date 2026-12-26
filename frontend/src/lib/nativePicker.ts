/** Opens a date or time input's own calendar or clock, or focuses the input
 * where the browser cannot open it from script. */
export function openNativePicker(input: HTMLInputElement | null): void {
  if (!input || input.disabled) return;
  if (typeof input.showPicker === "function") {
    try {
      input.showPicker();
      return;
    } catch {
      // fall through to focus
    }
  }
  input.focus();
}
