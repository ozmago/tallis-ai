// share-result (parity gap 8): Share opens a choice: the result only (the "Done by my Tallis" card) or the result with
// its steps, a read-only link on the sign-in site. The customer sees the exact page before the link exists; the words
// and order here are the page's own (apps/signin-web/lib/share.ts sharePage). The cell builds and redacts the copy
// (cell/server/share-result.mjs); this file only shows it.
import { html, nothing } from "lit";
import { icon } from "./view-common";
import { locale, t } from "./i18n.ts";

export type ShareCopy = { v: 1; request: string; steps: string[]; result: string[]; doneOn: string };
export type SharePreview = { copy: ShareCopy; proofId: string | null; previewSha: string };
export type ShareLink = { shareId: string; url: string; jobId: string; createdAt: string; opens?: number };

// The same words as the page (apps/signin-web/lib/share.ts, English for now): the preview shows that page as it is.
export const PAGE_TITLE = "What Tallis did";
export const PAGE_HEADS = { asked: "Asked", steps: "Steps", result: "Result" } as const;
export const DONE_BY = "Done by Tallis";
// share-invite: the page's link to the customer's own invite (apps/signin/src/locales/en.ts "share.invite").
export const PAGE_INVITE = "Try Tallis: 30 days free, no card";   // decision 63: a friend's invite is a free link

// The sheet's steps: pick, look at the page, the link.
export type StepsSheet =
  | { step: "choose"; jobId: string; link: ShareLink | null; busy: boolean; error: string }
  // invitesLeft: the customer's free invite links (share-invite; null while asking); invite: theirs goes on the page.
  | { step: "preview"; jobId: string; preview: SharePreview | null; proof: boolean; proofUrl: string | null; request: boolean; invite: boolean; invitesLeft: number | null; busy: boolean; error: string }
  | { step: "link"; jobId: string; link: ShareLink; copied: boolean; busy: boolean; error: string };

export type StepsActions = {
  resultOnly(): void; withSteps(): void; toggleProof(on: boolean): void; toggleRequest(on: boolean): void; toggleInvite(on: boolean): void; create(): void; copy(): void; shareLink(): void;
  revoke(shareId: string): void; back(): void; close(): void;
};

// The page as the link will show it. invite: the customer's invite is on it (share-invite).
export function sharePagePreview(copy: ShareCopy, proofUrl: string | null, showRequest = true, invite = false) {
  return html`<article class="share-page" data-share-page-preview>
    <h3>${PAGE_TITLE}</h3><p class="share-page-day">${copy.doneOn}</p>
    ${showRequest && copy.request ? html`<h4>${PAGE_HEADS.asked}</h4><p class="share-page-request" data-share-request>${copy.request}</p>` : nothing}
    ${copy.steps.length ? html`<h4>${PAGE_HEADS.steps}</h4><ol data-share-steps>${copy.steps.map((s) => html`<li>${s}</li>`)}</ol>` : nothing}
    <h4>${PAGE_HEADS.result}</h4><ul class="share-page-result" data-share-result>${copy.result.map((r) => html`<li>${r}</li>`)}</ul>
    ${proofUrl ? html`<img src=${proofUrl} alt=${t("share.proofAlt")} data-share-proof>` : nothing}
    <footer>${invite ? html`<span>${DONE_BY}</span><span class="share-page-invite" data-share-page-invite>${PAGE_INVITE}</span>` : DONE_BY}</footer>
  </article>`;
}

// share-invite: the invite goes on the page only when the customer has one left and left it on.
export const inviteOn = (sheet: { invite: boolean; invitesLeft: number | null }) => sheet.invite && (sheet.invitesLeft ?? 0) > 0;

