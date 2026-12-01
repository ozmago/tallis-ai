import { html, nothing } from "lit";
import type { MailSettingsView } from "@tallis/contracts";
import { locale, t } from "./i18n.ts";

// EMAIL SETTINGS (contract 7d), a dialog opened from the rail. It shows the agent's address (or a
// picker when there is none), who may give orders by email, and how to add an address: by a mail
// from it holding a one-time phrase. The phrase is shown only here, while the dialog is open; the
// dialog is left out of session recordings (data-no-record), and closing it drops everything.
// Every text is plain text (Lit escapes it); nothing from the cell is ever HTML.

// Contract 7f, email self-serve: mail is "none" until the agent has an address (a new cell); the dialog then
// shows only the address picker. Absent (an older cell): "on" when the address is set, "none" otherwise.
export const mailState = (view: MailSettingsView): "none" | "on" => view.mail ?? (view.address === null ? "none" : "on");
export const hasNoAddress = (view: MailSettingsView) => mailState(view) === "none";

// A first check while typing; the cell's host has the last word (taken, look-alikes, tombstones).
const HANDLE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){2,31}$/;
const RESERVED = new Set(["postmaster", "abuse", "admin", "root", "support", "security", "noreply", "no-reply", "mailer-daemon",
  "hostmaster", "webmaster", "info", "ops", "tallis"]);

export function handleProblem(handle: string): string | null {
  if (handle === "") return null;
  if (!HANDLE.test(handle)) return t("email.handleRule");
  if (RESERVED.has(handle)) return t("email.reserved");
  return null;
}

export type EmailSettingsPanel = {
  busy: boolean;
  error: string;
  view: MailSettingsView | null;
  editingHandle: boolean;
  handleDraft: string;
  confirmHandle: string | null;     // the handle waiting for "Yes, change it"
  addDraft: string;
};
export const closedEmailSettings = (): EmailSettingsPanel => ({ busy: true, error: "", view: null, editingHandle: false, handleDraft: "", confirmHandle: null, addDraft: "" });

export type EmailSettingsActions = {
  onClose: () => void;
  onEditHandle: (on: boolean) => void;
  onHandleDraft: (text: string) => void;
  onSubmitHandle: () => void;
  onConfirmHandle: () => void;
  onCancelConfirm: () => void;
  onAddDraft: (text: string) => void;
  onAdd: () => void;
  onRemove: (address: string) => void;
  onNotices: (on: boolean, to?: string) => void;
};

const domainOf = (address: string | null) => address ? address.slice(address.lastIndexOf("@") + 1) : null;
const until = (at: string) => new Date(at).toLocaleTimeString(locale() ?? [], { hour: "2-digit", minute: "2-digit" });

function handleSection(panel: EmailSettingsPanel, view: MailSettingsView, a: EmailSettingsActions) {
  const domain = domainOf(view.address);
  if (view.address && !panel.editingHandle) {
    return html`<p class="email-address" data-agent-address>${view.address}</p>
      <button class="button secondary" type="button" data-change-handle ?disabled=${panel.busy} @click=${() => a.onEditHandle(true)}>${t("email.change")}</button>`;
  }
  const problem = handleProblem(panel.handleDraft);
  if (panel.confirmHandle) {
    return html`<div class="email-confirm" role="alertdialog" aria-labelledby="email-confirm-text" data-confirm-handle>
      <p id="email-confirm-text">${t("email.confirm", `${panel.confirmHandle}@${domain}`, view.address ?? "")}</p>
      <div class="feedback-actions"><button class="button quiet" type="button" data-cancel-handle ?disabled=${panel.busy} @click=${a.onCancelConfirm}>${t("email.keepOld")}</button>
        <button class="button primary" type="button" data-confirm-handle-yes ?disabled=${panel.busy} @click=${a.onConfirmHandle}>${t("email.yesChange")}</button></div></div>`;
  }
  return html`<form class="email-form" data-handle-form @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onSubmitHandle(); }}>
      <label>${view.address ? t("email.newName") : t("email.chooseAddress")}
        <span class="email-handle"><input data-handle-input autocomplete="off" autocapitalize="none" spellcheck="false" maxlength="32" .value=${panel.handleDraft} ?disabled=${panel.busy}
          @input=${(event: Event) => a.onHandleDraft((event.currentTarget as HTMLInputElement).value)}>${domain ? html`<span class="email-domain">@${domain}</span>` : nothing}</span></label>
      <p class="form-help" data-handle-check aria-live="polite">${problem ?? (panel.handleDraft ? t("email.looksGood") : t("email.handleHelp"))}</p>
      <div class="feedback-actions">${view.address ? html`<button class="button quiet" type="button" ?disabled=${panel.busy} @click=${() => a.onEditHandle(false)}>${t("common.cancel")}</button>` : nothing}
        <button class="button primary" type="submit" data-choose-handle ?disabled=${panel.busy || !panel.handleDraft || problem !== null}>${t("email.choose")}</button></div></form>`;
}

