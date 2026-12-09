// How many days of rotated OffiCraft logs are kept. The server decides what a
// PATCH may write (settings.go); these copies only let the settings field
// refuse an out-of-range value before saving.

export const LOG_KEEP_DAYS_DEFAULT = 30;
export const LOG_KEEP_DAYS_MIN = 1;
export const LOG_KEEP_DAYS_MAX = 365;