function body(sheet: StepsSheet, a: StepsActions, canShare: boolean) {
  if (sheet.step === "choose") {
    return html`<h2 class="share-title">${t("share.sheetTitle")}</h2>
      <div class="share-choice">
        <button type="button" class="share-option" data-share-result-only @click=${() => a.resultOnly()}>${icon("image", 18)}<span><strong>${t("share.resultOnly")}</strong><small>${t("share.resultOnlyLine")}</small></span></button>
        <button type="button" class="share-option" data-share-with-steps ?disabled=${sheet.busy} @click=${() => a.withSteps()}>${icon("list-checks", 18)}<span><strong>${t("share.withSteps")}</strong><small>${t("share.withStepsLine")}</small></span></button>
      </div>
      ${sheet.link ? html`<p class="share-shared" data-share-existing><span>${t("share.sharedWithSteps")}</span><button type="button" class="button quiet small danger-text" data-share-revoke ?disabled=${sheet.busy} @click=${() => a.revoke(sheet.link!.shareId)}>${t("share.stop")}</button></p>` : nothing}
      <div class="share-actions"><button type="button" class="button quiet" data-share-close @click=${() => a.close()}>${t("common.close")}</button></div>`;
  }
  if (sheet.step === "preview") {
    const p = sheet.preview;
    return html`<h2 class="share-title">${t("share.thisIsThePage")}</h2>
      ${p ? sharePagePreview(p.copy, sheet.proof ? sheet.proofUrl : null, sheet.request, inviteOn(sheet)) : html`<p class="muted" role="status" data-share-loading>${t("common.loading")}</p>`}
      ${p && (sheet.invitesLeft ?? 0) > 0 ? html`<label class="share-proof-toggle"><input type="checkbox" data-share-invite-toggle .checked=${sheet.invite} @change=${(e: Event) => a.toggleInvite((e.target as HTMLInputElement).checked)}><span>${sheet.invite ? t("share.inviteOn") : t("share.inviteAdd")}</span></label>` : nothing}
      ${p ? html`<label class="share-proof-toggle"><input type="checkbox" data-share-request-toggle .checked=${sheet.request} @change=${(e: Event) => a.toggleRequest((e.target as HTMLInputElement).checked)}><span>${t("share.showAsked")}</span></label>` : nothing}
      ${p?.proofId ? html`<label class="share-proof-toggle"><input type="checkbox" data-share-proof-toggle .checked=${sheet.proof} @change=${(e: Event) => a.toggleProof((e.target as HTMLInputElement).checked)}><span>${t("share.addPicture")}</span></label>` : nothing}
      <p class="share-note" data-share-note>${sheet.proof ? t("share.pictureAsIs") : t("share.hidden")}</p>
      <div class="share-actions">
        <button type="button" class="button primary" data-share-create ?disabled=${!p || sheet.busy || (sheet.proof && !sheet.proofUrl)} @click=${() => a.create()}>${icon("link", 16)}<span>${sheet.busy ? t("share.making") : t("share.make")}</span></button>
        <button type="button" class="button quiet" data-share-back @click=${() => a.back()}>${t("share.back")}</button>
      </div>`;
  }
  return html`<h2 class="share-title">${t("share.ready")}</h2>
    <input class="share-url" type="text" readonly .value=${sheet.link.url} aria-label=${t("share.link")} data-share-url @focus=${(e: Event) => (e.target as HTMLInputElement).select()}>
    <div class="share-actions">
      ${canShare ? html`<button type="button" class="button primary" data-share-link-native @click=${() => a.shareLink()}>${icon("share-2", 16)}<span>${t("share.sheetTitle")}</span></button>` : nothing}
      <button type="button" class="button ${canShare ? "secondary" : "primary"}" data-share-copy @click=${() => a.copy()}>${icon("copy", 16)}<span>${sheet.copied ? t("share.copied") : t("share.copy")}</span></button>
      <button type="button" class="button quiet danger-text" data-share-revoke ?disabled=${sheet.busy} @click=${() => a.revoke(sheet.link.shareId)}>${t("share.stop")}</button>
      <button type="button" class="button quiet" data-share-close @click=${() => a.close()}>${t("common.close")}</button>
    </div>`;
}

export function stepsSheet(sheet: StepsSheet, a: StepsActions, canShare: boolean) {
  return html`<div class="share-sheet-scrim" @click=${(event: Event) => { if (event.target === event.currentTarget) a.close(); }}>
    <section class="share-sheet" role="dialog" aria-modal="true" aria-label=${t("share.sheetTitle")} data-steps-sheet=${sheet.step}>
      ${body(sheet, a, canShare)}
      ${sheet.error ? html`<p class="decision warn" role="alert">${sheet.error}</p>` : nothing}
    </section></div>`;
}

// Settings, Your data: the links shared with steps, each with how often it was opened and Stop sharing.
export type SharedLinksPanel = { links: ShareLink[] | null; busy: string | null; error: string };
const day = (at: string) => new Date(at).toLocaleDateString(locale() ?? [], { day: "numeric", month: "short" });

export function sharedLinksView(panel: SharedLinksPanel, revoke: (shareId: string) => void) {
  if (!panel.links?.length && !panel.error) return nothing;
  return html`<div class="shared-links" data-shared-links>
    <h3>${t("share.links")}</h3>
    ${panel.links?.length ? html`<ul>${panel.links.map((l) => html`<li data-shared-link=${l.shareId}><span>${day(l.createdAt)} · ${t("share.opened", l.opens ?? 0)}</span><button type="button" class="button quiet small danger-text" data-shared-revoke ?disabled=${panel.busy === l.shareId} @click=${() => revoke(l.shareId)}>${t("share.stop")}</button></li>`)}</ul>` : nothing}
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
  </div>`;
}
