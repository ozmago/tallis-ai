// pane-direct (decision 24): the cell's browser, inside the chat on every screen. Beside the chat at 1024 px and
// wider; below that a full view over the chat with one Back to chat. There is no Take control, no Done and no new
// tab: when no run drives the browser the pane holds the customer's own session (POST /live/open) and a click goes
// through; while a run drives it, the pane shows the view-only screen (POST /live/watch) and the cell refuses input.
// Switching never blanks the pane: the next frame loads under the one shown and takes its place once it says it is
// connected. Session recordings leave the whole pane out (data-no-record).
import { html, nothing } from "lit";
import { repeat } from "lit/directives/repeat.js";
import { codeWords, type PaneHeld, type PaneTab } from "./tallis-bridge.ts";
import { icon, turnEnd, turnOnce } from "./view-common";
import { t } from "./i18n.ts";




export const PANE_KEY = "tallis.browserKept";



export const TRUST_LINE = () => t("browser.trust");
// live-paste: the Paste line opens when the browser keeps its clipboard from the page; its placeholder says how, briefly.
export function pasteHow(): string {
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
  const mac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  return t(touch ? "browser.pasteHow.touch" : mac ? "browser.pasteHow.mac" : "browser.pasteHow.keys");
}
// native-browse (BUGS A4): a touch screen has no Paste button: a tap on a page's box puts the phone's own field over it,
// so the phone's own paste, password fill and code fill work there in one step (the live screen's input bridge).
export const touchScreen = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
// QA13: a phone has no Esc and no click; its hint says tap, in one short line.
export function pointHint(layer = false): string {
  const touch = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
  return touch ? t("browser.pointHintTouch") : t(layer ? "browser.pointLayer" : "browser.pointHint");
}
export const WIDE_QUERY = "(min-width: 1024px)";


export const tabError = (code: string | null | undefined) => codeWords(code) ?? t("shell.pane.navFailed");

export type PaneMode = "closed" | "watching" | "using";
// stale: the customer's own frame after a run cut it, kept as a still picture (view only) until the next frame shows.
export type PaneFrame = { url: string; mode: Exclude<PaneMode, "closed">; ready: boolean; stale?: boolean };
export type BrowserPane = {
  wanted: boolean;          // wide: the customer's choice on this device (open unless they closed it)
  sheet: boolean;           // narrow (phone-swipe): the browser screen shows, next to the chat screen
  frames: PaneFrame[];      // the frame shown first; a second one loads under it and replaces it when connected
  busy: boolean;            // an open is on its way
  moved: boolean;           // the view ended (another window took the browser, or it closed): the calm line
  elsewhere: boolean;       // signin-flow: another tab of this browser holds an open sign-in; this one waits (Use it here)
  note: string;             // a failure, in plain words
  tabs: PaneTab[];
  canAct: boolean;          // the cell lets this session act (tabs, address line)
  address: string | null;   // what the customer is typing in the address line (null: the tab's own address)
  pasting: boolean;         // the Paste line is open
  pausing: boolean;         // the customer clicked while Tallis works: the agent stops at its next safe step
  pointing: boolean;        // point-at-page: the next click on the page picks a part of it (the click never reaches the page)
  mark: { x: number; y: number } | null;   // point-at-page: where the chip's point is, in the stage, while the chip shows
  held?: PaneHeld | null;   // live-tab-r5: another task's sign-in hold shows on this task's screen (the cell's last tab read)
};
export const closedPane = (wanted: boolean, sheet = false): BrowserPane => ({ wanted, sheet, frames: [], busy: false, moved: false, elsewhere: false, note: "", tabs: [], canAct: false, address: null, pasting: false, pausing: false, pointing: false, mark: null });

// The mode shown now: the ready frame's, else nothing yet.
export const shownMode = (pane: BrowserPane): PaneMode => pane.frames.find((frame) => frame.ready)?.mode ?? "closed";
// The mode the pane is on its way to (the newest live frame).
export const wantedMode = (pane: BrowserPane): PaneMode => pane.frames.filter((frame) => !frame.stale).at(-1)?.mode ?? "closed";

// This device's own open or close; null until it made one (first-minute, R-SC3: the pane then waits for a site).
export type PaneChoice = "open" | "closed" | null;
export function readPaneChoice(storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): PaneChoice {
  try { const value = storage?.getItem(PANE_KEY); return value === "open" || value === "closed" ? value : null; } catch { return null; }
}
// first-minute: a new Tallis shows no browser until the agent opens a site or asks for a sign-in. Once this device saw
// one, the browser stays offered here (a restarted browser on a blank page does not hide it again).
export const SITE_KEY = "tallis.browserSite";
export function readSiteSeen(storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): boolean {
  try { return storage?.getItem(SITE_KEY) === "seen"; } catch { return false; }
}
export function saveSiteSeen(storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null) {
  try { storage?.setItem(SITE_KEY, "seen"); } catch { /* this visit only */ }
}


