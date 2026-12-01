import { html, nothing } from "lit";
import type { Connection, LoadState } from "./types";
import { icon, loadMessage, refreshButton, relativeTime } from "./view-common";
import { locale, t } from "./i18n.ts";
type Key = Parameters<typeof t>[0];

const STATUS_KEY: Record<string, Key> = { connected: "conn.status.connected", disconnected: "conn.status.disconnected", "reconnect-needed": "conn.status.reconnect", connecting: "conn.status.connecting", restricted: "conn.status.restricted", "unable-to-check": "conn.status.unable", unavailable: "conn.status.unavailable" };
const STATUS_LABEL = (status: string) => (STATUS_KEY[status] ? t(STATUS_KEY[status]!) : undefined);
const SERVICE_LABEL: Record<string, string> = { gmail: "Gmail", calendar: "Google Calendar", linkedin: "LinkedIn", meta: "Meta", facebook: "Facebook", instagram: "Instagram" };

// A browser lane (LinkedIn in round one) reports the account it saw the customer sign in as, pending
// the customer's own confirmation for a bounded window (ADR 129 rule 2). Nothing is connected until
// "Use this account" is tapped; the row carries only the account's public path and display name.
export type ObservedAccount = { accountId: string; label: string; at?: number };
export type LaneRow = Connection & { observed?: ObservedAccount | null; confirmUntil?: number | null };

// The connector's typed reasons, in the customer's words. A reason the chat has never seen is not
// printed as a token; a sentence written by the edge or the mock is shown as it came.
const TYPED_REASON = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const REASON_TEXT: Record<string, (service: string) => string> = {
  "confirm-account": () => t("conn.reason.confirmAccount"),
  "wrong-account": () => t("conn.reason.wrongAccount"),
  "flow-expired": () => t("conn.reason.flowExpired"),
  "handoff-unavailable": () => t("conn.reason.handoffUnavailable"),
  "authorization-cancelled": () => t("conn.reason.authCancelled"),
  "authorization-unavailable": () => t("conn.reason.authUnavailable"),
  "authorization-changed": () => t("conn.reason.authChanged"),
  "restriction-clearance-required": (service) => t("conn.reason.restriction", service),
  "session-revoked": () => t("conn.reason.sessionRevoked"),
  "superseded-authorization": () => t("conn.reason.supersededAuth"),
  "superseded-refresh": () => t("conn.reason.supersededRefresh"),
  "related-grant-revoked": () => t("conn.reason.relatedRevoked"),
  "health-stale": () => t("conn.reason.healthStale"),
  "health-unconfirmed": () => t("conn.reason.noAnswer"),
  "check-outcome-unknown": () => t("conn.reason.noAnswer"),
  "check-in-progress": () => t("conn.reason.checkRunning"),
  "invalid-health-evidence": () => t("conn.reason.invalidEvidence"),
  "missing-permissions": () => t("conn.reason.missingPermissions"),
  "select-authorized-assets": () => t("conn.reason.selectAssets"),
  "provider-not-ready": () => t("conn.reason.notReady"),
};
export function reasonText(reason: string | null | undefined, service?: string): string | null {
  if (!reason) return null;
  if (!TYPED_REASON.test(reason)) return reason;
  return (REASON_TEXT[reason] ?? (() => t("conn.reason.other")))(service ?? t("conn.theService"));
}
export function confirmWindowText(confirmUntil: number | null | undefined, now = Date.now()): string {
  if (typeof confirmUntil !== "number") return t("conn.confirm");
  const minutes = Math.ceil((confirmUntil - now) / 60_000);
  return minutes <= 1 ? t("conn.confirmMinute") : t("conn.confirmMinutes", minutes);
}
const windowClosed = (confirmUntil: number | null | undefined) => typeof confirmUntil === "number" && confirmUntil <= Date.now();

