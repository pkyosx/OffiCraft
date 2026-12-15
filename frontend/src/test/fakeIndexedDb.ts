// An in-memory IndexedDB with only what the channel code uses: one database,
// one object store, get/put/delete. Requests complete on a microtask, like the
// real one completes on a later task.

type Handler = (() => void) | null | undefined;

interface FakeRequest {
  result?: unknown;
  error?: unknown;
  onsuccess?: Handler;
  onerror?: Handler;
  onupgradeneeded?: Handler;
}

export interface FakeIndexedDb {
  data: Map<string, unknown>;
  /** Every open() fails from now on, as a profile whose storage is broken. */
  failOpen: boolean;
  /** Only the open() with this number (the first is 1) fails, as a passing hiccup. */
  failNthOpen: number | null;
  /** Every open() from now on never answers, as WebKit has on a first load. */
  hangOpen: boolean;
  /** A put of this key does not commit until `until` resolves, as a slow disk. */
  holdPut: { key: string; until: Promise<void> } | null;
  /** A put of this key fails, as a full disk. */
  failPut: string | null;
  /** A put of a CryptoKey throws DataCloneError, as some private windows. */
  refuseKeys: boolean;
  open: () => FakeRequest;
}

export function fakeIndexedDb(initial: Record<string, unknown> = {}): FakeIndexedDb {
  let opens = 0;
  const fake: FakeIndexedDb = {
    data: new Map(Object.entries(initial)),
    failOpen: false,
    failNthOpen: null,
    hangOpen: false,
    holdPut: null,
    failPut: null,
    refuseKeys: false,
    open: () => {
      const req: FakeRequest = {};
      const nth = ++opens;
      if (fake.hangOpen) return req;
      queueMicrotask(() => {
        if (fake.failOpen || fake.failNthOpen === nth) {
          req.error = new Error("storage unavailable");
          req.onerror?.();
          return;
        }
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  };
  const db = {
    close: () => undefined,
    createObjectStore: () => undefined,
    transaction: () => {
      const tx: { error?: unknown; oncomplete?: Handler; onerror?: Handler; onabort?: Handler; objectStore: () => unknown } = {
        objectStore: () => store,
      };
      const finish = (req: FakeRequest, result: unknown, after: Promise<void> = Promise.resolve()) => {
        void after.then(() =>
          queueMicrotask(() => {
            req.result = result;
            req.onsuccess?.();
            tx.oncomplete?.();
          }),
        );
        return req;
      };
      const store = {
        get: (k: string) => finish({}, fake.data.get(k)),
        put: (v: unknown, k: string) => {
          if (fake.refuseKeys && (v as { privateKey?: unknown } | null)?.privateKey instanceof CryptoKey) {
            throw new DOMException("The object can not be cloned.", "DataCloneError");
          }
          if (fake.failPut === k) {
            queueMicrotask(() => {
              tx.error = new Error("QuotaExceededError");
              tx.onerror?.();
            });
            return {};
          }
          fake.data.set(k, v);
          return finish({}, k, fake.holdPut?.key === k ? fake.holdPut.until : undefined);
        },
        delete: (k: string) => {
          fake.data.delete(k);
          return finish({}, undefined);
        },
      };
      return tx;
    },
  };
  return fake;
}
