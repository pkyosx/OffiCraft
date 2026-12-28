/** Opens a date or time input's own calendar or clock. showPicker() is missing
 * in older browsers and throws without a user activation; focusing the input
 * still lets a touch browser offer its own picker. */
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
