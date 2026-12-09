// How often the server takes a scheduled database backup. The server decides
// what a PATCH may write (backup.go); these copies only let the settings field
// refuse an out-of-range value before saving.

export const BACKUP_INTERVAL_SECS_DEFAULT = 86400;
export const BACKUP_INTERVAL_SECS_MIN = 3600;
export const BACKUP_INTERVAL_SECS_MAX = 604800;
