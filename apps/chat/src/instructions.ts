import { html, nothing } from "lit";
import type { AgentInstruction, AgentView } from "./types";
import { t } from "./i18n.ts";
import { choiceLabel, type ModelChoice } from "./model-key";








export const MAX_JOB = 200;
export const MAX_INSTRUCTION = 300;
export const MAX_INSTRUCTIONS = 20;

export type InstructionsPanel = {
  agentId: string;
  name: string;
  job: string;
  lines: string;                         // the box: one instruction per line
  notFollowed: AgentInstruction[];       // from the cell's last answer
  modelId: string;                       // "" = Automatic
  models: ModelChoice[];                 // what the cell offers; empty: no Model field
  // agent-browsers part 2: own sign-ins (a paid upgrade, on per tenant); profiles false: no switch (never Agent 1).
  profiles: boolean;
  ownProfile: boolean;
  busy: boolean;
  error: string;
};

export const instructionsPanelFor = (agent: AgentView): InstructionsPanel => ({
  agentId: agent.id, name: agent.name, job: agent.job ?? "",
  lines: (agent.instructions ?? []).map((line) => line.text).join("\n"),
  notFollowed: (agent.instructions ?? []).filter((line) => !line.followed), busy: false, error: "",
  modelId: agent.modelId ?? "", models: [], profiles: false, ownProfile: agent.ownProfile === true,
});

// The box's lines as the cell takes them (blank ones dropped).
export const linesOf = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

// The same limits the cell checks, so most mistakes never leave the page.
export function instructionsProblem(panel: InstructionsPanel): string | null {
  if (Array.from(panel.job.trim()).length > MAX_JOB) return t("instr.jobMax", MAX_JOB);
  const lines = linesOf(panel.lines);
  if (lines.some((line) => Array.from(line).length > MAX_INSTRUCTION)) return t("instr.lineMax", MAX_INSTRUCTION);
  if (lines.length > MAX_INSTRUCTIONS) return t("instr.most", MAX_INSTRUCTIONS);
  return null;
}

export type InstructionsActions = {
  onClose(): void;
  onName(text: string): void;
  onJob(text: string): void;
  onLines(text: string): void;
  onModel(modelId: string): void;
  onOwnProfile(on: boolean): void;
  onSave(): void;
};

export function instructionsView(panel: InstructionsPanel | null, a: InstructionsActions) {
  if (!panel) return nothing;
  const problem = instructionsProblem(panel);
  const input = (event: Event) => (event.currentTarget as HTMLInputElement | HTMLTextAreaElement).value;
  return html`<div class="feedback-scrim" @click=${(event: Event) => { if (event.target === event.currentTarget) a.onClose(); }}>
    <section class="feedback-card instructions-card" role="dialog" aria-modal="true" aria-labelledby="instructions-title" data-instructions=${panel.agentId}
      @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") a.onClose(); }}>
      <div class="mail-card-head"><h2 id="instructions-title">${t("instr.title")}</h2><button class="button quiet" type="button" data-close-instructions @click=${a.onClose}>${t("common.close")}</button></div>
      <form class="instructions-form" @submit=${(event: SubmitEvent) => { event.preventDefault(); a.onSave(); }}>
        <label>${t("instr.name")}<input data-instructions-name maxlength="60" autocomplete="off" spellcheck="false" .value=${panel.name} ?disabled=${panel.busy}
          @input=${(event: Event) => a.onName(input(event))}></label>
        <label>${t("instr.job")}<input data-instructions-job maxlength=${MAX_JOB + 20} autocomplete="off" placeholder=${t("instr.jobPlaceholder")} .value=${panel.job} ?disabled=${panel.busy}
          @input=${(event: Event) => a.onJob(input(event))}></label>
        <label>${t("instr.how")}<textarea data-instructions-lines rows="6" placeholder=${t("instr.howPlaceholder")} .value=${panel.lines} ?disabled=${panel.busy}
          @input=${(event: Event) => a.onLines(input(event))}></textarea></label>
        ${panel.models.length ? html`<label>${t("instr.model")}<select data-instructions-model .value=${panel.modelId} ?disabled=${panel.busy}
          @change=${(event: Event) => a.onModel((event.currentTarget as HTMLSelectElement).value)}>
          <option value="" ?selected=${panel.modelId === ""}>${t("model.auto")}</option>
          ${panel.models.map((choice) => html`<option value=${choice.id} ?selected=${panel.modelId === choice.id}>${choiceLabel(choice)}</option>`)}
        </select></label>` : nothing}
        ${panel.profiles && panel.agentId !== "a1" ? html`<label class="switch-row"><input type="checkbox" role="switch" data-own-profile .checked=${panel.ownProfile} ?disabled=${panel.busy}
          @change=${(event: Event) => a.onOwnProfile((event.currentTarget as HTMLInputElement).checked)}><span>${t("instr.ownProfile")}</span></label>
          <p class="form-help" data-own-profile-help>${t(panel.ownProfile ? "instr.ownProfileOn" : "instr.ownProfileOff")}</p>` : nothing}
        ${panel.notFollowed.length ? html`<ul class="not-followed" data-not-followed>${panel.notFollowed.map((line) => html`<li><span class="not-followed-text">${line.text}</span><span class="form-help">${line.why ?? t("instr.notFollowed")}</span></li>`)}</ul>` : nothing}
        ${problem || panel.error ? html`<p class="form-error" role="alert" data-instructions-error>${problem ?? panel.error}</p>` : nothing}
        <div class="feedback-actions"><button class="button primary" type="submit" data-save-instructions ?disabled=${panel.busy || problem !== null || !panel.name.trim()}>${panel.busy ? t("instr.saving") : t("common.save")}</button></div>
      </form>
    </section></div>`;
}
