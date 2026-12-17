// A value the whole console shares for the length of one signed-in session: it
// outlives page switches, and no session may inherit another's.

import { useEffect, useSyncExternalStore } from "react";
import { AUTH_CLEARED_EVENT, AUTH_LOGIN_EVENT } from "../api/auth";
import { AUTH_EXPIRED_EVENT } from "../api/client";
import { registerSharedReset } from "../lib/sharedSnapshot";

export interface SessionStore<State, Interest> {
  get(): State;
  publish(next: State): void;
  /** What the mounted views asked for, one entry per mounted view. */
  interests(): Interest[];
  /** Read the state and keep `interest` registered while mounted. `interest`
   * must be a constant: a new object re-registers. */
  use(interest: Interest): State;
}

export function createSessionStore<State, Interest>(opts: {
  initial: State;
  /** Starts listening for changes; called once per session, on first use. */
  start: () => () => void;
  /** A view mounted: bring what it shows up to date. */
  onEnter: (interest: Interest) => void;
  onEmpty: () => void;
  /** Forget the session's data and ignore its requests still in flight. */
  onDrop: () => void;
}): SessionStore<State, Interest> {
  let state = opts.initial;
  let stop: (() => void) | null = null;
  let dropWhenEmpty = false;
  const listeners = new Set<() => void>();
  const mounted = new Set<{ interest: Interest }>();

  const publish = (next: State) => {
    if (next === state) return;
    state = next;
    for (const l of [...listeners]) l();
  };

  const drop = () => {
    stop?.();
    stop = null;
    dropWhenEmpty = false;
    opts.onDrop();
    publish(opts.initial);
  };

  const enter = (interest: Interest) => {
    if (stop === null) stop = opts.start();
    opts.onEnter(interest);
  };

  const watch = (interest: Interest) => {
    const view = { interest };
    mounted.add(view);
    enter(interest);
    return () => {
      if (!mounted.delete(view) || mounted.size > 0) return;
      if (dropWhenEmpty) drop();
      else opts.onEmpty();
    };
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  if (typeof window !== "undefined") {
    window.addEventListener(AUTH_LOGIN_EVENT, () => {
      drop();
      for (const view of mounted) enter(view.interest);
    });
    // No re-read for the views still mounted: without a token it would answer
    // 401 and end the session again, in a loop.
    window.addEventListener(AUTH_EXPIRED_EVENT, drop);
    // Signing out unmounts the pages. Mock mode has no login wall and keeps
    // them, so the data goes with the last view rather than under it.
    window.addEventListener(AUTH_CLEARED_EVENT, () => {
      if (mounted.size === 0) drop();
      else dropWhenEmpty = true;
    });
  }
  registerSharedReset(() => {
    mounted.clear();
    drop();
  });

  return {
    get: () => state,
    publish,
    interests: () => [...mounted].map((v) => v.interest),
    use(interest) {
      const current = useSyncExternalStore(subscribe, () => state);
      useEffect(() => watch(interest), [interest]);
      return current;
    },
  };
}
