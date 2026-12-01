// Telegram (lane telegram): Settings has one row. Link is a plain link to the bot with a one-time code (minted when the
// row loads, so one tap opens Telegram on a phone); Telegram links the chat on Start. Linked shows Unlink. A cell with
// no bot set up shows no row.
import { html, nothing } from "lit";
import type { TelegramCode, TelegramView } from "./tallis-bridge";
import { t } from "./i18n.ts";

export type TelegramPanel = { view: TelegramView | null; notSetUp: boolean; code: TelegramCode | null; busy: boolean; error: string };
export const newTelegramPanel = (): TelegramPanel => ({ view: null, notSetUp: false, code: null, busy: false, error: "" });
export const codeFresh = (code: TelegramCode | null, now = Date.now()) => code !== null && Date.parse(code.expiresAt) - 30_000 > now;

export type TelegramActions = { newCode(): void; unlink(): void; retry(): void };

export function telegramSection(panel: TelegramPanel, a: TelegramActions) {
  if (panel.notSetUp) return nothing;
  const view = panel.view;
  const body = view === null && !panel.error ? html`<p class="muted">${t("telegram.loading")}</p>`
    : view === null ? nothing
    : view.linked ? html`<p data-telegram-linked>${t("telegram.linked")}</p>
        <button type="button" class="button quiet small" data-telegram-unlink ?disabled=${panel.busy} @click=${() => a.unlink()}>${t("telegram.unlink")}</button>`
    : html`<p class="muted">${t("telegram.line")}</p>
        ${panel.code ? html`<a class="button secondary" data-telegram-link href=${panel.code.link} target="_blank" rel="noopener"
            @click=${(event: Event) => { if (!codeFresh(panel.code)) { event.preventDefault(); a.newCode(); } }}>${t("telegram.link")}</a>`
          : html`<button type="button" class="button secondary" data-telegram-link ?disabled=${panel.busy} @click=${() => a.newCode()}>${t("telegram.link")}</button>`}`;
  return html`<section class="data-section" aria-labelledby="telegram-title" data-telegram>
    <h2 id="telegram-title">Telegram</h2>
    ${body}
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error} <button type="button" class="button quiet small" @click=${() => a.retry()}>${t("common.tryAgain")}</button></p>` : nothing}
  </section>`;
}
