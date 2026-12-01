// Lane memory-learns: what Tallis learned from what the customer did. In the chat, one short line under the job's end,
// once ("Tallis learned: you live in <town>. Undo"); Undo deletes it at once (no card, decision 48). In Settings > Your
// data, the list with Forget and the switch that turns learning off. The text comes from the cell's Memory (GET
// /memory/learned); the chat's event names the items by id only.
import { html, nothing } from "lit";
import type { LearnedItem, TallisBridge } from "./tallis-bridge";
import type { ChatRow } from "./types";
import { t } from "./i18n.ts";
import { BACKUP_LINE } from "./undo";

type Row = Extract<ChatRow, { kind: "learned" }>;

// The fact as the line says it: "You live in X." reads "Tallis learned: you live in X." (a first capital that starts a
// word in lower case goes lower; a name or "I" stays).
export function factWords(text: string): string {
  const s = text.trim();
  return /^\p{Lu}\p{Ll}/u.test(s) && !/^I\b/u.test(s) ? `${s[0]!.toLocaleLowerCase()}${s.slice(1)}` : s;
}

export function learnedLine(row: Row, onUndo: (runId: string, id: string) => void) {
  if (!row.items?.length) return nothing;
  return html`${row.items.map((item) => html`<p class="brain-line learned-line" data-learned-line=${item.id}>${item.undone
    ? t("chat.learned.undone")
    : html`${t("chat.learned", factWords(item.text))} <button type="button" class="link-inline" data-learned-undo ?disabled=${row.busy === item.id} @click=${() => onUndo(row.runId, item.id)}>${t("chat.undo")}</button>`}</p>`)}
    ${row.error ? html`<p class="queued-error" role="alert">${row.error}</p>` : nothing}`;
}

// forgot (lane memory-trust): a Forget here went through; the backup fact shows under the list (undo.ts BACKUP_LINE).
export type LearnedPanel = { on: boolean | null; items: LearnedItem[] | null; busy: string | null; error: string; forgot?: boolean };
export const newLearnedPanel = (): LearnedPanel => ({ on: null, items: null, busy: null, error: "" });
export type LearnedActions = { setOn(on: boolean): void; forget(id: string): void };

// Settings > Your data: the switch first, then what was learned, newest first.
export function learnedSection(panel: LearnedPanel, a: LearnedActions) {
  if (panel.on === null) return nothing;
  const items = [...(panel.items ?? [])].reverse();
  return html`<div class="learned-settings" data-learned-settings>
    <h3>${t("learned.title")}</h3>
    <label class="switch-row"><input type="checkbox" role="switch" data-learning-switch .checked=${panel.on} ?disabled=${panel.busy === "switch"} @change=${(event: Event) => a.setOn((event.currentTarget as HTMLInputElement).checked)}><span>${t("learned.switch")}</span></label>
    ${items.length ? html`<ul class="learned-list">${items.map((item) => html`<li data-learned-item=${item.id}><span>${item.text}</span><button type="button" class="button danger quiet small" data-learned-forget ?disabled=${panel.busy === item.id} @click=${() => a.forget(item.id)}>${t("memory.forget")}</button></li>`)}</ul>`
      : html`<p class="muted" data-learned-empty>${t("learned.empty")}</p>`}
    ${panel.forgot && !panel.error ? html`<p class="muted" data-learned-backup>${BACKUP_LINE()}</p>` : nothing}
    ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
  </div>`;
}

// The shell's side: reads the text for a line, Undo, and the Settings panel. `update` redraws.
export class Learned {
  panel: LearnedPanel = newLearnedPanel();
  private reading: Promise<LearnedItem[] | null> | null = null;
  // Lines this page showed: still drawn after the cell marked them shown (a redraw, or the event read again).
  private shownHere = new Set<string>();
  constructor(private host: { bridge(): TallisBridge | null; row(runId: string): Row | null; update(): void }) {}

  // One read for every line that waits (a chat's replay brings many events at once).
  private read(bridge: TallisBridge) {
    this.reading ??= bridge.learned().then((list) => { this.panel = { ...this.panel, on: list.on, items: list.items }; return list.items; })
      .catch(() => null).finally(() => { setTimeout(() => { this.reading = null; }, 0); });
    return this.reading;
  }

  // A memory_learned row: its items not shown before (or shown by this page), then each is marked shown.
  async line(runId: string) {
    const bridge = this.host.bridge();
    const row = this.host.row(runId);
    if (!bridge || !row || row.items !== null) return;
    const items = await this.read(bridge);
    if (!items) return;
    const fresh = items.filter((item) => row.ids.includes(item.id) && (item.shownAt === null || this.shownHere.has(item.id)));
    row.items = fresh.map((item) => ({ id: item.id, text: item.text, undone: false }));
    this.host.update();
    for (const item of fresh) {
      if (this.shownHere.has(item.id)) continue;
      this.shownHere.add(item.id);
      void bridge.learnedSeen(item.id).catch(() => undefined);
    }
  }

  async undo(runId: string, id: string) {
    const bridge = this.host.bridge();
    const row = this.host.row(runId);
    const item = row?.items?.find((candidate) => candidate.id === id);
    if (!bridge || !row || !item || item.undone || row.busy) return;
    row.busy = id; row.error = ""; this.host.update();
    try {
      await bridge.forgetLearned(id).catch((error: any) => { if (error?.status !== 404) throw error; });
      item.undone = true;
      if (this.panel.items) this.panel = { ...this.panel, items: this.panel.items.filter((candidate) => candidate.id !== id) };
    } catch { row.error = t("chat.learned.undoFailed"); }
    finally { row.busy = null; this.host.update(); }
  }

  async load() {
    const bridge = this.host.bridge();
    if (!bridge) return;
    try { const list = await bridge.learned(); this.panel = { ...this.panel, on: list.on, items: list.items, error: "" }; }
    catch { this.panel = { ...this.panel, error: this.panel.on === null ? "" : t("learned.failed") }; }
    this.host.update();
  }

  actions(): LearnedActions {
    return {
      setOn: (on) => { void this.setOn(on); },
      forget: (id) => { void this.forget(id); },
    };
  }

  private async setOn(on: boolean) {
    const bridge = this.host.bridge();
    if (!bridge || this.panel.busy) return;
    this.panel = { ...this.panel, busy: "switch", error: "" }; this.host.update();
    try { const r = await bridge.setLearning(on); this.panel = { ...this.panel, on: r.on }; }
    catch { this.panel = { ...this.panel, error: t("learned.failed") }; }
    finally { this.panel = { ...this.panel, busy: null }; this.host.update(); }
  }

  private async forget(id: string) {
    const bridge = this.host.bridge();
    if (!bridge || this.panel.busy) return;
    this.panel = { ...this.panel, busy: id, error: "" }; this.host.update();
    try {
      await bridge.forgetLearned(id).catch((error: any) => { if (error?.status !== 404) throw error; });
      this.panel = { ...this.panel, items: (this.panel.items ?? []).filter((item) => item.id !== id), forgot: true };
    } catch { this.panel = { ...this.panel, error: t("learned.failed") }; }
    finally { this.panel = { ...this.panel, busy: null }; this.host.update(); }
  }
}
