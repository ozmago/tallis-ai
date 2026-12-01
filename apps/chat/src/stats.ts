// product-analytics lane (decision 75, the north star): cookieless product events into our own Umami, so we see where a
// new person gets stuck and whether they come back. One allow-list of event names and fields; anything else is dropped
// before it leaves the page (test/stats.test.mjs fails on another field or a value over 64 characters).
//
// Each event carries the scorecard's pseudonymous id (p-<8 hex>, scripts/scorecard.ts personId, from the session's
// tenant; the tenant itself never leaves the page), the app version, the device type and size class, and the device's
// own calendar day (next-day return in the person's time zone). NEVER: anything from inside the live browser or its
// pages, typed text, message or result content, addresses of sites the person visits, recordings, fingerprints.
// Settings > Data turns it off (per account, on this device: tallis.stats.<id>). Umami sets no cookie.
declare const __TALLIS_VERSION__: string;
declare const __TALLIS_STATS_URL__: string;
declare const __TALLIS_STATS_WEBSITE__: string;

const VERSION = typeof __TALLIS_VERSION__ === "string" ? __TALLIS_VERSION__ : "dev";
const STATS_URL = typeof __TALLIS_STATS_URL__ === "string" ? __TALLIS_STATS_URL__ : "";
const STATS_WEBSITE = typeof __TALLIS_STATS_WEBSITE__ === "string" ? __TALLIS_STATS_WEBSITE__ : "";

export const MAX_VALUE = 64;
type Rule = readonly string[] | "seconds" | "name";
const NAME = /^[a-z][a-z0-9_.-]{0,47}$/;   // a stable name we gave a screen or button, never its words
export const SCREENS = ["login", "chat", "tasks", "agents", "files", "routines", "connections", "memory", "activity", "tables", "people",
  "settings", "settings.general", "settings.plan", "settings.data", "settings.sites", "settings.account", "live"] as const;
export const CARDS = ["approval", "plan", "help", "question", "report", "contact", "offer", "table", "app_call", "account_change", "stop"] as const;
export const SIGN_IN_STEPS = ["sign_in", "code", "choose", "other"] as const;
export const USEFUL = ["page_verified", "customer_accepted", "customer_kept"] as const;

// Fields every event carries.
export const COMMON_FIELDS: Readonly<Record<string, Rule>> = {
  id: "name", v: "name", device: ["phone", "tablet", "desktop"], size: ["s", "m", "l"], day: "name",
};
export const STATS_EVENTS: Readonly<Record<string, Readonly<Record<string, Rule>>>> = {
  screen_viewed: { screen: SCREENS },
  button_tapped: { button: "name" },
  task_sent: {},
  useful_result: { evidence: USEFUL },
  card_shown: { card: CARDS },
  card_answered: { card: CARDS, answer: ["approved", "rejected", "used", "dismissed", "answered", "handed_back"] },
  site_signin: { phase: ["started", "finished", "stuck"], step: SIGN_IN_STEPS, seconds: "seconds" },
};
export type StatsName = keyof typeof STATS_EVENTS;
export type StatsData = Record<string, string | number>;

/** Why this event may not leave the page, or null when every field is on the list and every value fits. */
export function statsProblem(name: string, data: StatsData): string | null {
  const fields = STATS_EVENTS[name];
  if (!fields) return `unknown event ${name}`;
  for (const [key, value] of Object.entries(data)) {
    const rule = fields[key] ?? COMMON_FIELDS[key];
    if (!rule) return `${name}: field ${key} is not on the list`;
    if (typeof value === "number") { if (rule !== "seconds" || !Number.isInteger(value) || value < 0 || value > 86_400) return `${name}.${key}: not a count of seconds`; continue; }
    if (typeof value !== "string") return `${name}.${key}: not text`;
    if (value.length > MAX_VALUE) return `${name}.${key}: over ${MAX_VALUE} characters`;
    if (rule === "seconds") return `${name}.${key}: not a number`;
    if (rule === "name") { if (key === "id" ? !/^p-[0-9a-f]{8}$/.test(value) : key === "day" ? !/^\d{4}-\d\d-\d\d$/.test(value) : key === "v" ? !/^[a-z0-9][a-z0-9._-]{0,47}$/i.test(value) : !NAME.test(value)) return `${name}.${key}: not a stable name`; continue; }
    if (!rule.includes(value)) return `${name}.${key}: ${value} is not on the list`;
  }
  return null;
}

