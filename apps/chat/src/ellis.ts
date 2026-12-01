// cohorts (lanes/cohorts.md, decision 12): the one disappointment question, at the chat's end above the box, after two
// active weeks (the cell decides: cell/server/ellis-ask.mjs). Never while a job runs. Tap an answer, an optional line,
// Send; or × (Not now). Short words, phone first.
import { html, nothing } from "lit";
import { t } from "./i18n.ts";
import { ELLIS_ANSWERS, type EllisAnswer } from "./tallis-bridge.ts";

export interface EllisCard { phase: "ask" | "thanks"; picked: EllisAnswer | null; why: string; busy: boolean }
export interface EllisActions { onPick(answer: EllisAnswer): void; onWhy(text: string): void; onSend(): void; onClose(): void }

export const ELLIS_WHY_MAX = 200;

export function ellisCard(card: EllisCard, a: EllisActions) {
  if (card.phase === "thanks") return html`<p class="ellis-thanks" role="status" data-ellis-thanks>${t("ellis.thanks")}</p>`;
  return html`<section class="ellis-card" data-ellis aria-label=${t("ellis.ask")}>
    <div class="ellis-head"><p class="ellis-q">${t("ellis.ask")}</p><button type="button" class="chip-close" data-ellis-close aria-label=${t("ellis.close")} title=${t("ellis.close")} @click=${() => a.onClose()}>×</button></div>
    <div class="ellis-options">${ELLIS_ANSWERS.map((answer) => html`<button type="button" class="ellis-option ${answer === "gone" ? "wide" : ""}" data-ellis-answer=${answer}
      aria-pressed=${card.picked === answer ? "true" : "false"} @click=${() => a.onPick(answer)}>${t(`ellis.${answer}`)}</button>`)}</div>
    ${card.picked ? html`<form class="ellis-why" @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onSend(); }}>
      <input type="text" data-ellis-why maxlength=${ELLIS_WHY_MAX} enterkeyhint="send" placeholder=${t("ellis.why")} aria-label=${t("ellis.why")} .value=${card.why}
        @input=${(event: Event) => a.onWhy((event.currentTarget as HTMLInputElement).value)}>
      <button type="submit" class="button secondary small" data-ellis-send ?disabled=${card.busy}>${t("ellis.send")}</button>
    </form>` : nothing}
  </section>`;
}
