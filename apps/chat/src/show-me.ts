import { html, nothing } from "lit";
import { icon } from "./view-common";
import { t } from "./i18n.ts";

// SHOW TALLIS HOW (lane show-me-once, 2026-10-14; "an agent that can watch you work and then do your job without
// instructions"). Under the live screen while the customer uses it: one button starts a recording of their steps on the
// agent's tab; a bar shows the steps as they go, with Done and Cancel, and the one line that matters at that moment
// ("Tallis records your steps, not your passwords."). Done opens the draft: its name, when to use it, and its steps as
// plain lines the customer edits; Save keeps it in their cell. Your skills lists them with Run (the values it needs,
// filled with the ones they used), Edit and Delete. Phone first: one column, 44 px targets. Page text is plain text.

export type ShowStep = { n: number; action: string; label: string; value?: string; secret?: boolean; private?: boolean; url: string };
export type ShowState = { recording: boolean; steps: ShowStep[]; line: string; busy: boolean; error: string };
export type Draft = { title: string; when: string; site: string; steps: string[]; examples: Record<string, string> };
export type SavedSkill = Draft & { name: string; parameters: string[] };
export type DraftPanel = { draft: Draft; replace: string | null; busy: boolean; error: string };
export type SkillsPanel = { skills: SavedSkill[]; running: string | null; values: Record<string, string>; busy: boolean; error: string };

export const idleShow = (): ShowState => ({ recording: false, steps: [], line: "", busy: false, error: "" });
const MAX_STEPS = 60;

const host = (site: string) => { try { return new URL(site).host; } catch { return site; } };

// One recorded step as the bar lists it.
export function stepWords(step: ShowStep): string {
  if (step.action === "open") return t("show.opened", `${host(step.url)}${(() => { try { return new URL(step.url).pathname; } catch { return ""; } })()}`);
  if (step.action === "click") return t("show.clicked", step.label);
  if (step.action === "press") return t("show.pressed", step.label);
  const did = step.action === "choose" ? t("show.chose", step.label) : t("show.typed", step.label);
  if (step.secret) return `${did} ${t("show.notRecorded")}`;
  if (step.private) return `${did} ${t("show.privateMark")}`;
  return `${did}: ${step.value ?? ""}`;
}

export type ShowActions = {
  onStart(): void; onDone(): void; onCancel(): void; onPrivate(n: number): void; onSkills(): void;
};

// Under the live screen: the button, or the recording bar.
export function showBar(state: ShowState, count: number, a: ShowActions) {
  if (!state.recording) {
    return html`<div class="show-row" data-show-row>
      <button class="button secondary show-start" type="button" data-show-start ?disabled=${state.busy} @click=${a.onStart}>${icon("circle-dot", 14)}<span>${t("show.start")}</span></button>
      ${count ? html`<button class="button quiet" type="button" data-skills-open @click=${a.onSkills}>${t("show.skills", count)}</button>` : nothing}
      ${state.error ? html`<p class="form-error" role="alert" data-show-error>${state.error}</p>` : nothing}
    </div>`;
  }
  const steps = state.steps.filter((s) => s.action !== "open" || s.n === 0);
  return html`<section class="show-bar" data-show-bar aria-label=${t("show.aria")}>
    <div class="show-bar-head">
      <span class="show-rec" role="status" data-show-count><span class="show-dot" aria-hidden="true"></span>${t("show.recording", Math.max(0, state.steps.length - 1))}</span>
      <button class="button quiet" type="button" data-show-cancel ?disabled=${state.busy} @click=${a.onCancel}>${t("show.cancel")}</button>
      <button class="button primary" type="button" data-show-done ?disabled=${state.busy || state.steps.length < 2} @click=${a.onDone}>${t("show.done")}</button>
    </div>
    <p class="show-line" data-show-line>${t("show.line")}</p>
    ${steps.length > 1 ? html`<ol class="show-steps" data-show-steps>${steps.slice(1).map((s) => html`<li data-show-step=${s.n}><span class="show-step-text">${stepWords(s)}</span>
      ${(s.action === "type" || s.action === "choose") && !s.secret && !s.private ? html`<button class="button quiet show-private" type="button" data-show-private=${s.n} @click=${() => a.onPrivate(s.n)}>${t("show.private")}</button>` : nothing}</li>`)}</ol>` : nothing}
    ${state.steps.length >= MAX_STEPS ? html`<p class="form-help">${t("show.full")}</p>` : nothing}
    ${state.error ? html`<p class="form-error" role="alert" data-show-error>${state.error}</p>` : nothing}
  </section>`;
}

export type DraftActions = {
  onClose(): void; onTitle(text: string): void; onWhen(text: string): void;
  onStep(index: number, text: string): void; onRemove(index: number): void; onAdd(): void; onSave(): void;
};

