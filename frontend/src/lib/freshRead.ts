// Decides when a shared answer has to be asked for again, from the order in
// which requests were sent and changes were heard of. An answer covers a change
// only if its request went out after the change was heard of.

import { watchFailedReads } from "./failedReads";

/** A request unanswered for this long no longer holds up the next one: it is
 * sent once more, and if that is not answered either the read has failed. An
 * answer to the first that comes after all is still used. */
const ANSWER_LIMIT_MS = 5_000;

export interface FreshRead<Aspect extends string> {
  /** Something this aspect of the answer depends on may have changed. A
   * `spaced` change is read at once too, unless another spaced change was read
   * less than `spacingMs` ago; then it waits for the rest of that time. */
  changed(aspect: Aspect, opts?: { spaced?: boolean }): void;
  /** Read if any of `needs` is not covered by an answer that landed or by the
   * request in flight. A change heard while a request is in flight is served by
   * ONE more request after it, and so is what an `ensure` held up by that
   * request asked for, even if `source.needs()` does not list it.
   * `interrupted`: the request in flight may have died with the connection, so
   * do not wait for it. `atOnce`: somebody is
   * waiting for the answer, so a spaced change does not wait. */
  ensure(needs: Iterable<Aspect>, opts?: { interrupted?: boolean; atOnce?: boolean }): void;
  /** Settles with the first request sent after this call. */
  refresh(aspect: Aspect): Promise<void>;
  isFresh(aspect: Aspect): boolean;
  inFlight(): boolean;
  hasLanded(): boolean;
  /** Forget everything, including requests in flight. */
  reset(): void;
}