export const agentTabs = (tabs: readonly PaneTab[], agentId: string) => tabs.filter((tab) => !tab.agent || tab.agent === agentId);
export const tabAgents = (tabs: readonly PaneTab[]) => [...new Set(tabs.flatMap((tab) => (tab.agent ? [tab.agent] : [])))];
// A tab on a site: http or https, never a blank or the browser's own page.
export const showsSite = (tabs: readonly { url: string }[]) => tabs.some((tab) => /^https?:\/\//i.test(tab.url));
export function savePaneChoice(open: boolean, storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null) {
  try { storage?.setItem(PANE_KEY, open ? "open" : "closed"); } catch { /* this visit only */ }
}

// ui-simplify U1 (Sally's call, 2026-10-16): how wide the browser is beside the chat (its share of the work area, dragged
// on the divider) and whether a phone shows it full screen. Both kept on this device only; a storage that throws keeps
// them for this visit.
export const PANE_SHARE_KEY = "tallis.browserShare";
export const PANE_FULL_KEY = "tallis.browserFull";
export const PANE_SHARE = { min: 0.3, max: 0.75, start: 0.6, step: 0.05 } as const;
export const clampShare = (share: number) => (Number.isFinite(share) ? Math.min(PANE_SHARE.max, Math.max(PANE_SHARE.min, Math.round(share * 1000) / 1000)) : PANE_SHARE.start);
export function readPaneShare(storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): number {
  try { const value = storage?.getItem(PANE_SHARE_KEY); return value ? clampShare(Number(value)) : PANE_SHARE.start; } catch { return PANE_SHARE.start; }
}
export function savePaneShare(share: number, storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null) {
  try { storage?.setItem(PANE_SHARE_KEY, String(clampShare(share))); } catch { /* this visit only */ }
}
export function readPaneFull(storage: Pick<Storage, "getItem"> | null = globalThis.localStorage ?? null): boolean {
  try { return storage?.getItem(PANE_FULL_KEY) === "on"; } catch { return false; }
}
export function savePaneFull(on: boolean, storage: Pick<Storage, "setItem"> | null = globalThis.localStorage ?? null) {
  try { storage?.setItem(PANE_FULL_KEY, on ? "on" : "off"); } catch { /* this visit only */ }
}




export function paneGlows(mode: PaneMode, s: { driving: boolean; helpOpen: boolean; paused: boolean; pausing: boolean }): boolean {
  return mode === "watching" && s.driving && !s.helpOpen && !s.paused && !s.pausing;
}

// A blank tab has an empty address field.
const blankUrl = (url: string) => url === "" || url === "about:blank";

type PaneActions = {
  helpOpen: boolean; paused: boolean; mock: boolean; wide: boolean;
  idleControl?: boolean;   // native idle control has no paused task; a new chat message is the existing handback
  taskName?: string | null;
  driving: boolean;         // send-once item 4: a run works and no card, help or pause waits for the customer
  running?: boolean;        // ui-small-4 (US1): a run goes (false: the run's last picture, while the person's own view opens)
  hidden: boolean;          // phone-swipe: the browser screen is off screen (kept): inert, nothing reaches it
  // ui-simplify U1: wide, Hide (the chat takes the room); phone, Full screen on and off, and Back to chat while full
  // (the Chat tab and a swipe do it otherwise; one button keeps the head one row).
  full?: boolean; onFull?(on: boolean): void; onCollapse?(): void;
  show?: unknown;           // show-me-once: "Show Tallis how", or the recording bar (shown while the customer uses it)
  // design pass (kd-d4): on a phone the help card is on the other screen; while it waits, the Browser screen says what
  // is needed and has its hand-back button too, so the person never has to go back to find the card.
  // signin-flow: site, the host the sign-in is for (the page's when the card came), for the one line.
  // native-browse (BUGS A1): `code`, the live screen's "sent you a code" line, said here instead of over the page.
  // signin-flow (the novice persona: "the page is called Accountly, not Fernly"): provider, the account provider's domain
  // when the page in front is on another site than the one the sign-in is for; the line names both.
  // input-bridge (decision 71): `key`, a user name or password box is in use on a phone's live screen.
  // magic-link (SH5): `mail`, the page waits for a sign-in mail; `link`, Paste link's box (open when the clipboard could
  // not be read), its open on the way, and its one line (a link refused).
  help?: { taskName?: string | null; signIn: boolean; busy: boolean; error: string; still?: boolean; done?: boolean; anyway?: boolean; site?: string | null; provider?: string | null; code?: string; key?: boolean;
    mail?: boolean; short?: boolean; link?: { open: boolean; busy: boolean; note: string };
    // magic-link round 2: "approve", a device or sign-in approved from the mail or phone (SH8: no Paste link, the page
    // goes on by itself); "mail_ask", the page that asks where to email a sign-in link (SH7: the line comes first).
    step?: "approve" | "mail_ask" } | null;
  onHandback?(anyway?: boolean): void;
  onPasteLink?(): void; onLink?(text: string): void;
  // input-bridge (NB2): a user name or password box is in use on the phone's live screen (also with no help card).
  liveKey?: boolean;
  // keyboard-cover (SH6): the phone's keyboard is up for the live screen: the strip's line is its short one.
  keyboard?: boolean;
  signedIn?: boolean;       // signin-flow: the page showed the sign-in done; the screen says so a moment, then hands back
  onContinue(): void;
  onBack(): void; onUseHere(): void; onRetry(): void;
  onNav(action: "back" | "forward" | "reload"): void; onGo(text: string): void; onAddress(text: string | null): void;
  onTab(id: string): void; onCloseTab(id: string): void;
  // agent-browsers: the agents to switch between (two or more have a browser view; the one looked at first is `current`).
  agents?: { id: string; name: string }[]; current?: string; onAgent?(id: string): void;
  // desktop-workspace: the browser is shared by all tasks; the task it last served, when that is not the task shown.
  served?: string | null;
  // live-tab-r5 (BUGS R1-5): the title of the task whose sign-in hold this screen shows (this task has no tab of its own).
  heldFor?: string | null;
  onPasteOpen(open: boolean): void; onPaste(text: string): void;
  onStageClick(): void; onShieldTap?(): void; shieldHint?: boolean;
  takeOverAllowed?: boolean; // Omit interactive takeover when the observed work cannot be paused/resumed.
  // point-at-page: Point on and off, and the point picked: CSS pixels in the stage, with the stage's size.
  onPointMode(on: boolean): void; onPoint(x: number, y: number, width: number, height: number): void;
  onFrameLoad(url: string, element: HTMLIFrameElement): void;
};

// v1c Q4 (decision 70: the novice looked for it here): while the person holds the browser after Take over, its head has
// Let Tallis continue. On a phone it takes the place of Ask Tallis (it hands back and goes to the chat, where the answer comes).
const continueButton = (actions: PaneActions) => html`<button class="button primary browser-continue" data-pane-continue title=${t("browser.continueTitle")} @click=${() => actions.onContinue()}>${t("browser.continue")}</button>`;

export function browserPane(pane: BrowserPane, actions: PaneActions) {
  const mode = shownMode(pane);
  const using = mode === "using";
  const front = pane.tabs.find((tab) => tab.active) ?? null;
  const canNav = using && pane.canAct;
  const address = pane.address ?? (front && !blankUrl(front.url) ? front.url : "");
  const ready = pane.frames.some((frame) => frame.ready);
  return html`<section class="pane browser-pane ${actions.wide ? "" : "phone"}" id=${actions.wide ? nothing : "screen-browser"} role=${actions.wide ? nothing : "tabpanel"} aria-labelledby=${actions.wide ? nothing : "screen-tab-browser"} data-browser-pane data-testid="browser-pane" data-mode=${mode} data-no-record aria-label=${t("browser.label")} ?inert=${actions.hidden} aria-hidden=${actions.hidden ? "true" : nothing}>
    <header class="browser-head">
      <div class="browser-nav" ?inert=${!canNav}>
        <button class="icon-button" data-nav="back" aria-label=${t("browser.back")} title=${t("browser.back")} ?disabled=${!canNav} @click=${() => actions.onNav("back")}>${icon("arrow-left", 16)}</button>
        <button class="icon-button" data-nav="forward" aria-label=${t("browser.forward")} title=${t("browser.forward")} ?disabled=${!canNav} @click=${() => actions.onNav("forward")}>${icon("arrow-right", 16)}</button>
        <button class="icon-button turns" data-nav="reload" aria-label=${t("browser.reload")} title=${t("browser.reload")} ?disabled=${!canNav} @click=${(event: Event) => { turnOnce(event); actions.onNav("reload"); }} @animationend=${turnEnd}>${icon("rotate-cw", 15)}</button>
        <form class="browser-address" @submit=${(event: SubmitEvent) => { event.preventDefault(); actions.onGo(address); }}>
          <input data-address aria-label=${t("browser.address")} spellcheck="false" autocomplete="off" autocapitalize="off" enterkeyhint="go" placeholder=${canNav ? t("browser.addressPlaceholder") : ""}
            .value=${address} ?disabled=${!canNav}
            @focus=${(event: FocusEvent) => (event.currentTarget as HTMLInputElement).select()}
            @input=${(event: Event) => actions.onAddress((event.currentTarget as HTMLInputElement).value)}
            @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") { actions.onAddress(null); (event.currentTarget as HTMLInputElement).blur(); } }}
            @blur=${() => { if (pane.address !== null && pane.address === (front?.url ?? "")) actions.onAddress(null); }}>
        </form>
      </div>
      ${actions.paused && actions.wide ? continueButton(actions) : nothing}
      ${actions.paused && !actions.wide ? continueButton(actions)
        : actions.wide
        ? html`<button class="icon-button" data-pane-collapse aria-label=${t("chat.hideBrowser")} title=${t("chat.hideBrowser")} @click=${() => actions.onCollapse?.()}>${icon("panel-right-close", 16)}</button>`
        : html`<button class="button quiet" data-pane-collapse @click=${() => actions.onCollapse?.()}>${t("chat.placeholder")}</button>`}
    </header>
    ${actions.heldFor ? html`<p class="browser-showing" role="status" data-pane-held>${t("browser.heldFor", actions.heldFor)}</p>` : nothing}
    ${actions.idleControl && canNav && !actions.paused && !actions.helpOpen && !actions.running && !pane.busy && !pane.pausing && !pane.moved && !pane.elsewhere && !pane.note
      ? html`<p class="browser-showing" role="status" data-idle-browser-hint>${t("browser.idleControl")}</p>` : nothing}
    <div class="browser-stage">
      ${repeat(pane.frames, (frame) => frame.url, (frame) => html`<iframe class="browser-frame ${frame.ready ? "ready" : "loading"}" data-browser-frame data-frame-mode=${frame.mode} data-ready=${frame.ready ? "true" : "false"} src=${frame.url}
        title=${frame.mode === "using" ? t("browser.label") : t("browser.frameWatching")} referrerpolicy="no-referrer" tabindex=${frame.ready ? "0" : "-1"}
        @load=${(event: Event) => actions.onFrameLoad(frame.url, event.currentTarget as HTMLIFrameElement)}></iframe>`)}
      ${mode === "watching" ? html`<button class="browser-shield" data-browser-shield aria-label=${t(actions.takeOverAllowed === false ? "err.agentWorking" : "browser.shieldLabel")} title=${t(actions.takeOverAllowed === false ? "err.agentWorking" : "browser.shieldTitle")} @click=${() => (actions.onShieldTap ?? actions.onStageClick)()}></button>` : nothing}
      ${pane.pausing ? html`<div class="browser-pausing" role="status" data-pausing><span class="spinner" aria-hidden="true"></span><span>${t("browser.pausingAgent")}</span></div>` : nothing}
      ${!ready && !pane.moved && !pane.elsewhere && !pane.note ? html`<div class="browser-empty" data-browser-empty><span class="spinner" aria-hidden="true"></span><span>${t("browser.opening")}</span></div>` : nothing}
      ${mode === "watching" && actions.shieldHint && !pane.pausing ? html`<div class="browser-calm" role="status" data-shield-hint><p>${t(actions.takeOverAllowed === false ? "err.agentWorking" : "browser.shieldHint")}</p>${actions.takeOverAllowed !== false ? html`<button class="button primary" data-take-over @click=${() => actions.onStageClick()}>${t("browser.takeOver")}</button>` : nothing}</div>` : nothing}
      ${pane.elsewhere ? html`<div class="browser-calm" role="status" data-pane-elsewhere><p>${t("browser.elsewhere")}</p><button class="button primary" data-use-here @click=${() => actions.onUseHere()}>${t("browser.useHere")}</button></div>`
        : pane.moved ? html`<div class="browser-calm" role="status" data-pane-moved><p>${t("browser.moved")}</p><button class="button primary" data-use-here @click=${() => actions.onUseHere()}>${t("browser.useHere")}</button></div>` : nothing}
      ${pane.note && !pane.moved && !pane.elsewhere ?html`<div class="browser-calm" role="status" data-pane-note><p>${pane.note}</p><button class="button secondary" data-pane-retry ?disabled=${pane.busy} @click=${() => actions.onRetry()}>${t("common.tryAgain")}</button></div>` : nothing}
    </div>
  </section>`;
}
