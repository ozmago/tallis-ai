// model-choice lane (2026-10-16): Settings has one Model key row. The customer pastes their own OpenRouter key; the cell
// checks it with the provider and keeps it in their computer only, so the page never shows it again: only "Your key runs
// every job" and Remove. One short line says where it lives and one whether providers keep data. A cell from before this
// lane (404) shows no row.
import { html, nothing } from "lit";
import { t } from "./i18n.ts";

export type ModelChoice = { id: string; name: string; usage: number | null };
// ui-simplify U6: `offered` only on a computer whose config has the advanced flag; a key already set stays shown.
export type OwnKeyView = { set: boolean; zdr: boolean; offered: boolean };
export type ModelKeyPanel = { view: OwnKeyView | null; models: ModelChoice[]; notThere: boolean; draft: string; busy: boolean; error: string };
export const newModelKeyPanel = (): ModelKeyPanel => ({ view: null, models: [], notThere: false, draft: "", busy: false, error: "" });

export type ModelKeyActions = { onDraft(text: string): void; onSave(): void; onRemove(): void; retry(): void };

// "Claude Haiku 5.5 · 3x usage": the usage only when it differs enough from the default to matter.
export const choiceLabel = (choice: ModelChoice) => (choice.usage !== null && choice.usage >= 1.5 ? t("model.usage", choice.name, choice.usage) : choice.name);

export function modelKeySection(panel: ModelKeyPanel, a: ModelKeyActions) {
  if (panel.notThere) return nothing;
  const view = panel.view;
  const privacy = view === null ? nothing : html`<p class="form-help" data-model-key-zdr=${view.zdr ? "yes" : "no"}>${view.zdr ? t("model.key.zdr") : t("model.key.noZdr")}</p>`;
  const body = view === null && !panel.error ? html`<p class="muted">${t("telegram.loading")}</p>`
    : view === null ? nothing
    : view.set ? html`<p data-model-key-set>${t("model.key.set")}</p>${privacy}
        <button type="button" class="button quiet small" data-model-key-remove ?disabled=${panel.busy} @click=${() => a.onRemove()}>${t("model.key.remove")}</button>`
    : html`<form class="instructions-form" data-model-key-form @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onSave(); }}>
        <label>${t("model.key.label")}<input type="password" data-model-key-input autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="text"
          placeholder="sk-or-…" .value=${panel.draft} ?disabled=${panel.busy} @input=${(event: Event) => a.onDraft((event.currentTarget as HTMLInputElement).value)}></label>
        <p class="form-help">${t("model.key.kept")}</p>${privacy}
        <div class="feedback-actions"><button class="button secondary" type="submit" data-model-key-save ?disabled=${panel.busy || !panel.draft.trim()}>${panel.busy ? t("instr.saving") : t("model.key.use")}</button></div>
      </form>`;
  return html`<section class="data-section" aria-labelledby="model-key-title" data-model-key>
    <h2 id="model-key-title">${t("model.key.title")}</h2>
    ${body}
    ${panel.error ? html`<p class="form-error" role="alert" data-model-key-error>${panel.error}${view === null ? html` <button type="button" class="button quiet small" @click=${() => a.retry()}>${t("common.tryAgain")}</button>` : nothing}</p>` : nothing}
  </section>`;
}
