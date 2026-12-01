import { html, nothing } from "lit";
import type { AppConnection, AppsView } from "./types";
import { icon } from "./view-common";
import { locale, t } from "./i18n.ts";

// mcp-client lane: connected apps. On Where Tallis has been: each app with its status word and one button (Connect,
// Disconnect, Reconnect). Under Settings: Add by address, with one short warning (decision 52). One tap connects
// (decision 49): Connect goes straight to the app's consent page and comes back to /?connector=... The status comes
// from the cell, never the chat.

const STATUS_WORD = { connected: "apps.status.connected", disconnected: "apps.status.disconnected", "reconnect-needed": "apps.status.reconnectNeeded", connecting: "apps.status.connecting" } as const satisfies Record<AppConnection["status"], Parameters<typeof t>[0]>;
const BACK_LINE = { connected: "account.back.connected", cancelled: "account.back.cancelled", failed: "account.back.failed", expired: "account.back.expired" } as const;

export type AppsPanel = { view: AppsView | null; busy: string | null; error: string | null; back: string | null; address: string; addError: string | null };
export const newAppsPanel = (back: string | null = null): AppsPanel => ({ view: null, busy: null, error: null, back, address: "", addError: null });
export const appsBackValue = (value: string | null) => (value && Object.hasOwn(BACK_LINE, value) ? value : null);
export type AppsActions = { onConnect: (serverId: string) => void; onDisconnect: (serverId: string) => void; onCancel: () => void; onAddressInput: (value: string) => void; onAdd: () => void };

const checked = (at: string | null) => {
  const when = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(when)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - when) / 60_000));
  return minutes < 1 ? t("account.checkedNow") : minutes < 60 ? t("account.checkedMinutes", minutes) : minutes < 48 * 60 ? t("account.checkedHours", Math.round(minutes / 60)) : t("account.checkedOn", new Date(when).toLocaleDateString(locale() ?? []));
};

function appCard(app: AppConnection, panel: AppsPanel, a: AppsActions) {
  const busy = panel.busy === app.serverId;
  const b = (label: string, attr: string, run: () => void, kind: string) =>
    html`<button class="button ${kind}" type="button" data-app-action=${attr} ?disabled=${panel.busy !== null} @click=${run}>${busy && attr === "connect" ? t("account.opening") : label}</button>`;
  const actions = app.status === "connected" ? b(t("account.disconnect"), "disconnect", () => a.onDisconnect(app.serverId), "quiet danger")
    : app.status === "reconnect-needed" ? html`${b(t("account.disconnect"), "disconnect", () => a.onDisconnect(app.serverId), "quiet danger")}${b(t("account.reconnect"), "connect", () => a.onConnect(app.serverId), "primary")}`
    : app.status === "connecting" ? html`${b(t("account.cancel"), "cancel", a.onCancel, "quiet")}${b(t("account.continue"), "connect", () => a.onConnect(app.serverId), "primary")}`
    : app.custom ? b(t("account.disconnect"), "disconnect", () => a.onDisconnect(app.serverId), "quiet danger")
    : b(t("account.connect"), "connect", () => a.onConnect(app.serverId), "primary");
  return html`<article class="connection-card status-${app.status}" data-app-card=${app.serverId} data-status=${app.status}>
    <div class="connection-heading"><span class="service-icon">${icon("plug", 21)}</span>
      <div><h2>${app.name}</h2><span class="status-badge ${app.status}" data-status-word>${t(STATUS_WORD[app.status])}</span></div></div>
    ${app.about ? html`<p class="explanation">${app.about}</p>` : nothing}
    ${app.message ? html`<p class="explanation" data-app-message>${app.message}</p>` : nothing}
    <div class="card-foot"><span>${app.status === "connected" || app.status === "reconnect-needed" ? checked(app.checkedAt) : ""}</span><div class="inline-actions">${actions}</div></div>
  </article>`;
}

// Where Tallis has been: one card per app this cell knows (its list and the ones added by address).
export function appsCardsView(panel: AppsPanel, a: AppsActions) {
  const view = panel.view;
  if (!view || (!view.canConnect && !view.apps.some((x) => x.status !== "disconnected"))) return nothing;
  const back = panel.back && Object.hasOwn(BACK_LINE, panel.back) ? t(BACK_LINE[panel.back as keyof typeof BACK_LINE]) : "";
  return html`<div class="apps-cards" data-apps>
    ${back ? html`<p class="explanation" role="status" data-apps-back>${back}</p>` : nothing}
    ${panel.error ? html`<p class="form-error" role="alert" data-apps-error>${panel.error}</p>` : nothing}
    ${view.apps.map((app) => appCard(app, panel, a))}</div>`;
}

// Settings: Add by address (an app's MCP address). The address is checked by the cell; nothing is kept until it connects.
export function appsAddSection(panel: AppsPanel, a: AppsActions) {
  if (!panel.view?.canConnect) return nothing;
  return html`<section class="data-section" aria-labelledby="apps-add-title" data-apps-add>
    <h2 id="apps-add-title">${t("apps.addTitle")}</h2>
    <p class="explanation" data-apps-warning>${t("apps.addWarning")}</p>
    <form class="inline-form" @submit=${(event: Event) => { event.preventDefault(); a.onAdd(); }}>
      <input type="url" inputmode="url" autocomplete="off" spellcheck="false" placeholder="https://" aria-label=${t("apps.address")} data-apps-address
        .value=${panel.address} @input=${(event: Event) => a.onAddressInput((event.target as HTMLInputElement).value)}>
      <button class="button primary" type="submit" data-apps-add-button ?disabled=${panel.busy !== null || !panel.address.trim()}>${panel.busy === "add" ? t("account.opening") : t("apps.add")}</button>
    </form>
    ${panel.addError ? html`<p class="form-error" role="alert" data-apps-add-error>${panel.addError}</p>` : nothing}
  </section>`;
}