export function draftView(panel: DraftPanel | null, a: DraftActions) {
  if (!panel) return nothing;
  const d = panel.draft;
  const value = (event: Event) => (event.currentTarget as HTMLInputElement | HTMLTextAreaElement).value;
  const empty = !d.title.trim() || !d.steps.some((s) => s.trim());
  return html`<div class="feedback-scrim" @click=${(event: Event) => { if (event.target === event.currentTarget) a.onClose(); }}>
    <section class="feedback-card draft-card" role="dialog" aria-modal="true" aria-labelledby="draft-title" data-draft
      @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") a.onClose(); }}>
      <div class="mail-card-head"><h2 id="draft-title">${panel.replace ? t("draft.edit") : t("draft.new")}</h2><button class="button quiet" type="button" data-close-draft @click=${a.onClose}>${t("draft.close")}</button></div>
      <form class="instructions-form draft-form" @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onSave(); }}>
        <label>${t("draft.name")}<input data-draft-name maxlength="60" autocomplete="off" .value=${d.title} ?disabled=${panel.busy} @input=${(event: Event) => a.onTitle(value(event))}></label>
        <label>${t("draft.when")}<input data-draft-when maxlength="200" autocomplete="off" placeholder=${t("draft.optional")} .value=${d.when} ?disabled=${panel.busy} @input=${(event: Event) => a.onWhen(value(event))}></label>
        <p class="form-help draft-site" data-draft-site>${t("draft.on", host(d.site))}</p>
        <fieldset class="draft-steps"><legend>${t("draft.steps")}</legend>
          <ol>${d.steps.map((step, k) => html`<li class="draft-step" data-draft-step=${k}>
            <textarea aria-label=${t("draft.step", k + 1)} rows="2" maxlength="300" autocomplete="off" spellcheck="false" .value=${step} ?disabled=${panel.busy} @input=${(event: Event) => a.onStep(k, value(event))}></textarea>
            <button class="icon-button" type="button" aria-label=${t("draft.remove", k + 1)} data-draft-remove=${k} ?disabled=${panel.busy || d.steps.length < 2} @click=${() => a.onRemove(k)}>${icon("x", 14)}</button></li>`)}</ol>
          <button class="button quiet" type="button" data-draft-add ?disabled=${panel.busy || d.steps.length >= MAX_STEPS} @click=${a.onAdd}>${icon("plus", 14)}<span>${t("draft.add")}</span></button>
        </fieldset>
        <p class="form-help">${t("draft.brackets")}</p>
        ${panel.error ? html`<p class="form-error" role="alert" data-draft-error>${panel.error}</p>` : nothing}
        <div class="feedback-actions"><button class="button primary" type="submit" data-save-draft ?disabled=${panel.busy || empty}>${panel.busy ? t("draft.saving") : t("draft.save")}</button></div>
      </form>
    </section></div>`;
}

export type SkillsActions = {
  onClose(): void; onRun(name: string | null): void; onValue(param: string, text: string): void; onGo(): void;
  onEdit(skill: SavedSkill): void; onDelete(name: string): void;
};

export function skillsView(panel: SkillsPanel | null, a: SkillsActions) {
  if (!panel) return nothing;
  const running = panel.skills.find((s) => s.name === panel.running) ?? null;
  return html`<div class="feedback-scrim" @click=${(event: Event) => { if (event.target === event.currentTarget) a.onClose(); }}>
    <section class="feedback-card skills-card" role="dialog" aria-modal="true" aria-labelledby="skills-title" data-skills
      @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") a.onClose(); }}>
      <div class="mail-card-head"><h2 id="skills-title">${running ? running.title : t("skills.title")}</h2><button class="button quiet" type="button" data-close-skills @click=${a.onClose}>${t("skills.close")}</button></div>
      ${running ? html`<form class="instructions-form" data-skill-run=${running.name} @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onGo(); }}>
          ${running.parameters.map((p) => html`<label>${p.charAt(0).toUpperCase()}${p.slice(1)}<input data-skill-value=${p} autocomplete="off" .value=${panel.values[p] ?? ""} ?disabled=${panel.busy}
            @input=${(event: Event) => a.onValue(p, (event.currentTarget as HTMLInputElement).value)}></label>`)}
          <p class="form-help">${t("skills.asks")}</p>
          ${panel.error ? html`<p class="form-error" role="alert" data-skills-error>${panel.error}</p>` : nothing}
          <div class="feedback-actions"><button class="button quiet" type="button" data-skill-back @click=${() => a.onRun(null)}>${t("skills.back")}</button><button class="button primary" type="submit" data-skill-go ?disabled=${panel.busy}>${panel.busy ? t("skills.starting") : t("skills.run")}</button></div>
        </form>`
        : panel.skills.length === 0 ? html`<p class="form-help" data-skills-empty>${t("skills.empty")}</p>`
        : html`<ul class="skills-list">${panel.skills.map((s) => html`<li class="skills-row" data-skill=${s.name}>
            <div class="skills-row-text"><strong>${s.title}</strong><span class="form-help">${host(s.site)} · ${t("skills.steps", s.steps.length)}</span></div>
            <div class="skills-row-actions">
              <button class="button quiet" type="button" data-skill-delete=${s.name} aria-label=${t("skills.delete", s.title)} ?disabled=${panel.busy} @click=${() => a.onDelete(s.name)}>${icon("trash-2", 14)}</button>
              <button class="button secondary" type="button" data-skill-edit=${s.name} ?disabled=${panel.busy} @click=${() => a.onEdit(s)}>${t("skills.edit")}</button>
              <button class="button primary" type="button" data-skill-run-open=${s.name} ?disabled=${panel.busy} @click=${() => a.onRun(s.name)}>${t("skills.run")}</button>
            </div></li>`)}</ul>
          ${panel.error ? html`<p class="form-error" role="alert" data-skills-error>${panel.error}</p>` : nothing}`}
    </section></div>`;
}
