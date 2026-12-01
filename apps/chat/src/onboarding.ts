// The welcome, the suggestion cards and the next-step chips (contract 7e, lane onboarding-a).
// Nothing here sends or opens a page. A tap on a chip, or on a card with a [blank], fills the customer's composer (the
// profile card opens the welcome again); a tap on a ready starter card starts its job at once (decision 12b addendum,
// 2026-10-16: shell.ts useSuggestion), with safeguards enforced by the cell.
import { html, nothing } from "lit";
import type { Suggestion } from "./types";
import { t } from "./i18n.ts";
import { icon } from "./view-common";





export const WHAT_TALLIS_IS = () => t("welcome.what");
// plain-ui (decision 52): says where the answers went (the welcome's foot line is gone).
export const SAVED_LINE = () => t("welcome.saved");

// One question at a time; each can be skipped. Lane onboarding-mission (Sally's call 2026-10-16: "She didn't understand
// where to set up the agent ... how to tell it about its mission"): three plain questions, who her best clients are, where
// they are and what she offers them; the cell writes Agent 1's mission from them (cell/server/mission.mjs). ui-small-4
// (US6): each question names the clients, as the novice judge sees one question at a time ("them" alone was unclear). The
// questions say themselves, so no hint lines (blank-slate OM1, Jev 0.86); after it the empty chat says "Pick one to start".
// (This replaces first-run's two questions of 2026-10-12.)
export type WelcomeState = { step: number; role: string; target: string; place: string; helpWith: string; skipped: Set<string>; busy: boolean; error: string; saved: boolean };
export const newWelcome = (step = 0): WelcomeState => ({ step, role: "", target: "", place: "", helpWith: "", skipped: new Set(), busy: false, error: "", saved: false });
export const WELCOME_QUESTIONS = [
  { field: "target", get label() { return t("welcome.q.target"); } },
  { field: "place", get label() { return t("welcome.q.place"); } },
  { field: "role", get label() { return t("welcome.q.role"); } },
] as const;
export type WelcomeField = "role" | "target" | "place" | "helpWith";

type WelcomeActions = { onInput(field: WelcomeField, text: string): void; onNext(): void; onSkip(): void; onSkipAll(): void };
export function welcomeCard(state: WelcomeState, actions: WelcomeActions) {
  const question = WELCOME_QUESTIONS[state.step];
  if (!question) return nothing;
  // Next/Skip reuse this input for the next answer. Focus it inside the user's tap so typing can continue,
  // including on phones, without focusing anything on initial load or taking over the final Next handoff.
  const advance = (event: Event, next: () => void) => {
    if (!state.busy && state.step < WELCOME_QUESTIONS.length - 1) {
      (event.currentTarget as HTMLElement).closest("[data-welcome]")?.querySelector<HTMLInputElement>("[data-welcome-input]")?.focus();
    }
    next();
  };
  const input = (field: WelcomeField, label: string, placeholder: string) => html`<label class="welcome-field"><input type="text" maxlength="300" autocomplete="off" enterkeyhint=${state.step === WELCOME_QUESTIONS.length - 1 ? "done" : "next"} data-welcome-input=${field} aria-label=${label} placeholder=${placeholder} .value=${state[field]} ?disabled=${state.busy}
      @input=${(event: Event) => actions.onInput(field, (event.currentTarget as HTMLInputElement).value)}
      @keydown=${(event: KeyboardEvent) => { if (event.key === "Enter") { event.preventDefault(); actions.onNext(); } }}></label>`;
  return html`<section class="welcome-card" data-welcome aria-labelledby="welcome-q">
    <div class="welcome-top"><span class="welcome-step" data-welcome-step>${t("welcome.step", state.step + 1, WELCOME_QUESTIONS.length)}</span><button type="button" class="button quiet small" data-welcome-skip-all ?disabled=${state.busy} @click=${() => actions.onSkipAll()}>${t("welcome.skipAll")}</button></div>
    ${state.step === 0 ? html`<p class="welcome-what" data-welcome-what>${WHAT_TALLIS_IS()}</p>` : nothing}
    <h2 id="welcome-q">${question.label}</h2>
    ${input(question.field, question.label, t("welcome.answer"))}
    ${state.error ? html`<p class="form-error" role="alert">${state.error}</p>` : nothing}
    <div class="welcome-actions"><button type="button" class="button quiet" data-welcome-skip ?disabled=${state.busy} @click=${(event: Event) => advance(event, () => actions.onSkip())}>${t("welcome.skip")}</button>
      <button type="button" class="button primary" data-welcome-next ?disabled=${state.busy} @click=${(event: Event) => advance(event, () => actions.onNext())}>${t("welcome.next")}</button></div>
  </section>`;
}

