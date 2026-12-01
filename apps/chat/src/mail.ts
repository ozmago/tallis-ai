import { html, nothing } from "lit";
import type { ChatRow, MailKind } from "./types";
import type { MailViewShown } from "./tallis-bridge";
import { safeHref, trimUrl } from "./markdown";
import { locale, t } from "./i18n.ts";

// MAIL IN THE CHAT (contract 7c). A mail that is not an instruction is one compact row: the sender,
// the subject as the cell masked it, and what kind of mail it is in plain words. Open fetches the mail
// itself (GET /mail/:mailId) into a dialog; closing it drops the text, so a code does not stay in the
// page. The mail's text is shown as plain text, never as HTML and never as Markdown: a link is made
// only for an absolute https URL with no user or password, and it shows that URL in full, exactly as
// the browser will open it (Jev 0.85). Everything else, http: and javascript: included, stays text.
// The kind's words from the catalogs (i18n.ts), at render time; "Mail" for a kind this page does not know.
const KINDS = new Set(["data", "unverified", "signin", "forwarding_request"]);
export const mailKindText = (kind: string): string => KINDS.has(kind) ? t(`mail.kind.${kind as MailKind}`) : t("mail.mail");
const viewKindText = (kind: string): string => kind === "instruction" ? t("mail.kind.instruction") : mailKindText(kind);
// Beyond this the rest of a very long mail is not shown (the panel stays quick).
export const MAX_MAIL_TEXT = 100_000;
const HTTPS = /https:\/\/[^\s<>"'`]{1,2000}/gi;

export function mailText(text: string): unknown[] {
  const out: unknown[] = [];
  let last = 0;
  for (const match of text.matchAll(HTTPS)) {
    const at = match.index ?? 0;
    if (at < last) continue;
    const raw = trimUrl(match[0]);
    const href = safeHref(raw);
    if (!href) continue;
    if (at > last) out.push(text.slice(last, at));
    out.push(html`<a href=${href} target="_blank" rel="noopener noreferrer nofollow" referrerpolicy="no-referrer">${href}</a>`);
    last = at + raw.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const time = (at: string) => new Date(at).toLocaleTimeString(locale() ?? [], { hour: "2-digit", minute: "2-digit" });

export function mailRow(item: Extract<ChatRow, { kind: "mail" }>, onOpen: (mailId: string) => void) {
  return html`<article class="mail-row ${item.mailKind}" data-mail=${item.mailId}>
    <div class="mail-copy"><span class="mail-line">${t("mail.from", item.from, item.subject)}</span><span class="mail-kind" data-mail-kind=${item.mailKind}>${mailKindText(item.mailKind)}</span></div>
    <button type="button" class="chip" data-open-mail=${item.mailId} @click=${() => onOpen(item.mailId)}>${t("mail.open")}</button><time>${time(item.at)}</time>
  </article>`;
}

export type MailPanel = { mailId: string; busy: boolean; error: string; view: MailViewShown | null };

export function mailPanel(panel: MailPanel | null, onClose: () => void) {
  if (!panel) return nothing;
  const view = panel.view;
  const text = view ? view.text.slice(0, MAX_MAIL_TEXT) : "";
  return html`<div class="feedback-scrim" @click=${(event: Event) => { if (event.target === event.currentTarget) onClose(); }}>
    <section class="feedback-card mail-card" role="dialog" aria-modal="true" aria-labelledby="mail-title" data-mail-panel=${panel.mailId} data-no-record
      @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") onClose(); }}>
      <div class="mail-card-head"><h2 id="mail-title">${view ? view.subject || t("mail.noSubject") : t("mail.mail")}</h2><button class="button quiet" type="button" data-close-mail @click=${onClose}>${t("common.close")}</button></div>
      ${panel.busy ? html`<p role="status">${t("mail.opening")}</p>` : nothing}
      ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
      ${view ? html`<dl class="mail-meta"><dt>${t("mail.fromLabel")}</dt><dd>${view.from}</dd><dt>${t("mail.toLabel")}</dt><dd>${view.to.join(", ")}</dd>
        ${view.cc.length ? html`<dt>${t("mail.ccLabel")}</dt><dd>${view.cc.join(", ")}</dd>` : nothing}
        <dt>${t("mail.dateLabel")}</dt><dd>${Number.isNaN(Date.parse(view.date)) ? view.date : new Date(view.date).toLocaleString(locale())}</dd>
        <dt>${t("mail.kindLabel")}</dt><dd>${viewKindText(view.kind)}</dd></dl>
        <p class="mail-warning">${t("mail.private")}</p>
        <div class="mail-text" data-mail-text>${mailText(text)}</div>
        ${view.text.length > MAX_MAIL_TEXT ? html`<p class="mail-warning">${t("mail.rest")}</p>` : nothing}` : nothing}
    </section></div>`;
}