function observation(row: LaneRow, pending: string | null, act: (row: Connection, action: string) => void) {
  const observed = row.observed;
  if (!observed || row.status !== "connecting") return nothing;
  const busy = pending === row.id;
  if (windowClosed(row.confirmUntil)) return html`<div class="observation"><p class="account-label">${t("conn.signedInAs", observed.label)}</p><p class="warning-copy">${t("conn.windowClosed")}</p></div>`;
  if (row.account && row.account.id !== observed.accountId) return html`<div class="observation"><p class="account-label">${t("conn.signedInAs", observed.label)}</p><p class="warning-copy">${t("conn.differentAccount", row.account.label)}</p></div>`;
  return html`<div class="observation"><p class="account-label">${t("conn.signedInAs", observed.label)}</p><p class="explanation">${confirmWindowText(row.confirmUntil)}</p><div class="inline-actions"><button class="button primary" ?disabled=${busy} @click=${() => act(row, "confirm")}>${t("conn.useAccount")}</button><button class="button quiet" ?disabled=${busy} @click=${() => act(row, "cancel")}>${t("conn.notThisAccount")}</button></div></div>`;
}
const explanationText = (row: LaneRow) => {
  if (row.observed && row.status === "connecting" && ["confirm-account", "wrong-account"].includes(row.explanation ?? "")) return null;
  return reasonText(row.explanation, SERVICE_LABEL[row.service] ?? row.service);
};
const actionLabel = (row: Connection, action: string) => action === "check" ? t("conn.action.check") : action === "continue" ? t("conn.action.continue")
  : action === "reconnect" ? t("conn.action.reconnect") : action === "cancel" ? t("conn.action.cancel") : action === "disconnect" ? t("conn.action.disconnect")
  : t("conn.action.connect", SERVICE_LABEL[row.service] ?? row.service);
// EVERY ACTION THE ROW CARRIES IS OFFERED WHERE THE CUSTOMER IS LOOKING. A row left part-way through
// a sign-in carries `cancel` and nothing else, and the card used to render no control at all for it:
// the only way out was an HTTP call nobody outside this repository can make, which is exactly how one
// was made on 2026-09-18. The order here is the order they appear; the card shows the ones a customer
// can act on, and the detail panel still shows the same list with the same words.
const CARD_ACTIONS = ["connect", "reconnect", "continue", "check", "cancel", "disconnect"];
const cardActions = (row: Connection) => CARD_ACTIONS.filter((action) => row.actions.includes(action));

