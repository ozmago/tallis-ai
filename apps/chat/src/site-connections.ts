import { html, nothing } from "lit";
import type { AccessSite, AccessView, ConnectionsView, ResearchSite, SiteCard, SiteService } from "./tallis-bridge";
import type { LoadState } from "./types";
import { icon, loadMessage, refreshButton } from "./view-common";
import { locale, t } from "./i18n.ts";
type Key = Parameters<typeof t>[0];

// CONNECTIONS (connections lane, decision 21; the 2026-09-09 connections rule): one card per platform, named by
// platform, WordPress (the site's content password) and WooCommerce (the store's read key). Each card shows its
// status word, what Tallis reads with it, the site and account, the last check, and one action per status. The
// status comes from the cell's own checks, never from the chat. Connecting goes to the site's own approval page and
// comes back to /?shop=...; WooCommerce has a by-hand fallback (password fields, left out of session recordings).
// Nothing from the cell is HTML.

export const PLATFORM: Record<SiteService, string> = { wordpress: "WordPress", woocommerce: "WooCommerce" };
const READS: Record<SiteService, Key> = { wordpress: "sites.reads.wordpress", woocommerce: "sites.reads.woocommerce" };
const STATUS_WORD: Record<SiteCard["status"], Key> = {
  connected: "sites.status.connected", disconnected: "sites.status.disconnected", "reconnect-needed": "sites.status.reconnect", connecting: "sites.status.connecting",
  restricted: "sites.status.restricted", "unable-to-check": "sites.status.unable",
};
const HELP: Record<SiteService, Key> = { wordpress: "sites.help.wordpress", woocommerce: "sites.help.woocommerce" };

// The panel's own state: which card's connect form is open, the address typed, the fallback form, one action at a
// time, and what to revoke after a disconnect. Held while the tab is open.
export type ConnectionsPanel = {
  form: SiteService | null;
  address: string;
  manual: boolean;
  busy: SiteService | null;
  error: { service: SiteService | null; text: string } | null;
  revoke: { service: SiteService; lines: string[]; note: string | null } | null;
  back: string | null;              // how the approval page came back (?shop=...)
};
export const newConnectionsPanel = (back: string | null = null): ConnectionsPanel => ({ form: null, address: "", manual: false, busy: null, error: null, revoke: null, back });

export type ConnectionsActions = {
  onRetry: () => void;
  onOpenForm: (service: SiteService | null) => void;
  onAddress: (text: string) => void;
  onConnect: (service: SiteService) => void;
  onManual: (on: boolean) => void;
  onManualSubmit: (form: HTMLFormElement) => void;
  onDisconnect: (service: SiteService) => void;
  onCancel: (service: SiteService) => void;
  onCheck: (service: SiteService) => void;
};

const host = (address: string | null) => { try { return address ? new URL(address).host : ""; } catch { return address ?? ""; } };
const checked = (at: string | null) => {
  const ms = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) return null;
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  return minutes < 1 ? t("sites.checkedNow") : minutes < 60 ? t("sites.checkedMin", minutes) : minutes < 48 * 60 ? t("sites.checkedHours", Math.round(minutes / 60)) : t("sites.checkedOn", new Date(ms).toLocaleDateString(locale()));
};
// The address the site's other card already uses: one site per Tallis, so a second card connects the same one.
const siteAddress = (view: ConnectionsView, service: SiteService) => view.cards.find((c) => c.service !== service && c.address && c.status !== "disconnected")?.address ?? null;

function manualForm(panel: ConnectionsPanel, a: ConnectionsActions, address: string) {
  const busy = panel.busy !== null;
  return html`<form class="email-form shop-manual" data-shop-manual autocomplete="off" data-no-record @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onManualSubmit(event.currentTarget as HTMLFormElement); }}>
    <p class="form-help">${t("sites.manual.help")}</p>
    <ol class="shop-steps">
      <li>${t("sites.manual.step1")}</li>
      <li>${t("sites.manual.step2")}</li>
      <li>${t("sites.manual.step3")}</li>
    </ol>
    <label>${t("sites.manual.address")}<input name="address" data-manual-address inputmode="url" autocapitalize="none" spellcheck="false" .value=${address} ?disabled=${busy}></label>
    <label>${t("sites.manual.key")}<input name="consumerKey" type="password" data-manual-key autocomplete="off" spellcheck="false" ?disabled=${busy}></label>
    <label>${t("sites.manual.secret")}<input name="consumerSecret" type="password" data-manual-secret autocomplete="off" spellcheck="false" ?disabled=${busy}></label>
    <div class="feedback-actions"><button class="button quiet" type="button" ?disabled=${busy} @click=${() => a.onManual(false)}>${t("sites.back")}</button>
      <button class="button primary" type="submit" data-manual-connect ?disabled=${busy}>${t("sites.connect")}</button></div>
  </form>`;
}

