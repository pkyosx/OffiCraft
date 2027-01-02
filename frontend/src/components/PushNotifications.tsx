import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api";
import { registerServiceWorker } from "../channel/browserChannel";
import {
  loadServerSettings,
  refreshServerSettings,
} from "../hooks/sharedServerSettings";
import type { PushChoices, PushSubscriptionInput } from "../api/adapter";
import { useI18n } from "../i18n";
import { useEscapeLayer } from "../lib/useEscapeLayer";
import { BellIcon, BellOffIcon, CloseIcon } from "./icons";
import { isInHint } from "./InstantHint";
import "./member-detail.css";
import "./profile-dropdown.css";

type PushState = "unsupported" | "ready" | "denied" | "error";

/** Also what a browser without a subscription gets. */
const ALL_OFF: PushChoices = { replyCards: false, messages: false };

const CHOICES = ["replyCards", "messages"] as const;

function base64Url(bytes: ArrayBuffer): string {
  const raw = String.fromCharCode(...new Uint8Array(bytes));
  return btoa(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function vapidKey(value: string): ArrayBuffer {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(value.length / 4) * 4, "=");
  const raw = atob(padded);
  const bytes = Uint8Array.from(raw, (char) => char.charCodeAt(0));
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

function subscriptionInput(subscription: PushSubscription): PushSubscriptionInput {
  const p256dh = subscription.getKey("p256dh");
  const auth = subscription.getKey("auth");
  if (!p256dh || !auth) throw new Error("subscription keys missing");
  return {
    endpoint: subscription.endpoint,
    expirationTime: subscription.expirationTime,
    keys: { p256dh: base64Url(p256dh), auth: base64Url(auth) },
  };
}

/** The topbar bell. Registers the worker once and only prompts after the owner's
 * explicit tap; once this device is subscribed, a tap opens its choices.
 * This also covers installed PWAs on iOS 16.4+ where Web Push is available. */
export function PushNotifications() {
  const { t } = useI18n();
  const titleId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<PushState>("unsupported");
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  // What the server last said this device is notified of.
  const [choices, setChoices] = useState<PushChoices>(ALL_OFF);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return;
    registerServiceWorker().then((worker) => {
      setRegistration(worker);
      // Permission and a server-side delivery target are different things. A
      // database restore can lose the latter while the browser keeps the
      // subscription, so reconcile it idempotently before claiming success.
      void worker.pushManager.getSubscription().then(async (subscription) => {
        if (Notification.permission === "denied") return setState("denied");
        if (Notification.permission !== "granted" || !subscription) return setState("ready");
        // Mount path — the shared cockpit-load snapshot (T-8115).
        const settings = await loadServerSettings();
        // An old browser subscription alone is not a delivery target: without
        // a configured VAPID contact email the server deliberately skips it.
        if (!settings.pushContactEmail) return setState("ready");
        setChoices(await api.savePushSubscription(subscriptionInput(subscription)));
        setState("ready");
      }).catch(() => setState("error"));
    }).catch(() => setState("unsupported"));
  }, []);

  // A missing contact address is actionable but should not leave a floating
  // message over the cockpit indefinitely: clear it after a short readable
  // interval; another tap can immediately retry.
  useEffect(() => {
    if (!errorMessage) return;
    const timeout = window.setTimeout(() => setErrorMessage(""), 5000);
    return () => window.clearTimeout(timeout);
  }, [errorMessage]);

  function close() {
    setOpen(false);
    setErrorMessage("");
  }

  useEscapeLayer(close, rootRef, open);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      if (!rootRef.current?.contains(e.target as Node) && !isInHint(e.target)) close();
    }
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  /** Subscribes this device; false when it stays off. Without `wanted` the
   * server picks what a new device is notified of. */
  async function subscribe(worker: ServiceWorkerRegistration, wanted?: PushChoices): Promise<boolean> {
    // A valid VAPID contact identity is required for iPhone delivery. Check
    // before opening the browser permission prompt so the owner knows what
    // to fix instead of granting a permission that cannot receive anything.
    // Deliberately NOT the cached snapshot: this gate decides whether to
    // open the browser permission prompt, and the owner may have just typed
    // the contact address in another surface. One extra read on an explicit
    // tap is the right trade (T-8115).
    const settings = await refreshServerSettings();
    if (!settings.pushContactEmail) {
      setErrorMessage(t.notifications.contactRequired);
      return false;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      setState(permission === "denied" ? "denied" : "ready");
      return false;
    }
    const key = await api.getPushPublicKey();
    const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: vapidKey(key) });
    setChoices(await api.savePushSubscription(subscriptionInput(subscription), wanted));
    setState("ready");
    return true;
  }

  async function unsubscribe(subscription: PushSubscription) {
    // The browser first: if it refuses, the station still has both stored as off,
    // and the next page load does not start over with the defaults.
    await subscription.unsubscribe();
    await api.removePushSubscription(subscription.endpoint);
    setState(Notification.permission === "denied" ? "denied" : "ready");
  }

  async function attempt(action: (worker: ServiceWorkerRegistration) => Promise<void>) {
    if (!registration || saving) return;
    setSaving(true);
    setErrorMessage("");
    try {
      await action(registration);
    } catch {
      setErrorMessage(t.notifications.failed);
    } finally {
      setSaving(false);
    }
  }

  function turnOn() {
    void attempt(async (worker) => {
      if (await subscribe(worker)) setOpen(true);
    });
  }

  function toggle(choice: keyof PushChoices) {
    const change = { [choice]: !choices[choice] };
    void attempt(async (worker) => {
      const subscription = await worker.pushManager.getSubscription();
      if (!subscription) {
        await subscribe(worker, { ...ALL_OFF, ...change });
        return;
      }
      // Only the switch that was pressed is sent, and the answer decides what
      // follows: another tab of this browser may have changed the other one.
      const saved = await api.savePushSubscription(subscriptionInput(subscription), change);
      setChoices(saved);
      if (!saved.replyCards && !saved.messages) await unsubscribe(subscription);
    });
  }

  // This belongs with the other compact global controls, not as a page-wide
  // banner. The icon shows the current state: a crossed bell means this device
  // is not notified of anything, a plain bell that it is.
  if (state === "unsupported" || state === "denied") return null;
  const enabled = choices.replyCards || choices.messages;
  const label = enabled || open ? t.notifications.deviceTitle : t.notifications.enable;
  const problem = errorMessage || (state === "error" ? t.notifications.failed : "");
  return (
    <div className="push-notifications" ref={rootRef}>
    <button
      className={`icon-btn${enabled ? " icon-btn--active" : ""}`}
      type="button"
      aria-label={label}
      data-hint={problem || label}
      aria-description={problem || undefined}
      aria-haspopup="dialog"
      aria-expanded={open}
      onClick={open ? close : enabled ? () => setOpen(true) : turnOn}
    >
      {enabled ? <BellIcon size={16} /> : <BellOffIcon size={16} />}
    </button>
    {open && (
      <div className="profile-dd" role="dialog" aria-labelledby={titleId}>
        <div id={titleId} className="profile-dd__label push-notifications__title">{t.notifications.deviceTitle}</div>
        {CHOICES.map((choice) => (
          <label key={choice} className="profile-dd__row">
            <span className="profile-dd__row-body">
              <span className="profile-dd__row-title">{t.notifications[choice]}</span>
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={choices[choice]}
              aria-label={t.notifications[choice]}
              disabled={saving}
              className={`mp-toggle${choices[choice] ? " mp-toggle--on" : ""}`}
              onClick={() => toggle(choice)}
            >
              <span className="mp-toggle__knob" />
            </button>
          </label>
        ))}
        {errorMessage && <div className="profile-dd__error" role="alert">{errorMessage}</div>}
      </div>
    )}
    {!open && errorMessage && (
      <div className="push-notifications__notice" role="alert">
        <button
          className="push-notifications__notice-close"
          type="button"
          aria-label={t.notifications.dismiss}
          data-hint={t.notifications.dismiss}
          onClick={() => setErrorMessage("")}
        >
          <CloseIcon size={14} />
        </button>
        {errorMessage}
      </div>
    )}
    </div>
  );
}
