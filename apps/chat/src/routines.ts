import { html, nothing } from "lit";
import type { LoadState, RoutineView } from "./types";
import { icon, loadMessage } from "./view-common.ts";
import { everyWords, triggerWords } from "./workspace-state.ts";
import { locale, t } from "./i18n.ts";

// Lane routines (2026-10-14, contract 7w): "Every Monday I want Tallis to do this for me, without me asking again." The
// tab lists what Tallis does on its own: each repeat (its times, its job in the agent's words, the next run, the last
// run's line) with Pause or Resume and Delete, and each check back that waits, with Cancel. Repeats are made in the chat
// (the chip under an answer). Phone first (decisions 52, 56).
// Lane routine-triggers (2026-10-15): "When a new mail from my landlord arrives, deal with it" / "Tell me when this page
// changes." New routine opens a short form: what to do (the customer's own words), and when: a mail arrives (from, says)
// or a page changes. Its card says the trigger in plain words and the last time it started.

export type RoutineForm = { open: boolean; text: string; on: "mail" | "page"; from: string; words: string; url: string; pending: boolean; error: string };
export const newRoutineForm = (): RoutineForm => ({ open: false, text: "", on: "mail", from: "", words: "", url: "", pending: false, error: "" });
export type RoutinesActions = {
  retry(): void; act(row: RoutineView, action: "pause" | "resume" | "delete"): void;
  openForm(open: boolean): void; setForm(patch: Partial<RoutineForm>): void; save(): void;
};

// The customer's own zone as their browser reports it: a routine in another zone names its zone.
const ownZone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };

const when = (iso: string, timeZone: string | null) => {
  try { return new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", ...(timeZone ? { timeZone } : {}) }).format(new Date(iso)); }
  catch { return new Date(iso).toLocaleString(); }
};

function status(row: RoutineView): string {
  if (row.state === "paused") return t("routines.paused");
  if (row.state === "running") return t("routines.running");
  if (row.kind === "trigger") return row.firedAt ? t("routines.fired", when(row.firedAt, null)) : row.trigger?.on === "page" ? t("routines.pageNote") : t("routines.waitingMail");
  return row.nextAt ? t("routines.next", when(row.nextAt, row.every?.timeZone ?? null)) : "";
}

const ready = (form: RoutineForm) => !!form.text.trim() && (form.on === "page" ? !!form.url.trim() : !!(form.from.trim() || form.words.trim()));
const value = (event: Event) => (event.currentTarget as HTMLInputElement | HTMLTextAreaElement).value;

function routineForm(form: RoutineForm, actions: RoutinesActions) {
  const choice = (on: RoutineForm["on"], label: string) => html`<button type="button" role="radio" class="chip" data-routine-on=${on} aria-checked=${form.on === on ? "true" : "false"}
    @click=${() => actions.setForm({ on, error: "" })}>${label}</button>`;
  return html`<form class="routine-form" data-routine-form @submit=${(event: SubmitEvent) => { event.preventDefault(); if (ready(form) && !form.pending) actions.save(); }}>
    <label>${t("routines.formWhat")}<textarea rows="2" maxlength="1000" data-routine-what .value=${form.text} @input=${(e: Event) => actions.setForm({ text: value(e) })}></textarea></label>
    <div class="routine-on" role="radiogroup" aria-label=${t("routines.formWhen")}>${choice("mail", t("routines.onMail"))}${choice("page", t("routines.onPage"))}</div>
    ${form.on === "mail" ? html`
      <label>${t("routines.formFrom")}<input type="text" maxlength="200" autocomplete="off" data-routine-from placeholder=${t("routines.formFromHint")} .value=${form.from} @input=${(e: Event) => actions.setForm({ from: value(e) })}></label>
      <label>${t("routines.formSays")}<input type="text" maxlength="200" autocomplete="off" data-routine-words placeholder=${t("routines.formSaysHint")} .value=${form.words} @input=${(e: Event) => actions.setForm({ words: value(e) })}></label>
      <p class="routine-note muted">${t("routines.mailNote")}</p>`
    : html`
      <label>${t("routines.formPage")}<input type="text" inputmode="url" maxlength="2000" autocomplete="off" autocapitalize="off" data-routine-url placeholder=${t("routines.formPageHint")} .value=${form.url} @input=${(e: Event) => actions.setForm({ url: value(e) })}></label>
      <p class="routine-note muted">${t("routines.pageNote")}</p>`}
    ${form.error ? html`<p class="form-error" role="alert">${form.error}</p>` : nothing}
    <div class="routine-actions">
      <button type="submit" class="button primary" data-routine-save ?disabled=${form.pending || !ready(form)}>${t("common.save")}</button>
      <button type="button" class="button quiet" data-routine-form-cancel @click=${() => actions.openForm(false)}>${t("common.cancel")}</button>
    </div>
  </form>`;
}

export function routinesView(state: LoadState<readonly RoutineView[]>, pending: string | null, error: string, actions: RoutinesActions, form: RoutineForm = newRoutineForm()) {
  const message = loadMessage(state, "", actions.retry);
  const empty = state.phase === "empty" || (state.phase === "ready" && state.data.length === 0);
  const zone = ownZone();
  return html`<section class="management-view routines-view" data-routines><header class="view-header"><div><h1>${t("routines.title")}</h1></div>
      ${form.open ? nothing : html`<button type="button" class="button secondary" data-routine-new @click=${() => actions.openForm(true)}>${icon("plus", 16)}<span>${t("routines.new")}</span></button>`}</header>
    ${form.open ? routineForm(form, actions) : nothing}
    ${error ? html`<p class="decision warn" role="alert">${error}</p>` : nothing}
    ${empty ? (form.open ? nothing : html`<div class="view-state" data-routines-empty><p>${t("routines.empty")}</p><p class="muted">${t("routines.emptyHint")}</p></div>`)
      : message ?? html`<ul class="routine-list">${state.data.map((row) => {
        const repeat = row.kind === "repeat" && row.every;
        const lasting = repeat || (row.kind === "trigger" && row.trigger);
        const head = repeat ? `${everyWords(row.every!)}${row.every!.timeZone !== zone ? ` (${row.every!.timeZone})` : ""}`
          : row.kind === "trigger" && row.trigger ? triggerWords(row.trigger) : t("routines.checkBack");
        const busy = pending === row.routineId;
        return html`<li class="routine-card" data-routine=${row.routineId} data-routine-state=${row.state} data-routine-kind=${row.kind}>
          <p class="routine-when">${head}</p>
          <p class="routine-text">${row.text}</p>
          ${status(row) ? html`<p class="routine-next muted">${status(row)}</p>` : nothing}
          ${row.lastLine ? html`<p class="routine-last muted">${t("routines.last", row.lastLine)}</p>` : nothing}
          <div class="routine-actions">
            ${lasting ? html`<button type="button" class="chip" data-routine-toggle ?disabled=${busy} @click=${() => actions.act(row, row.state === "paused" ? "resume" : "pause")}>${row.state === "paused" ? t("routines.resume") : t("routines.pause")}</button>` : nothing}
            <button type="button" class="chip" data-routine-delete ?disabled=${busy || (!lasting && row.state === "running")} @click=${() => actions.act(row, "delete")}>${lasting ? t("routines.delete") : t("common.cancel")}</button>
          </div></li>`;
      })}</ul>`}
  </section>`;
}