export function createFreshRead<Aspect extends string, Answer>(source: {
  request: () => Promise<Answer>;
  /** The next request number; greater than every earlier one. */
  begin: () => number;
  /** Called only with an answer newer than every one already landed. */
  onAnswer: (answer: Answer, order: number) => void;
  /** Called only when no newer answer has landed. */
  onFailed: (error: unknown) => void;
  /** What still has to be covered once a request has settled. */
  needs: () => Iterable<Aspect>;
  /** Resolves when a request made now would leave the page. The answer limit
   * runs from then: waiting to be allowed to send is not waiting for an answer. */
  maySend: () => Promise<unknown>;
  spacingMs?: number;
}): FreshRead<Aspect> {
  let lastIssued = 0;
  let landed = 0;
  let pending: number | null = null;
  let epoch = 0;
  const changedAfter = new Map<Aspect, number>();
  /** Every change heard since the last request was a spaced one. */
  let onlySpaced = false;
  let spacedReadAt = 0;
  let spacing: ReturnType<typeof setTimeout> | null = null;
  let waiters: { after: number; resolve: () => void; reject: (e: unknown) => void }[] = [];
  /** Asked for while a request was in flight and not covered by it. */
  const owed = new Set<Aspect>();
  let owedAtOnce = false;
  /** Asked for by a request that failed and not answered since. Read only on
   * the next return to the page: `needs()` may not list it (a view's
   * `onEnter`), and reading it again at once would hammer a failing server. */
  const missed = new Set<Aspect>();

  const reads = watchFailedReads(() => ensure([...source.needs(), ...missed]));

  const coveredBy = (order: number, aspect: Aspect) =>
    order > (changedAfter.get(aspect) ?? 0);

  function issue(asked: Aspect[], repeat = false): void {
    const order = source.begin();
    const mine = epoch;
    lastIssued = order;
    // This request covers what the spacing timer was waiting to read. Left
    // armed, it would fire early, clear spacedReadAt and let the next spaced
    // change read without waiting.
    if (spacing !== null) clearTimeout(spacing);
    spacing = null;
    if (onlySpaced) spacedReadAt = Date.now();
    onlySpaced = false;
    pending = order;
    owed.clear();
    owedAtOnce = false;
    let giveUp: (e: Error) => void = () => {};
    const request = source.request();
    // Only a repeat can be given up. Wrapping every request would land each
    // answer a tick later, after views that render on other answers of the same
    // moment, which then read by id the members this answer lists.
    const read = repeat
      ? new Promise<Answer>((resolve, reject) => {
          giveUp = reject;
          request.then(resolve, reject);
        })
      : request;
    let settled = false;
    let limit: ReturnType<typeof setTimeout> | undefined;
    const startLimit = () => {
      if (settled) return;
      limit = setTimeout(() => {
        if (mine !== epoch || pending !== order) return;
        if (repeat) return giveUp(new Error("no answer"));
        pending = null;
        ensure(source.needs(), { atOnce: true, repeat: true });
      }, ANSWER_LIMIT_MS);
    };
    // No deadline while the request may not leave (the encrypted channel stays
    // `pending`): the page stays loading. A timer here would show an error, or
    // send a second request, that only the channel being late caused.
    source.maySend().then(startLimit, () => {});
    reads.watch(read).then(
      (answer) => {
        settled = true;
        clearTimeout(limit);
        if (mine !== epoch) return;
        if (order > landed) {
          landed = order;
          source.onAnswer(answer, order);
        }
        settle(order, (w) => w.resolve());
        ensure(source.needs());
      },
      (error) => {
        settled = true;
        clearTimeout(limit);
        if (mine !== epoch) return;
        for (const a of asked) if (!coveredBy(landed, a)) missed.add(a);
        if (order > landed) source.onFailed(error);
        settle(order, (w) => w.reject(error));
        // Only what changed after this request went out earns another one: a
        // plain retry waits for the next event, or a dead server is hammered.
        ensure([...source.needs()].filter((a) => !coveredBy(order, a)));
      },
    );
  }

  function settle(order: number, answer: (w: (typeof waiters)[number]) => void): void {
    if (pending === order) pending = null;
    const done = waiters.filter((w) => w.after < order);
    waiters = waiters.filter((w) => w.after >= order);
    done.forEach(answer);
  }

  function ensure(
    needs: Iterable<Aspect>,
    opts?: { interrupted?: boolean; atOnce?: boolean; repeat?: boolean },
  ): void {
    for (const a of owed) if (coveredBy(landed, a)) owed.delete(a);
    for (const a of missed) if (coveredBy(landed, a)) missed.delete(a);
    const uncovered = [...needs, ...owed].filter(
      (a) => !coveredBy(landed, a) && !(pending !== null && coveredBy(pending, a)),
    );
    const atOnce = opts?.atOnce === true || owedAtOnce;
    if (uncovered.length === 0 && waiters.every((w) => pending !== null && pending > w.after)) {
      return;
    }
    if (pending !== null && !opts?.interrupted) {
      // The request in flight settles by calling ensure(source.needs()), which
      // lists only what mounted views keep live: a view that asked once on
      // entering would otherwise stay on the answer of that request.
      uncovered.forEach((a) => owed.add(a));
      if (opts?.atOnce) owedAtOnce = true;
      return;
    }
    const mayWait = onlySpaced && waiters.length === 0 && !atOnce;
    const wait = mayWait ? leftOfSpacing() : 0;
    if (wait > 0) ensureAfter(wait);
    else issue(uncovered, opts?.repeat);
  }

  function leftOfSpacing(): number {
    const elapsed = Date.now() - spacedReadAt;
    return elapsed < 0 ? 0 : (source.spacingMs ?? 0) - elapsed;
  }

  function ensureAfter(ms: number): void {
    spacing ??= setTimeout(() => {
      spacing = null;
      spacedReadAt = 0;
      ensure(source.needs());
    }, ms);
  }

  return {
    changed(aspect, opts) {
      const heardNothing = [...changedAfter.values()].every((after) => after < lastIssued);
      onlySpaced = opts?.spaced === true && (onlySpaced || heardNothing);
      changedAfter.set(aspect, lastIssued);
    },
    ensure,
    refresh(aspect) {
      changedAfter.set(aspect, lastIssued);
      const answered = new Promise<void>((resolve, reject) => {
        waiters.push({ after: lastIssued, resolve, reject });
      });
      ensure([aspect]);
      return answered;
    },
    isFresh: (aspect) => coveredBy(landed, aspect),
    inFlight: () => pending !== null,
    hasLanded: () => landed > 0,
    reset() {
      epoch += 1;
      reads.stop();
      reads.start();
      pending = null;
      if (spacing !== null) clearTimeout(spacing);
      spacing = null;
      spacedReadAt = 0;
      onlySpaced = false;
      owed.clear();
      owedAtOnce = false;
      missed.clear();
      lastIssued = 0;
      landed = 0;
      changedAfter.clear();
      const abandoned = waiters;
      waiters = [];
      abandoned.forEach((w) => w.resolve());
    },
  };
}
