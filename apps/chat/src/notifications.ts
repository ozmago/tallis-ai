// Push notifications (lane push-notifications, contract 7q): Tallis pings this phone when a card waits for a yes, when
// it needs the customer to sign in, when a long job is done. The permission is asked at the moment it matters: one
// line under the composer after the first job this device sent, never on first load; Settings has one row. Browsers
// ask for the permission only from a tap, so Turn on asks, subscribes and registers in that one tap. The service worker
// (/assets/sw.js) shows the ping; the chat never sees one. On an iPhone, web push works only from the Home Screen app.
import { html, nothing } from "lit";
import { live } from "lit/directives/live.js";
import type { PushDeviceAdd, PushSettingsView, PushToggle } from "@tallis/contracts";
import { t } from "./i18n.ts";

export const PUSH_ASK_KEY = "tallis.push-ask";
export const WORKER_URL = "/assets/sw.js";
// Each kind and the catalog key of its label (i18n.ts), looked up at render time.
export const KIND_LABELS: ReadonlyArray<readonly [PushToggle, "notify.kind.card" | "notify.kind.help" | "notify.kind.done"]> = [["card", "notify.kind.card"], ["help", "notify.kind.help"], ["done", "notify.kind.done"]];

export type PushSupport = "yes" | "home_screen" | "no";
export type NotificationsPanel = {
  view: PushSettingsView | null;   // null: not loaded, or not set up (notSetUp)
  notSetUp: boolean;               // no sign-in on this computer yet, or before the customer's next sign-in
  here: string | null;             // this device's id when it is subscribed and listed
  busy: boolean;
  error: string;
  blocked: boolean;                // the browser's permission is "denied"
};
export const newNotificationsPanel = (): NotificationsPanel => ({ view: null, notSetUp: false, here: null, busy: false, error: "", blocked: false });

type Store = Pick<Storage, "getItem" | "setItem">;
const defaultStore = (): Store | null => { try { return globalThis.localStorage ?? null; } catch { return null; } };
let pageAsked = false;

// Whether this browser can get pings: an iPhone or iPad gets them only from the Home Screen app (iOS 16.4+).
export function pushSupport(win: any = globalThis): PushSupport {
  const nav = win.navigator;
  const ios = /iPhone|iPad|iPod/.test(nav?.userAgent ?? "") || (nav?.platform === "MacIntel" && nav?.maxTouchPoints > 1);
  const standalone = win.matchMedia?.("(display-mode: standalone)")?.matches === true || nav?.standalone === true;
  if (nav?.serviceWorker && "PushManager" in win && "Notification" in win) return "yes";
  return ios && !standalone ? "home_screen" : "no";
}

// The short name the Settings list shows for this device: from its own user agent, never anything more. In the chat's
// language when the device is added (the cell keeps it as given; product names stay as they are).
export function deviceLabel(userAgent: string): string {
  if (/iPhone/.test(userAgent)) return "iPhone";
  if (/iPad/.test(userAgent)) return "iPad";
  if (/Android/.test(userAgent)) return /Mobile/.test(userAgent) ? t("notify.device.androidPhone") : t("notify.device.androidTablet");
  if (/Macintosh/.test(userAgent)) return "Mac";
  if (/Windows/.test(userAgent)) return t("notify.device.windows");
  if (/Linux/.test(userAgent)) return t("notify.device.linux");
  return t("notify.device.browser");
}