// "Email me when Tallis needs me": one switch, and which of the proven addresses gets the mails when there
// is more than one. The mails carry fixed words and a link only; the cell decides when (lanes/notices.md).
function noticesSection(panel: EmailSettingsPanel, view: MailSettingsView, a: EmailSettingsActions) {
  const notices = view.notices;
  if (!notices) return nothing;
  const to = notices.to;
  return html`<h3>${t("email.notices.title")}</h3>
    <label class="email-switch"><input type="checkbox" role="switch" data-notices-switch .checked=${notices.on && to !== null}
      ?disabled=${panel.busy || to === null} @change=${(event: Event) => a.onNotices((event.currentTarget as HTMLInputElement).checked)}>
      <span>${notices.on ? t("email.on") : t("email.off")}</span></label>
    ${to === null
      ? html`<p class="form-help" data-notices-none>${t("email.notices.none")}</p>`
      : html`<p class="form-help" data-notices-help>${t("email.notices.help")}</p>
        ${view.allowed.length > 1
          ? html`<label class="email-notices-to">${t("email.notices.sendTo")}<select data-notices-to ?disabled=${panel.busy || !notices.on}
              @change=${(event: Event) => a.onNotices(true, (event.currentTarget as HTMLSelectElement).value)}>
              ${view.allowed.map((item) => html`<option value=${item.address} ?selected=${item.address === to}>${item.address}</option>`)}</select></label>`
          : notices.on ? html`<p class="form-help" data-notices-to-one>${t("email.notices.toOne", to)}</p>` : nothing}`}`;
}

export function emailSettingsPanel(panel: EmailSettingsPanel | null, a: EmailSettingsActions, undo: unknown = nothing) {
  if (!panel) return nothing;
  const view = panel.view;
  return html`<div class="feedback-scrim" @click=${(event: Event) => { if (event.target === event.currentTarget) a.onClose(); }}>
    <section class="feedback-card email-card" role="dialog" aria-modal="true" aria-labelledby="email-title" data-email-settings data-no-record
      @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") a.onClose(); }}>
      <div class="mail-card-head"><h2 id="email-title">${t("email.title")}</h2><button class="button quiet" type="button" data-close-email @click=${a.onClose}>${t("common.close")}</button></div>
      ${undo}
      ${panel.busy && !view ? html`<p role="status">${t("email.opening")}</p>` : nothing}
      ${panel.error ? html`<p class="form-error" role="alert" data-email-error>${panel.error}</p>` : nothing}
      ${view && hasNoAddress(view) ? html`
        <div data-first-address>
          <h3>${t("email.address")}</h3>
          ${handleSection(panel, view, a)}
        </div>` : nothing}
      ${view && !hasNoAddress(view) ? html`
        <h3>${t("email.address")}</h3>
        ${handleSection(panel, view, a)}
        <h3>${t("email.whoCan")}</h3>
        ${view.allowed.length === 0
          ? html`<p class="mail-warning" data-no-allowed>${t("email.noAllowed")}</p>`
          : html`<ul class="email-list">${view.allowed.map((item) => html`<li data-allowed=${item.address}><span>${item.address}</span>
              <button class="button quiet danger" type="button" data-remove=${item.address} ?disabled=${panel.busy} @click=${() => a.onRemove(item.address)}>${t("email.remove")}</button></li>`)}</ul>`}
        ${view.pending.map((item) => html`<div class="email-pending" data-pending=${item.address}>
          <p>${t("email.waitingFor")} <strong>${item.address}</strong>. ${t("email.sendFrom")} ${view.address ? html`<strong>${view.address}</strong>` : t("email.addressFirst")} ${t("email.phraseWithin")}</p>
          <code class="email-phrase" data-phrase>${item.phrase}</code>
          <p class="form-help">${t("email.until", until(item.expiresAt))} ${t("email.nothingSent")} <button class="button quiet danger" type="button" data-remove=${item.address} ?disabled=${panel.busy} @click=${() => a.onRemove(item.address)}>${t("common.cancel")}</button></p></div>`)}
        <form class="email-form email-add" data-add-form @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onAdd(); }}>
          <label>${t("email.add")}<input type="email" data-add-input autocomplete="email" placeholder=${t("email.placeholder")} .value=${panel.addDraft} ?disabled=${panel.busy}
            @input=${(event: Event) => a.onAddDraft((event.currentTarget as HTMLInputElement).value)}></label>
          <button class="button secondary" type="submit" data-add ?disabled=${panel.busy || !panel.addDraft.trim()}>${t("email.add")}</button></form>
        ${noticesSection(panel, view, a)}` : nothing}
    </section></div>`;
}
