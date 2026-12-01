import { html, nothing } from "lit";
import type { AccountCard } from "./tallis-bridge";
import { icon } from "./view-common";
import { locale, t } from "./i18n.ts";

// google-connect lane: the calendar and files card on the Connections tab, and the words the agent's offer card uses.
// One tap connects (decision 49): Connect goes straight to the provider's consent page and comes back to
// /?account=... One short line says what it means (decision 52). The status comes from the cell, never the chat.

export const ACCOUNT_NAME = () => t("account.name");
export const ACCOUNT_LINE = () => t("account.line");
const STATUS_WORD = { connected: "account.status.connected", disconnected: "account.status.disconnected", "reconnect-needed": "account.status.reconnectNeeded", connecting: "account.status.connecting" } as const satisfies Record<AccountCard["status"], Parameters<typeof t>[0]>;
const BACK_LINE = { connected: "account.back.connected", cancelled: "account.back.cancelled", failed: "account.back.failed", expired: "account.back.expired" } as const;

export type AccountPanel = { card: AccountCard | null; busy: boolean; error: string | null; back: string | null };
export const newAccountPanel = (back: string | null = null): AccountPanel => ({ card: null, busy: false, error: null, back });
export const accountBackValue = (value: string | null) => (value && Object.hasOwn(BACK_LINE, value) ? value : null);
export type AccountActions = { onConnect: () => void; onDisconnect: () => void; onCancel: () => void };

const checked = (at: string | null) => {
  const when = at ? Date.parse(at) : NaN;
  if (!Number.isFinite(when)) return "";
  const minutes = Math.max(0, Math.round((Date.now() - when) / 60_000));
  return minutes < 1 ? t("account.checkedNow") : minutes < 60 ? t("account.checkedMinutes", minutes) : minutes < 48 * 60 ? t("account.checkedHours", Math.round(minutes / 60)) : t("account.checkedOn", new Date(when).toLocaleDateString(locale() ?? []));
};

// Shown while the cell can connect, or while something is connected (it can always be disconnected).
export function accountCardView(panel: AccountPanel, a: AccountActions) {
  const card = panel.card;
  if (!card || (!card.canConnect && card.status === "disconnected")) return nothing;
  const b = (label: string, attr: string, run: () => void, kind: string) =>
    html`<button class="button ${kind}" type="button" data-account-action=${attr} ?disabled=${panel.busy} @click=${run}>${panel.busy && attr !== "disconnect" ? t("account.opening") : label}</button>`;
  const actions = card.status === "connected" ? b(t("account.disconnect"), "disconnect", a.onDisconnect, "quiet danger")
    : card.status === "reconnect-needed" ? html`${b(t("account.disconnect"), "disconnect", a.onDisconnect, "quiet danger")}${b(t("account.reconnect"), "connect", a.onConnect, "primary")}`
    : card.status === "connecting" ? html`${b(t("account.cancel"), "cancel", a.onCancel, "quiet")}${b(t("account.continue"), "connect", a.onConnect, "primary")}`
    : b(t("account.connect"), "connect", a.onConnect, "primary");
  const back = panel.back && Object.hasOwn(BACK_LINE, panel.back) ? t(BACK_LINE[panel.back as keyof typeof BACK_LINE]) : "";
  return html`<article class="connection-card status-${card.status}" data-account-card data-status=${card.status}>
    <div class="connection-heading"><span class="service-icon">${icon("calendar", 21)}</span>
      <div><h2>${ACCOUNT_NAME()}</h2><span class="status-badge ${card.status === "connected" ? "connected" : card.status}" data-status-word>${t(STATUS_WORD[card.status])}</span></div></div>
    ${card.account ? html`<p class="account-label" data-account-email>${card.account}</p>` : nothing}
    <p class="explanation">${ACCOUNT_LINE()}</p>
    ${card.message ? html`<p class="explanation" data-account-message>${card.message}</p>` : back && card.status !== "connected" ? html`<p class="explanation" data-account-back>${back}</p>` : nothing}
    ${panel.error ? html`<p class="form-error" role="alert" data-account-error>${panel.error}</p>` : nothing}
    <div class="card-foot"><span>${card.status === "connected" || card.status === "reconnect-needed" ? checked(card.checkedAt) : ""}</span><div class="inline-actions">${actions}</div></div>
  </article>`;
}
