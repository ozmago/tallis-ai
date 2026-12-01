// make-it-yours item 4: the Share button and the sheet. What the card says comes from share-card.ts alone.
import { html, nothing } from "lit";
import { markSvg, markIcon } from "./look";
import { shareText, type CardInvite, type ShareSheet } from "./share-card";
import { icon } from "./view-common";
import { t } from "./i18n.ts";

export * from "./share-card";

export type ShareActions = { onShare(): void; onClose(): void; onInvite?(on: boolean): void };
// The sheet: the picture as it will be shared, Share (the phone's own sheet, when it takes a picture), Save image, Close.
// invite (share-invite): the customer's invite goes in the text the phone shares, while they have one and leave it on.
export function shareSheet(sheet: ShareSheet, canShareFile: boolean, a: ShareActions, invite: CardInvite | null = null) {
  const card = sheet.card;
  return html`<div class="share-sheet-scrim" @click=${(event: Event) => { if (event.target === event.currentTarget) a.onClose(); }}>
    <section class="share-sheet" role="dialog" aria-modal="true" aria-label=${t("share.share")} data-share-sheet>
      <div class="share-preview" data-share-lines=${card.lines.join("|")}>${sheet.url
        ? html`<img src=${sheet.url} alt=${shareText(card)} data-share-image>`
        : html`<div class="share-drawing">${card.defaultMark ? markIcon(null, "") : html`<span class="tallis-mark with-look">${markSvg({ id: "", path: card.markPath })}</span>`}</div>`}</div>
      <p class="share-note">${t("share.note")}</p>
      ${invite?.url && canShareFile ? html`<label class="share-proof-toggle"><input type="checkbox" data-card-invite-toggle .checked=${invite.on} @change=${(e: Event) => a.onInvite?.((e.target as HTMLInputElement).checked)}><span>${invite.on ? t("share.inviteWith") : t("share.inviteAdd")}</span></label>` : nothing}
      <div class="share-actions">
        ${canShareFile && sheet.file ? html`<button type="button" class="button primary" data-share-native @click=${() => a.onShare()}>${icon("share-2", 16)}<span>${t("share.share")}</span></button>` : nothing}
        ${sheet.url ? html`<a class="button ${canShareFile ? "secondary" : "primary"}" data-share-save href=${sheet.url} download=${t("share.fileName")}>${icon("download", 16)}<span>${t("share.save")}</span></a>` : nothing}
        <button type="button" class="button quiet" data-share-close @click=${() => a.onClose()}>${t("common.close")}</button>
      </div>
      ${sheet.error ? html`<p class="decision warn" role="alert">${sheet.error}</p>` : nothing}
    </section></div>`;
}

export const shareButton = (onTap: () => void) => html`<button type="button" class="chip share-chip" data-share @click=${onTap}>${icon("share-2", 14)}<span>${t("share.share")}</span></button>`;