function connectForm(view: ConnectionsView, card: SiteCard, panel: ConnectionsPanel, a: ConnectionsActions) {
  const fixed = siteAddress(view, card.service) ?? card.address;
  const address = fixed ?? panel.address;
  const busy = panel.busy !== null;
  if (panel.manual && card.service === "woocommerce") return manualForm(panel, a, address);
  return html`<form class="email-form" data-connect-form=${card.service} @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onConnect(card.service); }}>
    ${fixed
      ? html`<p class="form-help" data-connect-address>${t("sites.yourSite")} <strong>${host(fixed)}</strong>. ${t("sites.oneSite")}</p>`
      : html`<label>${t("sites.addressLabel")}<input data-site-address inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" placeholder="https://" .value=${panel.address} ?disabled=${busy}
          @input=${(event: Event) => a.onAddress((event.currentTarget as HTMLInputElement).value)}></label>`}
    <p class="form-help">${t(HELP[card.service])}</p>
    <div class="feedback-actions">
      ${card.service === "woocommerce" ? html`<button class="button quiet" type="button" data-shop-manual-open ?disabled=${busy} @click=${() => a.onManual(true)}>${t("sites.byHand")}</button>` : nothing}
      <button class="button quiet" type="button" ?disabled=${busy} @click=${() => a.onOpenForm(null)}>${t("common.cancel")}</button>
      <button class="button primary" type="submit" data-connect-go ?disabled=${busy || !address.trim()}>${t("sites.connectPlatform", PLATFORM[card.service])}</button></div>
  </form>`;
}

function actions(card: SiteCard, panel: ConnectionsPanel, a: ConnectionsActions) {
  const busy = panel.busy !== null;
  const b = (label: string, attr: string, run: () => void, kind = "secondary") =>
    html`<button class="button ${kind}" type="button" data-card-action=${attr} ?disabled=${busy} @click=${run}>${panel.busy === card.service && attr !== "disconnect" ? t("sites.working") : label}</button>`;
  switch (card.status) {
    case "connected": return b(t("sites.disconnect"), "disconnect", () => a.onDisconnect(card.service), "quiet danger");
    case "disconnected": return b(t("sites.connectPlatform", PLATFORM[card.service]), "connect", () => a.onOpenForm(card.service), "primary");
    case "reconnect-needed": return html`${b(t("sites.disconnect"), "disconnect", () => a.onDisconnect(card.service), "quiet danger")}${b(t("sites.reconnect"), "reconnect", () => a.onOpenForm(card.service), "primary")}`;
    case "connecting": return html`${b(t("common.cancel"), "cancel", () => a.onCancel(card.service), "quiet")}${b(t("sites.continue"), "continue", () => a.onConnect(card.service), "primary")}`;
    case "unable-to-check": return html`${b(t("sites.disconnect"), "disconnect", () => a.onDisconnect(card.service), "quiet danger")}${b(t("sites.retry"), "retry", () => a.onCheck(card.service))}`;
    case "restricted": return nothing;
  }
}

function siteCard(view: ConnectionsView, card: SiteCard, panel: ConnectionsPanel, a: ConnectionsActions) {
  const on = card.status !== "disconnected" && card.status !== "connecting";
  const when = on ? checked(card.checkedAt) : null;
  const error = panel.error && panel.error.service === card.service ? panel.error.text : "";
  return html`<article class="connection-card status-${card.status}" data-site-card=${card.service} data-status=${card.status}>
    <div class="connection-heading"><span class="service-icon">${icon(card.service === "woocommerce" ? "store" : "globe", 21)}</span>
      <div><h2>${PLATFORM[card.service]}</h2><span class="status-badge ${card.status}" data-status-word>${t(STATUS_WORD[card.status])}</span></div></div>
    <p class="account-label">${on && card.address ? html`${host(card.address)}${card.account ? html` <span class="explanation">${t("sites.asAccount", card.account)}</span>` : nothing}` : card.status === "connecting" ? t("sites.waitingApproval") : t("sites.notConnected")}</p>
    <p class="explanation">${t(READS[card.service])} ${t("sites.readOnly")}</p>
    ${card.byOperator ? html`<p class="explanation" data-by-operator>${t("sites.byOperator")}</p>` : nothing}
    ${card.message ? html`<p class="explanation" data-card-message>${card.message}</p>` : nothing}
    ${error ? html`<p class="form-error" role="alert" data-card-error>${error}</p>` : nothing}
    ${panel.revoke?.service === card.service ? html`<div data-shop-revoke><p class="shop-status">${card.service === "woocommerce" ? t("sites.revokedKey") : t("sites.revokedPassword")}</p><ul class="shop-steps">${panel.revoke.lines.map((line) => html`<li>${line}</li>`)}</ul>${panel.revoke.note ? html`<p class="form-help" data-shop-revoke-note>${panel.revoke.note}</p>` : nothing}</div>` : nothing}
    ${panel.form === card.service ? connectForm(view, card, panel, a) : html`<div class="card-foot"><span>${when ?? ""}</span><div class="inline-actions">${actions(card, panel, a)}</div></div>`}
  </article>`;
}

