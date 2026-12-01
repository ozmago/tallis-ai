// Lane undo (decision 48, contract 7l): "only ask when something is truly irreversible". A delete happens at once, with
// one tap and no question. One quiet toast says what went and offers Undo for 10 seconds; the cell keeps the item 24 h,
// so after a reload the small "Recently deleted" line can still bring it back. The toast is a status, never a dialog.
import { html, nothing } from "lit";
import type { DeletedKind, DeletedView } from "@tallis/contracts";
import { locale, t } from "./i18n.ts";

// QW2: a few seconds, then it goes (Recently deleted still brings an item back for 24 h).
export const TOAST_MS = 10_000;
// plain-ui (decision 52, Jev 0.89): the backup fact shows here, after a delete, not under every view's title. Forget and
// delete do not reach the nightly backups until they honour tombstones (integrator, 2026-09-30). lane trust: 14 days, as
// the shared server keeps them (hosts/shared-server/backup.sh KEEP_DAYS; audit row C4 found "30" here).
export const BACKUP_LINE = () => t("undo.backup");
// lane memory-trust: "I told Tallis to forget it" must be true. A forget leaves Memory at once, but the nightly backups
// (Memory is in them, so a restore brings it back) keep a copy up to 14 days, on the server and off-site
// (hosts/shared-server/backup.sh KEEP_DAYS, OFFSITE_KEEP_DAYS). So the toast of a Memory or brain forget says it, there.
const MEMORY_KINDS: ReadonlySet<DeletedKind> = new Set<DeletedKind>(["memory", "brain_page"]);
export const backupLineFor = (views: readonly DeletedView[]) => views.some((view) => MEMORY_KINDS.has(view.kind));

export type UndoToast = { views: DeletedView[]; busy: boolean; error: string };
export type RecentlyDeleted = { list: DeletedView[]; open: boolean; busy: string | null; error: string };
export const newRecentlyDeleted = (): RecentlyDeleted => ({ list: [], open: false, busy: null, error: "" });

// What Undo cannot fully put back is said on the button itself (contract 7l: cookies come back, other site data does not).
const undoWord = (kind: DeletedKind | undefined) => t(kind === "site_access" ? "undo.siteAccess" : "undo.undo");
const KIND_WORD = (kind: DeletedKind) => t(`undo.kind_${kind}` as `undo.kind_${DeletedKind}`);

export function undoWords(views: readonly DeletedView[]): string {
  return undoWord(views.length === 1 ? views[0]!.kind : undefined);
}
// R2-2 (chat-small): a chat deleted before it had a name carries the cell's English placeholder (cell/server/chats.mjs
// NEW_CHAT_NAME); it shows in the customer's language, as in the chat list.
const CELL_NEW_CHAT = "New chat";
const shownName = (view: DeletedView) => (view.kind === "chat" && view.name === CELL_NEW_CHAT ? t("chats.new") : view.name);
export function deletedText(views: readonly DeletedView[]): string {
  return views.length === 1 ? t("undo.deletedOne", shownName(views[0]!)) : t("undo.deletedMany", views.length);
}

export function undoToastView(toast: UndoToast | null, actions: { undo(): void; dismiss(): void }) {
  if (!toast || toast.views.length === 0) return nothing;
  return html`<div class="toast undo-toast" role="status" data-undo-toast>
    <span>${toast.error || deletedText(toast.views)}${!toast.error && backupLineFor(toast.views) ? html`<small class="toast-backup" data-toast-backup>${BACKUP_LINE()}</small>` : nothing}</span>
    <button type="button" class="button quiet small" data-undo ?disabled=${toast.busy} @click=${() => actions.undo()}>${toast.busy ? t("undo.undoing") : undoWords(toast.views)}</button>
    <button class="icon-button" type="button" aria-label=${t("undo.dismiss")} @click=${() => actions.dismiss()}>×</button>
  </div>`;
}

// The small line under a settings view: what can still come back, each with its own Undo.
export function recentlyDeletedView(recent: RecentlyDeleted, actions: { toggle(): void; undo(view: DeletedView): void }) {
  if (recent.list.length === 0) return nothing;
  return html`<section class="recently-deleted" data-recently-deleted>
    <button type="button" class="button quiet small" data-recently-deleted-open aria-expanded=${recent.open ? "true" : "false"} @click=${() => actions.toggle()}>${t("undo.recent", recent.list.length)}</button>
    ${recent.error ? html`<p class="form-error" role="alert">${recent.error}</p>` : nothing}
    ${recent.open ? html`<ul>${recent.list.map((view) => html`<li data-deleted-item>
      <span><strong>${shownName(view)}</strong> · ${KIND_WORD(view.kind)} · ${t("undo.backUntil", new Date(view.purgeAt).toLocaleTimeString(locale() ?? [], { hour: "2-digit", minute: "2-digit" }))}</span>
      <button type="button" class="button quiet small" data-deleted-undo ?disabled=${recent.busy !== null} @click=${() => actions.undo(view)}>${recent.busy === view.undoId ? t("undo.undoing") : undoWord(view.kind)}</button>
    </li>`)}</ul><p class="backup-line" data-backup-line>${BACKUP_LINE()}</p>` : nothing}
  </section>`;
}
