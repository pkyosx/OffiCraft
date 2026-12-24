// consoleShell/requestGuard.ts — on a static host, an API request the service
// worker does not take goes to that host, credential and all. The worker
// refuses what it cannot carry; this refuses what would never reach it (a page
// loaded with Shift+reload, or before the worker took control).

import { SHELL_PATH } from "./mode";

function carriedByOurWorker(): boolean {
  const script = navigator.serviceWorker?.controller?.scriptURL;
  // Another site on this origin can have a worker of its own.
  return script !== undefined && new URL(script).pathname === `${SHELL_PATH ?? import.meta.env.BASE_URL}sw.js`;
}

export function wouldLeavePastWorker(target: string | URL): boolean {
  const url = new URL(target, window.location.href);
  return url.origin === window.location.origin && url.pathname.startsWith("/api/") && !carriedByOurWorker();
}

class NotCarriedError extends TypeError {
  constructor() {
    super("not sent: the encrypted channel's worker does not carry this page");
  }
}

export function installRequestGuard(): void {
  const realFetch = window.fetch;
  window.fetch = (input, init) =>
    wouldLeavePastWorker(input instanceof Request ? input.url : input)
      ? Promise.reject(new NotCarriedError())
      : realFetch.call(window, input, init);

  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (this: XMLHttpRequest, ...args: unknown[]) {
    if (wouldLeavePastWorker(args[1] as string | URL)) throw new NotCarriedError();
    return (realOpen as (...a: unknown[]) => void).apply(this, args);
  } as typeof realOpen;

  const RealEventSource = window.EventSource;
  if (!RealEventSource) return;
  window.EventSource = class extends RealEventSource {
    constructor(url: string | URL, init?: EventSourceInit) {
      // An empty stream, not a throw: it ends as an error event, which the
      // reconnect loop in api/http.ts already handles.
      super(wouldLeavePastWorker(url) ? "data:text/event-stream," : url, init);
    }
  };
}
