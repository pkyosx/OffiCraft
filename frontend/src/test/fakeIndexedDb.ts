// An in-memory IndexedDB with only what the channel code uses: one database,
// one object store, get/put/delete. Requests complete on a microtask, like the
// real one completes on a later task; a transaction completes after all of its
// requests.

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
  /** Which context wrote each key; the initial data was written by "page". */
  writers: Map<string, string>;
  /** As Safari in a tab: a value holding a CryptoKey reads as undefined, without
   * an error, in any context but the one that wrote it; and (see
   * test/channelWorker.ts) a message carrying a CryptoKey from a page to the
   * service worker is never delivered. */
  keysStayWithWriter: boolean;
  /** The names opened so far. All of them are the one database. */
  names: Set<string>;
  /** The page's view. */
  open: (name?: string) => FakeRequest;
  /** The same database as another context (the service worker) sees it. */
  asContext: (context: string) => { open: (name?: string) => FakeRequest };
}

/** Whether a value carries a CryptoKey anywhere inside it. */
export function holdsCryptoKey(v: unknown): boolean {
  if (v instanceof CryptoKey) return true;
  if (typeof v !== "object" || v === null || ArrayBuffer.isView(v)) return false;
  return Object.values(v).some(holdsCryptoKey);
}

export function fakeIndexedDb(initial: Record<string, unknown> = {}): FakeIndexedDb {
  let opens = 0;
  const openAs = (context: string) => (name?: string) => {
    if (name !== undefined) fake.names.add(name);
    const req: FakeRequest = {};
    const nth = ++opens;
    if (fake.hangOpen) return req;
    queueMicrotask(() => {
      if (fake.failOpen || fake.failNthOpen === nth) {
        req.error = new Error("storage unavailable");
        req.onerror?.();
        return;
      }
      req.result = dbAs(context);
      req.onsuccess?.();
    });
    return req;
  };
  const fake: FakeIndexedDb = {
    data: new Map(Object.entries(initial)),
    failOpen: false,
    failNthOpen: null,
    hangOpen: false,
    holdPut: null,
    failPut: null,
    refuseKeys: false,
    writers: new Map(Object.keys(initial).map((k) => [k, "page"])),
    keysStayWithWriter: false,
    names: new Set(),
    open: openAs("page"),
    asContext: (context) => ({ open: openAs(context) }),
  };
  const dbAs = (context: string) => ({
    close: () => undefined,
    createObjectStore: () => undefined,
    transaction: () => {
      const tx: { error?: unknown; oncomplete?: Handler; onerror?: Handler; onabort?: Handler; objectStore: () => unknown } = {
        objectStore: () => store,
      };
      let pending = 0;
      const finish = (req: FakeRequest, result: unknown, after: Promise<void> = Promise.resolve()) => {
        pending++;
        void after.then(() =>
          queueMicrotask(() => {
            req.result = result;
            req.onsuccess?.();
            // After the other requests queued with this one have answered.
            queueMicrotask(() => {
              if (--pending === 0) tx.oncomplete?.();
            });
          }),
        );
        return req;
      };
      const store = {
        get: (k: string) => {
          const v = fake.data.get(k);
          const unreadable = fake.keysStayWithWriter && fake.writers.get(k) !== context && holdsCryptoKey(v);
          return finish({}, unreadable ? undefined : v);
        },
        put: (v: unknown, k: string) => {
          if (fake.refuseKeys && holdsCryptoKey(v)) {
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
          fake.writers.set(k, context);
          return finish({}, k, fake.holdPut?.key === k ? fake.holdPut.until : undefined);
        },
        delete: (k: string) => {
          fake.data.delete(k);
          fake.writers.delete(k);
          return finish({}, undefined);
        },
      };
      return tx;
    },
  });
  return fake;
}