// Lane onboarding-mission: the mission the cell wrote from the answers (Agent 1's job), in one line under "Saved to
// Memory", editable with one tap: Edit opens the line as a field, Enter or Save keeps it, Cancel (or Escape) leaves it as it was.
export const MAX_MISSION = 200;   // the cell's MAX_JOB
export type MissionState = { agentId: string; text: string; editing: boolean; draft: string; busy: boolean; error: string };
type MissionActions = { onEdit(): void; onInput(text: string): void; onSave(): void; onCancel(): void };
export function missionLine(mission: MissionState | null, actions: MissionActions) {
  if (!mission || (!mission.text && !mission.editing)) return nothing;
  if (!mission.editing) {
    return html`<p class="mission-line" data-mission><strong>${t("mission.label")}</strong> <span data-mission-text>${mission.text}</span>
      <button type="button" class="link-inline" data-mission-edit aria-label=${t("mission.aria")} @click=${() => actions.onEdit()}>${t("mission.edit")}</button></p>`;
  }
  const blank = !mission.draft.trim();
  return html`<div class="mission-line editing" data-mission>
    <textarea class="mission-input" data-mission-input rows="3" maxlength=${MAX_MISSION} autocomplete="off" enterkeyhint="done" aria-label=${t("mission.aria")} .value=${mission.draft} ?disabled=${mission.busy}
      @input=${(event: Event) => actions.onInput((event.currentTarget as HTMLTextAreaElement).value)}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Enter") { event.preventDefault(); if (!blank) actions.onSave(); }
        if (event.key === "Escape") { event.preventDefault(); actions.onCancel(); }
      }}></textarea>
    <button type="button" class="button quiet small" data-mission-cancel ?disabled=${mission.busy} @click=${() => actions.onCancel()}>${t("common.cancel")}</button>
    <button type="button" class="button primary small" data-mission-save ?disabled=${mission.busy || blank} @click=${() => actions.onSave()}>${t("common.save")}</button>
    ${mission.error ? html`<p class="form-error" role="alert">${mission.error}</p>` : nothing}
  </div>`;
}

type CardActions = { onTap(card: Suggestion): void; onNotNow(card: Suggestion): void };
// Up to three starter cards: a title and one short line of what comes back.
// blank-slate UI2 (docs/research/2026-10-16-blank-slate.md, section 7): a card is one tap target: an icon, a title, one
// short line of what comes back. No "You get:", per-card Not now or prefill line. The email card is information (no tap).
const KIND_ICON: Record<string, string> = { find: "search", research: "file-text", message: "pencil", question: "message-circle", help: "list-checks", email: "mail", profile: "user" };
export function suggestionCards(cards: readonly Suggestion[], actions: CardActions) {
  if (!cards.length) return nothing;
  const body = (card: Suggestion) => html`<span class="suggestion-icon ${card.kind === "message" ? "act" : ""}">${icon(KIND_ICON[card.kind] ?? "circle-dot", 18)}</span>
    <span class="suggestion-words"><strong>${card.title}</strong><span class="gets-back">${card.getsBack}</span></span>`;
  return html`<div class="suggestion-cards" data-suggestions>${cards.map((card) => html`<article class="suggestion-card" data-suggestion=${card.id} data-kind=${card.kind}>
    ${card.kind === "email" ? html`<div class="suggestion-body">${body(card)}</div>`
      : html`<button type="button" class="suggestion-body" data-suggestion-tap title=${card.prefill ?? card.title} @click=${() => actions.onTap(card)}>${body(card)}${icon("chevron-right", 16)}</button>`}
  </article>`)}</div>`;
}

// At most two chips under a finished run, tied to its run id. "Not now" hides that kind for good.
// blank-slate UI3: the first chip (the action) has the stronger border; 44 px tall on a phone (styles.css).
export function nextStepChips(runId: string, chips: readonly Suggestion[], actions: CardActions) {
  if (!chips.length) return nothing;
  return html`<div class="next-steps" data-next-steps=${runId}>${chips.slice(0, 2).map((chip, i) => html`<span class="next-step-chip" data-next-step=${chip.id} data-kind=${chip.kind}>
    <button type="button" class="chip ${i === 0 ? "lead" : ""}" data-next-step-tap title=${chip.prefill ?? chip.title} @click=${() => actions.onTap(chip)}>${chip.title}</button>
    <button type="button" class="chip-close" data-next-step-hide aria-label=${t("welcome.notNowFor", chip.title)} title=${t("welcome.notNow")} @click=${() => actions.onNotNow(chip)}>×</button>
  </span>`)}</div>`;
}

// Where the first bracketed placeholder sits in a prefill ([company], [topic]), to select it in the box.
export function firstPlaceholder(text: string): [number, number] | null {
  const match = /\[[^\]\n]{1,40}\]/.exec(text);
  return match ? [match.index, match.index + match[0].length] : null;
}