function dialogKeydown(event: KeyboardEvent, close: () => void) {
  if (event.key === "Escape") { event.preventDefault(); close(); return; }
  if (event.key !== "Tab") return;
  const dialog = event.currentTarget as HTMLElement;
  const controls = Array.from(dialog.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [href]'));
  if (!controls.length) return;
  const first = controls[0]; const last = controls.at(-1)!;
  if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
  else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
}

// `openWindow` is the connection whose sign-in window is open right now, which only the workspace
// knows. A window still in human control is returned to rather than begun again: beginning a second
// hand-off on a live one is refused by the cell, and the customer's own window is still there.
export function connectionsView(state: LoadState<readonly Connection[]>, selected: string | null, pending: string | null, retry: () => void, select: (id: string | null, trigger?: HTMLElement) => void, act: (row: Connection, action: string) => void, selectAssets: (row: Connection, ids: string[]) => void, openBrowser: (row: Connection, mode: "preview" | "handoff") => void, openWindow: string | null = null) {
  const message = loadMessage(state, t("conn.empty"), retry);
  const rows = state.data as readonly LaneRow[];
  const detail = rows.find((item) => item.id === selected) ?? null;
  const detailExplanation = detail ? explanationText(detail) : null;
  return html`<section class="management-view"><header class="view-header"><div><h1>${t("conn.title")}</h1></div>${refreshButton(retry)}</header>
    ${message ?? html`<div class="connection-grid">${rows.map((row) => html`<article class="connection-card status-${row.status}">
      <div class="connection-heading"><span class="service-icon">${icon(row.service === "linkedin" ? "linkedin" : row.service === "meta" ? "gallery-horizontal-end" : row.service === "gmail" ? "mail" : "calendar-days", 21)}</span><div><h2>${SERVICE_LABEL[row.service] ?? row.service}</h2><span class="status-badge ${row.status}">${STATUS_LABEL(row.status)}</span></div></div>
      ${row.observed && row.status === "connecting" ? observation(row, pending, act) : html`<p class="account-label">${row.account?.label ?? (row.status === "unavailable" ? t("conn.noIntegration") : t("conn.noAccount"))}</p>`}
      ${row.account?.assets.length ? html`<p class="asset-summary">${row.account.assets.filter((asset) => asset.selected).map((asset) => asset.label).join(" · ") || t("conn.noAssets")}</p>` : nothing}
      ${explanationText(row) ? html`<p class="explanation">${explanationText(row)}</p>` : nothing}
      <div class="card-foot"><span>${t("conn.checked", relativeTime(row.checkedAt))}</span><div class="inline-actions"><button class="button quiet" @click=${(event: Event) => select(row.id, event.currentTarget as HTMLElement)}>${t("conn.details")}</button>${openWindow === row.id ? html`<button class="button primary" @click=${() => openBrowser(row, "handoff")}>${t("conn.backToWindow")}</button>` : row.browser?.preview ? html`<button class="button secondary" @click=${() => openBrowser(row, "preview")}>${t("conn.preview")}</button>` : row.browser?.handoff ? html`<button class="button secondary" @click=${() => openBrowser(row, "handoff")}>${t("conn.takeControl")}</button>` : nothing}
        ${cardActions(row).map((action) => html`<button class="button ${action === "disconnect" ? "danger" : "secondary"}" ?disabled=${pending === row.id} @click=${() => act(row, action)}>${actionLabel(row, action)}</button>`)}</div></div>
    </article>`)}</div>`}
    ${detail ? html`<div class="detail-backdrop" @click=${(event: MouseEvent) => { if (event.target === event.currentTarget) select(null); }}><aside class="detail-panel" role="dialog" aria-modal="true" aria-label=${t("conn.detailsLabel")} tabindex="-1" @keydown=${(event: KeyboardEvent) => dialogKeydown(event, () => select(null))}><header><div><h2>${SERVICE_LABEL[detail.service] ?? detail.service}</h2></div><button class="icon-button" aria-label=${t("conn.closeDetails")} @click=${() => select(null)}>${icon("x")}</button></header><dl><dt>${t("conn.dt.status")}</dt><dd><span class="status-badge ${detail.status}">${STATUS_LABEL(detail.status)}</span></dd><dt>${t("conn.dt.account")}</dt><dd>${detail.account?.label ?? t("conn.noVerified")}</dd><dt>${t("conn.dt.permissions")}</dt><dd>${detail.permissions.length ? detail.permissions.join(", ") : t("conn.noneGranted")}</dd>${detail.missingPermissions.length ? html`<dt>${t("conn.dt.missing")}</dt><dd class="warning-copy">${detail.missingPermissions.join(", ")}</dd>` : nothing}<dt>${t("conn.dt.lastCheck")}</dt><dd>${detail.checkedAt ? new Date(detail.checkedAt).toLocaleString(locale()) : t("conn.noCheck")}</dd>${detail.lastKnownStatus && detail.status === "unable-to-check" ? html`<dt>${t("conn.dt.historical")}</dt><dd>${t("conn.notCurrent", STATUS_LABEL(detail.lastKnownStatus) ?? "")}</dd>` : nothing}${detailExplanation ? html`<dt>${t("conn.dt.note")}</dt><dd>${detailExplanation}</dd>` : nothing}</dl>${observation(detail, pending, act)}${detail.account?.assets.length ? html`<fieldset class="asset-picker"><legend>${t("conn.assetsLegend")}</legend>${detail.account.assets.map((asset) => html`<label class=${asset.supported ? "" : "unsupported"}><input type="checkbox" name="asset" value=${asset.id} .checked=${asset.selected} ?disabled=${!asset.supported || pending === detail.id}><span><strong>${asset.label}</strong><small>${asset.type.replaceAll("-", " ")}${asset.supported ? "" : ` · ${t("conn.assetUnavailable")}`}</small></span></label>`)}${detail.actions.includes("select-assets") ? html`<button class="button secondary" ?disabled=${pending === detail.id} @click=${(event: Event) => { const root = (event.currentTarget as HTMLElement).closest(".asset-picker")!; const ids = Array.from(root.querySelectorAll<HTMLInputElement>('input[name="asset"]:checked')).map((input) => input.value); selectAssets(detail, ids); }}>${t("conn.saveAssets")}</button>` : nothing}</fieldset>` : nothing}<div class="detail-actions">${cardActions(detail).map((action) => html`<button class="button ${action === "disconnect" ? "danger" : "secondary"}" ?disabled=${pending === detail.id} @click=${() => act(detail, action)}>${actionLabel(detail, action)}</button>`)}</div></aside></div>` : nothing}
  </section>`;
}