// ------------------------------------------------------------------ What Tallis can use (access lane, decision 23)
// The tab's other rows: each site where Tallis's browser is signed in as the customer, and Email. Remove on a
// browser site asks once ("You will need to sign in to <site> again"); the cell refuses while the browser is in use.
export type AccessPanel = { view: AccessView | null; busy: string | null; error: { site: string; text: string } | null };
export const newAccessPanel = (): AccessPanel => ({ view: null, busy: null, error: null });
export type AccessActions = { onSignOut: (site: string) => void; onEmailSettings: () => void; onForget: (site: string) => void };

const SITE_STATUS: Record<AccessSite["status"], Key> = { "signed-in": "sites.site.signedIn", kept: "sites.site.kept", "signed-out": "sites.site.signedOut", warning: "sites.site.warning", "no-sign-in": "sites.site.noSignIn" };
// What each status means, in the customer's words, one short line (plain-ui, decision 52). No promise the broker's
// policy may not keep (review A6); every action it took is listed under it.
const SITE_MEANS: Record<AccessSite["status"], Key> = {
  "signed-in": "sites.means.signedIn",
  kept: "sites.means.kept",
  "signed-out": "sites.means.signedOut",
  warning: "sites.means.warning",
  "no-sign-in": "sites.means.noSignIn",
};
const ALLOWED_HOW: Record<NonNullable<AccessSite["allowed"]>["how"], Key> = { card: "sites.how.card", pasted: "sites.how.pasted", "in-use": "sites.how.inUse" };
const ACTION_WORD: Record<string, Key> = { "linkedin.connect": "sites.action.connect", "linkedin.connect_note": "sites.action.connectNote", "linkedin.message": "sites.action.message", "web.other": "sites.action.other", "web.upload": "sites.action.upload", "mcp.tool": "sites.action.connectedApp" };
const STATE_WORD: Record<string, Key> = { done: "sites.state.done", not_done: "sites.state.notDone", unknown: "sites.state.unknown", reconciled: "sites.state.reconciled" };
const when = (at: string | null) => { const ms = at ? Date.parse(at) : NaN; return Number.isFinite(ms) ? new Date(ms).toLocaleString(locale() ?? [], { dateStyle: "medium", timeStyle: "short" }) : ""; };

function siteRow(row: AccessSite, panel: AccessPanel, a: AccessActions) {
  const busy = panel.busy !== null;
  const error = panel.error?.site === row.site ? panel.error.text : "";
  return html`<article class="connection-card status-${row.status}" data-access-site=${row.site} data-status=${row.status}>
    <div class="connection-heading"><span class="service-icon">${icon("globe", 21)}</span>
      <div><h2>${row.site}</h2><span class="status-badge ${row.status === "signed-in" || row.status === "kept" ? "connected" : row.status === "warning" ? "restricted" : "unable-to-check"}" data-status-word>${t(SITE_STATUS[row.status])}</span></div></div>
    <p class="explanation">${row.status === "signed-out" && row.removedAt ? t("sites.signedOutRemoved") : t(SITE_MEANS[row.status])}</p>
    <p class="explanation" data-access-visits>${row.visits ? t("sites.visits", row.visits, row.lastVisitAt ? when(row.lastVisitAt) : "") : t("sites.notOpened")}${row.allowed ? ` ${t("sites.allowed", row.allowed.at ? when(row.allowed.at) : "", t(ALLOWED_HOW[row.allowed.how]))}` : ""}</p>
    ${row.actions.length ? html`<ul class="shop-steps" data-access-actions>${row.actions.map((x) => html`<li>${x.agent ? html`<span data-access-agent>${x.agent}</span>: ` : nothing}${t(ACTION_WORD[x.kind] ?? "sites.action.unknown")}, ${STATE_WORD[x.state] ? t(STATE_WORD[x.state]!) : x.state}${x.at ? html`, ${when(x.at)}` : nothing}</li>`)}</ul>` : nothing}
    ${error ? html`<p class="form-error" role="alert" data-access-error>${error}</p>` : nothing}
    <div class="card-foot"><span>${row.checkedAt ? t("sites.checkedAt", when(row.checkedAt)) : ""}</span><div class="inline-actions"><button class="button quiet danger" type="button" data-access-sign-out ?disabled=${busy} @click=${() => a.onSignOut(row.site)}>${panel.busy === row.site ? t("sites.removing") : t("sites.remove")}</button></div></div>
  </article>`;
}

