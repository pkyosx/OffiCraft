// Which peer the office was last left on. Browser-local by nature (it is this
// browser's last position, not studio state), so it stays out of the server and
// out of the hash. Every access is guarded: Safari's private mode and 3rd-party
// storage blocking make localStorage throw, and losing the memory must degrade
// to "open the roster", never to a blank console.
export const LAST_OFFICE_CHAT_KEY = "oc_last_office_chat";

export function readLastOfficeChat(): string | undefined {
  try {
    return window.localStorage.getItem(LAST_OFFICE_CHAT_KEY) || undefined;
  } catch {
    return undefined;
  }
}

export function writeLastOfficeChat(id: string | undefined): void {
  try {
    if (id) window.localStorage.setItem(LAST_OFFICE_CHAT_KEY, id);
    else window.localStorage.removeItem(LAST_OFFICE_CHAT_KEY);
  } catch {
    /* storage unavailable — the in-memory ref still covers this session */
  }
}