/** The scorecard's pseudonymous id of the session's tenant (p- and 8 hex of sha256("tallis-scorecard <tenant>")). */
export async function personIdOf(session: string | null): Promise<string | null> {
  if (!session) return null;
  const parts = session.split(".");
  const payload = parts[0] === "v2" ? parts[1] : parts[0];
  try {
    const claims = JSON.parse(atob((payload ?? "").replace(/-/g, "+").replace(/_/g, "/"))) as { tenantId?: unknown };
    if (typeof claims.tenantId !== "string" || !claims.tenantId) return null;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tallis-scorecard ${claims.tenantId}`));
    return `p-${[...new Uint8Array(digest).slice(0, 4)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
  } catch { return null; }
}

/** Device type and size class from the window alone (no user agent, no exact size: never a fingerprint). */
export function deviceOf(width: number, coarse: boolean): { device: "phone" | "tablet" | "desktop"; size: "s" | "m" | "l" } {
  const size = width < 600 ? "s" : width < 1024 ? "m" : "l";
  return { device: !coarse ? "desktop" : size === "s" ? "phone" : "tablet", size };
}
const localDay = (now: Date) => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;

/** Umami's /api/send body: the screen's own name as the path, no title, no referrer, no screen size. */
export function umamiBody(website: string, hostname: string, language: string, name: string, data: StatsData, id: string | null) {
  return { type: "event", payload: { website, hostname, language, url: `/${String(data.screen ?? "app")}`, name, data, ...(id ? { id } : {}) } };
}

const OFF_KEY = (id: string | null) => `tallis.stats.${id ?? "signed-out"}`;
type Storage = Pick<globalThis.Storage, "getItem" | "setItem" | "removeItem">;
type Sent = { name: string; data: StatsData };
type StatsOptions = { mock: boolean; storage: Storage | null; fetchImpl?: typeof fetch; url?: string; website?: string;
  width?: () => number; coarse?: () => boolean; now?: () => Date; hostname?: string; language?: string };

/** A tap's stable name: the first data-* attribute's name on the button or link, else its test id (never its words). */
export function tapName(target: Element | null): string | null {
  const control = target?.closest("button, a, [role=button], [role=switch], input[type=checkbox]");
  if (!control) return null;
  for (const attr of Array.from(control.attributes)) {
    if (!attr.name.startsWith("data-") || attr.name === "data-testid") continue;
    const name = attr.name.slice(5);
    return NAME.test(name) ? name : null;
  }
  // Else its test id: a name in our code too, never the page's words.
  const id = control.getAttribute("data-testid");
  return id && NAME.test(id) ? id : null;
}

export class Stats {
  private id: string | null = null;
  private idReady: Promise<void> = Promise.resolve();
  // The mock cell (data-mock) keeps its events here and sends nothing; tests read them (window.__tallisStats).
  readonly seen: Sent[] = [];
  private readonly opts: StatsOptions;
  constructor(opts: StatsOptions) { this.opts = opts; }

  // Each account change: events tracked under an earlier account are dropped, never sent under the next one's id.
  private generation = 0;
  /** The signed-in session (or null after Log out): only its tenant's pseudonymous id is kept. */
  account(session: string | null) {
    const generation = ++this.generation;
    this.id = null;
    this.idReady = personIdOf(session).then((id) => { if (generation === this.generation) this.id = id; });
  }
  personId() { return this.id; }

  // Off as chosen on this page, whatever the storage does (a private window, storage that throws).
  private offHere = new Set<string>();
  /** Settings > Data: on unless this account turned it off on this device. */
  on(): boolean {
    if (this.offHere.has(OFF_KEY(this.id))) return false;
    try { return this.opts.storage?.getItem(OFF_KEY(this.id)) !== "off"; } catch { return true; }
  }
  setOn(on: boolean) {
    if (on) this.offHere.delete(OFF_KEY(this.id)); else this.offHere.add(OFF_KEY(this.id));
    try { if (on) this.opts.storage?.removeItem(OFF_KEY(this.id)); else this.opts.storage?.setItem(OFF_KEY(this.id), "off"); } catch { /* this page only */ }
  }

  // Site sign-in on the live screen: when each help card came, and the last kind of step its page showed (never the page).
  private helps = new Map<string, { at: number; step: (typeof SIGN_IN_STEPS)[number] }>();
  private observed = new Set<string>();
  /** The live page's kind of step while the person holds the screen (live-page.mjs: a code box, a password, a chooser). */
  signInStep(step: string | null) {
    const kind = step === "code" || step === "sign_in" || step === "choose" ? step : null;
    if (kind) for (const help of this.helps.values()) help.step = kind;
  }
  /** A cell event (7b) that happened while this page was open: cards shown and answered, site sign-in, useful results. */
  observe(event: { type: string; at?: string; [key: string]: unknown }) {
    // An event the stream delivers again (a reconnect) is counted once.
    const ref = event.proposalId ?? event.planId ?? event.helpId ?? (event.receipt as { id?: unknown } | undefined)?.id ?? event.at;
    const key = `${event.type} ${String(ref)}`;
    if (this.observed.has(key)) return;
    this.observed.add(key);
    if (this.observed.size > 500) this.observed.delete(this.observed.values().next().value!);
    const at = Date.parse(String(event.at ?? "")) || Date.now();
    const seconds = (from: number) => Math.max(0, Math.min(86_400, Math.round((at - from) / 1000)));
    switch (event.type) {
      case "approval_needed": this.track("card_shown", { card: "approval" }); return;
      case "plan_needed": this.track("card_shown", { card: "plan" }); return;
      case "stopped": this.track("card_shown", { card: "stop" }); return;
      case "approval_closed": case "plan_closed":
        if (event.answer === "approved" || event.answer === "rejected") this.track("card_answered", { card: event.type === "plan_closed" ? "plan" : "approval", answer: event.answer });
        return;
      case "help_needed":
        this.helps.set(String(event.helpId), { at, step: "other" });
        this.track("card_shown", { card: "help" });
        this.track("site_signin", { phase: "started", step: "other", seconds: 0 });
        return;
      case "help_closed": {
        const help = this.helps.get(String(event.helpId));
        this.helps.delete(String(event.helpId));
        if (!help) return;
        if (event.reason === "handed_back") this.track("card_answered", { card: "help", answer: "handed_back" });
        this.track("site_signin", { phase: event.signedIn === true ? "finished" : "stuck", step: help.step, seconds: seconds(help.at) });
        return;
      }
      case "receipt": {
        const receipt = event.receipt as { state?: unknown; settledBy?: unknown } | undefined;
        if (receipt?.state === "done" && (receipt.settledBy === "verifier" || receipt.settledBy === "recheck")) this.track("useful_result", { evidence: "page_verified" });
        return;
      }
    }
  }

  /** One event; dropped (never sent) when off, or when a name, field or value is not on the list. Never awaited. */
  track(name: StatsName, data: StatsData = {}): void {
    const generation = this.generation;
    void this.idReady.then(() => { if (generation === this.generation) this.send(name, data); }).catch(() => undefined);
  }
  private send(name: StatsName, own: StatsData) {
    if (!this.on()) return;
    const width = this.opts.width?.() ?? 390;
    const data: StatsData = { ...own, ...deviceOf(width, this.opts.coarse?.() ?? true), v: VERSION.slice(0, MAX_VALUE), day: localDay(this.opts.now?.() ?? new Date()),
      ...(this.id ? { id: this.id } : {}) };
    const problem = statsProblem(name, data);
    if (problem) { if (this.opts.mock) console.warn(`stats: ${problem}`); return; }
    if (this.opts.mock) { this.seen.push({ name, data }); return; }
    const url = this.opts.url ?? STATS_URL, website = this.opts.website ?? STATS_WEBSITE;
    if (!url || !website || !this.opts.fetchImpl) return;
    const body = umamiBody(website, this.opts.hostname ?? "app.tallis.works", (this.opts.language ?? "en").slice(0, 10), name, data, this.id);
    void this.opts.fetchImpl(`${url}/api/send`, { method: "POST", credentials: "omit", cache: "no-store", keepalive: true, referrerPolicy: "no-referrer",
      headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);
  }
}