function researchRow(row: ResearchSite, panel: AccessPanel, a: AccessActions) {
  const error = panel.error?.site === row.site ? panel.error.text : "";
  return html`<li class="research-row" data-research-site=${row.site}><span><strong>${row.site}</strong> <span class="explanation">${t("sites.pagesRead", row.pages, when(row.lastAt))}</span></span>
    <button class="button quiet small" type="button" data-research-forget ?disabled=${panel.busy !== null} @click=${() => a.onForget(row.site)}>${t("sites.forget")}</button>
    ${error ? html`<span class="form-error" role="alert">${error}</span>` : nothing}</li>`;
}

function emailRow(email: NonNullable<AccessView["email"]>, a: AccessActions) {
  return html`<article class="connection-card status-connected" data-access-email>
    <div class="connection-heading"><span class="service-icon">${icon("mail", 21)}</span><div><h2>${t("sites.email")}</h2><span class="status-badge connected">${t("sites.on")}</span></div></div>
    <p class="account-label">${email.address}</p>
    <p class="explanation">${email.allowed.length ? t("sites.takesFrom", email.allowed.join(", ")) : t("sites.takesNone")} ${t("sites.repliesYou")}</p>
    <div class="card-foot"><span></span><div class="inline-actions"><button class="button quiet" type="button" data-access-email-settings @click=${a.onEmailSettings}>${t("sites.emailSettings")}</button></div></div>
  </article>`;
}

// top: the calendar and files card (google-connect lane), shown first and also while the list is empty.
// ui-simplify U5: `embedded` in Settings > Connected sites: no page of its own (the section names it).
export function connectionsTab(load: LoadState<ConnectionsView | null>, panel: ConnectionsPanel, a: ConnectionsActions, access: AccessPanel, aa: AccessActions, top: unknown = nothing, embedded = false) {
  const view = load.data;
  const sites = access.view?.sites ?? [];
  const email = access.view?.email ?? null;
  const cards = view?.cards ?? [];
  // A refresh keeps the rows on screen (no spinner in their place); only a first load shows one.
  const message = view && load.phase === "loading" ? null : loadMessage(load, t("sites.empty"), a.onRetry);
  const research = access.view?.research ?? [];
  return html`<section class=${embedded ? "connections-embedded" : "management-view"} data-connections data-no-record>${embedded ? html`<div class="connections-tools">${refreshButton(a.onRetry)}</div>` : html`<header class="view-header"><div><h1>${t("sites.title")}</h1></div>${refreshButton(a.onRetry)}</header>`}
    ${panel.back === "cancelled" ? html`<p class="form-help" data-connect-back>${t("sites.cancelled")}</p>` : nothing}
    ${panel.error && panel.error.service === null ? html`<p class="form-error" role="alert" data-connections-error>${panel.error.text}</p>` : nothing}
    ${top === nothing ? nothing : html`<div class="connection-grid account-row" data-account-row>${top}</div>`}
    ${message ?? html`${sites.length ? html`<h2 class="access-group" data-access-group="worked">${t("sites.worked")}</h2>` : nothing}
      <div class="connection-grid">${sites.map((row) => siteRow(row, access, aa))}${email ? emailRow(email, aa) : nothing}${view ? cards.map((card) => siteCard(view, card, panel, a)) : nothing}</div>
      ${research.length ? html`<h2 class="access-group" data-access-group="research">${t("sites.research")}</h2><ul class="research-list">${research.map((row) => researchRow(row, access, aa))}</ul>` : nothing}
      <p class="explanation access-closing" data-access-closing>${t("sites.closing")}</p>`}
  </section>`;
}
