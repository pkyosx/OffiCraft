import { CONSOLE_SHELL } from "../consoleShell/mode";

// Shared with public/sw.js; change both together. The shell's origin can hold
// other sites, so its store does not use a station console's name.
const DB_NAME = CONSOLE_SHELL ? "officraft-console-shell" : "officraft-channel";
const DB_STORE = "kv";
export const RECORD_KEY = "browser";
export const WORKER_KEY = "browser-key";
export const WORKER_PENDING_KEYS = "browser-keys-pending";
/** Shell only: the origin of the station this browser uses. */
export const STATION_KEY = "station";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function idb<T>(mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(DB_STORE, mode);
      const req = run(tx.objectStore(DB_STORE));
      tx.oncomplete = () => resolve(req.result as T);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
