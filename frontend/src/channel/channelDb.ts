import { SHELL_STATION } from "../consoleShell/mode";

// Shared with public/sw.js; change both together.
const DB_NAME = SHELL_STATION === null ? "officraft-channel" : `officraft-console ${SHELL_STATION}`;
const DB_STORE = "kv";
export const RECORD_KEY = "browser";
export const WORKER_KEY = "browser-key";
export const WORKER_PENDING_KEYS = "browser-keys-pending";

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
