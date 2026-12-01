// weekly-summary (lanes/weekly-summary.md): "I don't remember what Tallis did for me, so I forget to use it." One "Your
// week" card, shown once on the first open after the week ends (the cell decides: GET /chat/week, cell/server/week.mjs).
// One large line first, picked by the cell's fixed code from counts only; then the plain list: the jobs Tallis finished
// (the customer's own words), the drafts approved, what was sent with its receipt, and what still waits. No streaks, no
// ranking, no time saved, no share or download (decision 12b): the names stay in the cell.
import { html, nothing } from "lit";
import { icon } from "./view-common";
import { locale, t } from "./i18n.ts";
import type { WeekHighlight, WeekView } from "./week-view.ts";
export type { WeekHighlight, WeekItem, WeekView } from "./week-view.ts";

export function highlightLine(h: WeekHighlight): string {
  if (h.kind === "drafts") return t("week.highlight.drafts", h.count);
  if (h.kind === "sent") return t(h.noun === "messages" ? "week.highlight.messages" : h.noun === "invitations" ? "week.highlight.invitations" : "week.highlight.actions", h.count);
  return t("week.highlight.jobs", h.count);
}

// "5 – 11 Oct": the week's Monday to its Sunday, in the reader's own language and the week's own zone.
function span(week: WeekView): string {
  const format = new Intl.DateTimeFormat(locale(), { day: "numeric", month: "short", timeZone: week.timeZone });
  try { return format.formatRange(new Date(week.start), new Date(Date.parse(week.end) - 1)); } catch { return format.format(new Date(week.start)); }
}

const day = (s: string, timeZone: string) => new Intl.DateTimeFormat(locale(), { weekday: "short", timeZone }).format(new Date(s));
const more = (shown: number, all: number) => (all > shown ? html`<li class="week-more">${t("week.more", all - shown)}</li>` : nothing);

export function weekCard(week: WeekView, onClose: () => void) {
  const waits = week.waiting.cards + week.waiting.help > 0;
  return html`<section class="week-card" data-week-card=${week.id} aria-label=${t("week.title")}>
    <header class="week-head"><p class="week-highlight" data-week-highlight>${highlightLine(week.highlight)}</p>
      <button type="button" class="icon-button" data-week-close aria-label=${t("common.close")} title=${t("common.close")} @click=${onClose}>${icon("x")}</button></header>
    <p class="card-note" data-week-dates>${span(week)}</p>
    <h3 class="week-label">${t("week.done", week.jobsDone)}</h3>
    <ul class="week-list" data-week-jobs>${week.jobs.map((j) => html`<li><span>${j.title ?? t("week.aJob")}</span><span class="week-day">${day(j.at, week.timeZone)}</span></li>`)}${more(week.jobs.length, week.jobsDone)}</ul>
    ${week.sent ? html`<h3 class="week-label">${t("week.sent", week.sent)}</h3>
      <ul class="week-list" data-week-sends>${week.sends.map((s) => html`<li><span>${s.title ?? t("week.aJob")}</span><span class="week-day">${day(s.at, week.timeZone)}</span></li>`)}${more(week.sends.length, week.sent)}</ul>` : nothing}
    ${week.draftsApproved ? html`<p class="week-line" data-week-drafts>${t("week.drafts", week.draftsApproved)}</p>` : nothing}
    ${waits ? html`<p class="week-line week-waits" data-week-waits>${t("week.waits", week.waiting.cards, week.waiting.help)}</p>` : nothing}
  </section>`;
}