// The control plane's id for a web device: dev_ and 24 hex of sha256("web\0" + endpoint) (apps/signin src/push.ts).
export async function deviceIdOf(endpoint: string, kind: "web" | "fcm" = "web"): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${kind}\0${endpoint}`)));
  return `dev_${Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("").slice(0, 24)}`;
}

const keyBytes = (base64url: string) => {
  const text = atob(base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "="));
  return Uint8Array.from(text, (c) => c.charCodeAt(0));
};

export async function workerRegistration(): Promise<ServiceWorkerRegistration> {
  return navigator.serviceWorker.register(WORKER_URL, { scope: "/" });
}

// This device's subscription, if it has one.
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushSupport() !== "yes") return null;
  const registration = await navigator.serviceWorker.getRegistration("/");
  return (await registration?.pushManager.getSubscription()) ?? null;
}

// QA9 (fix-chat-phone): the Tallis app (apps/native) has no web push; its page gets window.tallisNative, which asks the
// phone for the permission and answers the device's FCM token. Only Android's FCM token is in the contract (7q).
export type NativePushState = "unavailable" | "prompt" | "granted" | "denied";
type NativeShell = { platform: string; pushState(): Promise<NativePushState>; pushToken(): Promise<{ platform: string; token: string } | null> };
export function nativeShell(win: any = globalThis): NativeShell | null {
  const shell = win.tallisNative;
  return shell && typeof shell.pushToken === "function" && typeof shell.pushState === "function" ? shell : null;
}
// The app's push state, or null in a browser. A build without push (no Firebase yet) or an iPhone is "unavailable".
export async function nativePushState(win: any = globalThis): Promise<NativePushState | null> {
  const shell = nativeShell(win);
  if (!shell) return null;
  if (shell.platform !== "android") return "unavailable";
  try { const state = await shell.pushState(); return ["prompt", "granted", "denied"].includes(state) ? state : "unavailable"; } catch { return "unavailable"; }
}
// The app's token, after the phone's own ask when it is still to come.
async function nativeDevice(shell: NativeShell): Promise<PushDeviceAdd | "denied"> {
  const answer = await shell.pushToken();
  if (!answer?.token || answer.platform !== "android") return "denied";
  return { kind: "fcm", token: answer.token, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, label: deviceLabel(navigator.userAgent) };
}
// This app's device id when it already has the permission (no ask), else null.
export async function nativeDeviceId(win: any = globalThis): Promise<string | null> {
  const shell = nativeShell(win);
  if (!shell || (await nativePushState(win)) !== "granted") return null;
  const answer = await shell.pushToken().catch(() => null);
  return answer?.token ? deviceIdOf(answer.token, "fcm") : null;
}

// In the customer's tap: the permission, then the subscription for our VAPID key, then the body for the cell. In the app:
// the phone's ask and its token.
export async function subscribeHere(vapidPublicKey: string): Promise<PushDeviceAdd | "denied"> {
  const shell = nativeShell();
  if (shell) return nativeDevice(shell);
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "denied";
  const registration = await workerRegistration();
  await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(vapidPublicKey) });
  const json = subscription.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
  return { kind: "web", subscription: { endpoint: json.endpoint, keys: { p256dh: json.keys.p256dh, auth: json.keys.auth } },
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, label: deviceLabel(navigator.userAgent) };
}

// The ask under the composer: after this device sent its first job, once; Not now or Turn on ends it for good here.
export function pushAskDue(store: Store | null = defaultStore()): boolean {
  try { return store?.getItem(PUSH_ASK_KEY) === null && !pageAsked; } catch { return !pageAsked; }
}
export function endPushAsk(store: Store | null = defaultStore()) {
  pageAsked = true;
  try { store?.setItem(PUSH_ASK_KEY, "asked"); } catch { /* shut: this page only */ }
}

export type PushAskActions = { onPushOn(): void; onPushNotNow(): void };
export function pushAskLine(a: PushAskActions, busy: boolean) {
  return html`<p class="push-ask" role="status" data-push-ask>${t("notify.ask")} <button type="button" class="link-inline" data-push-on ?disabled=${busy} @click=${() => a.onPushOn()}>${t("notify.turnOn")}</button> <button type="button" class="link-inline" data-push-not-now @click=${() => a.onPushNotNow()}>${t("notify.notNow")}</button></p>`;
}

export type NotificationsActions = { turnOn(): void; turnOff(): void; setKind(kind: PushToggle, on: boolean): void; retry(): void };

// The Settings row. Only offer kinds this runtime produces; keep the saved preferences intact.
export function notificationsSection(panel: NotificationsPanel, support: PushSupport, a: NotificationsActions, kinds: readonly PushToggle[] = ["card", "help", "done"]) {
  const view = panel.view;
  const onHere = view !== null && view.on && panel.here !== null;
  const body = panel.notSetUp ? html`<p class="muted" data-push-not-set-up>${t("notify.notSetUp")}</p>`
    : support === "home_screen" ? html`<p class="muted" data-push-home-screen>${t("notify.homeScreen")}</p>`
    : support === "no" ? html`<p class="muted" data-push-unsupported>${t("notify.unsupported")}</p>`
    : view === null && !panel.error ? html`<p class="muted">${t("common.loading")}</p>`
    : view === null ? nothing
    : html`<label class="switch-row" data-push-switch><input type="checkbox" role="switch" .checked=${live(onHere)} ?disabled=${panel.busy || (panel.blocked && !onHere)}
        @change=${(event: Event) => ((event.currentTarget as HTMLInputElement).checked ? a.turnOn() : a.turnOff())}><span>${t("notify.switch", onHere)}</span></label>
      ${panel.blocked && !onHere ? html`<p class="muted" data-push-blocked>${t("notify.blocked")}</p>
        <button type="button" class="button quiet small" ?disabled=${panel.busy} @click=${() => a.retry()}>${t("common.tryAgain")}</button>` : nothing}
      ${onHere ? html`<fieldset class="push-kinds" data-push-kinds><legend class="sr-only">${t("notify.pingMeFor")}</legend>${KIND_LABELS.filter(([kind]) => kinds.includes(kind)).map(([kind, label]) => html`<label class="check-row"><input type="checkbox" data-push-kind=${kind} .checked=${view.kinds[kind]} ?disabled=${panel.busy} @change=${(event: Event) => a.setKind(kind, (event.currentTarget as HTMLInputElement).checked)}><span>${t(label)}</span></label>`)}</fieldset>
        <p class="muted" data-push-quiet>${t("notify.quiet", view.quiet.from, view.quiet.to)}</p>` : nothing}`;
  return html`<section class="data-section" aria-labelledby="push-title" data-notifications>
    <h2 id="push-title">${t("notify.title")}</h2>
    ${body}
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error} <button type="button" class="button quiet small" @click=${() => a.retry()}>${t("common.tryAgain")}</button></p>` : nothing}
  </section>`;
}
