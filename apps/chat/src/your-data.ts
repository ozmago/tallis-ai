




import { html, nothing } from "lit";
import type { AccessLogEntry } from "@tallis/contracts";
import { BACKUP_LINE } from "./undo";
import { icon } from "./view-common";
import { CONSENT_LINE } from "./recorder";
import { LANGUAGES, lang, languageName, locale, t, tIn, type Lang } from "./i18n.ts";

// Who sees what (audit rows D1, D2, F1, A10, F8). "Can" = possible, not done routinely. Words in the catalogs (i18n.ts).
type Seen = "yes" | "can" | "no";
export const WHO_SEES: ReadonlyArray<readonly [Parameters<typeof t>[0], Seen, Seen, Seen, Seen]> = [
  ["data.row.chats", "yes", "can", "yes", "no"],
  ["data.row.pages", "yes", "can", "yes", "no"],
  ["data.row.passwords", "yes", "can", "no", "no"],
  ["data.row.signins", "yes", "can", "no", "no"],
  ["data.row.card", "yes", "no", "no", "yes"],
];
export const WHO_COLUMNS = ["data.who.you", "data.who.team", "data.whoAi", "data.who.stripe"] as const;

// The approved lines, in the order a person asks about them.
export const DATA_LINES = [
  "data.line.password",   // QW14: true beside "Tallis team: Can" (legal-short wording: our AI never sees them)
  "data.line.saved",
  "data.lineAi",

  "data.line.voice",

  "data.line.calls",
  "data.line.train",
  "data.line.brave",
  "data.line.team",
  "data.line.fix",
  "data.line.backups",
  "data.line.trackers",
] as const;



export type DeleteStep = "idle" | "confirm" | "deleting" | "done" | "closed";
export type YourDataPanel = {
  log: AccessLogEntry[] | null;     // null: not loaded yet
  logError: string;
  exporting: boolean;
  // ND5: the zip was handed to the browser (the page cannot see the save itself, so the line says where to look).
  downloaded?: boolean;
  step: DeleteStep;
  error: string;
  // loop-self-bugs: Send problem reports (null: not loaded, or an older cell without it), saving, could not save.
  problems?: boolean | null;
  problemsBusy?: boolean;
  problemsError?: string;
  // product-analytics: Share usage counts (stats.ts), on unless this account turned it off on this device.
  stats?: boolean;
};
export const newYourDataPanel = (): YourDataPanel => ({ log: null, logError: "", exporting: false, step: "idle", error: "", problems: null, problemsBusy: false, problemsError: "" });
export type YourDataActions = {
  download(): void; askDelete(): void; cancelDelete(): void; confirmDelete(): void; reload(): void; retryLog(): void;
  setProblems?(on: boolean): void;
  setStats?(on: boolean): void;
};

// b3: while the zip is made the button stays readable with a spinner (aria-busy, not greyed: the laptop judge read a
// greyed "Preparing download" as Deleting); a tap then does nothing. ND5: Download stays usable while a delete is asked (a person downloads before they delete) and goes once the delete
// starts (a greyed Download beside Deleting read as "can I still save?", b2 novice judge); once the zip is handed over
// one line under the buttons says where it went. Sign-in-configured cells close the account; standalone native cells
// reset the assistant. The confirmation follows the configured path, independently of the runtime.
export function dataControls(panel: YourDataPanel, a: YourDataActions, capability: { exportData: boolean; deleteData: boolean; native?: boolean; accountClosure?: boolean } = {exportData:true,deleteData:true}) {
  return html`<div class="inline-actions">
    ${capability.exportData && (panel.step === "idle" || panel.step === "confirm") ? html`<button type="button" class="button secondary" data-export-everything aria-disabled=${panel.exporting ? "true" : nothing} aria-busy=${panel.exporting ? "true" : nothing} @click=${() => { if (!panel.exporting) a.download(); }}>${panel.exporting ? html`<span class="spinner" aria-hidden="true"></span>` : icon("download", 16)}<span>${panel.exporting ? t("data.preparing") : t("data.downloadAll")}</span></button>` : nothing}
    ${capability.deleteData && panel.step === "idle" ? html`<button type="button" class="button quiet danger-text" data-delete-everything @click=${() => a.askDelete()}>${icon("trash-2", 16)}<span>${t("data.deleteAll")}</span></button>` : nothing}
  </div>${capability.exportData && panel.downloaded && !panel.exporting && (panel.step === "idle" || panel.step === "confirm") ? html`<p class="muted data-downloaded" role="status" data-export-started>${t("data.downloadStarted")}</p>` : nothing}${capability.deleteData ? deleteBlock(panel,a,capability.native === true,capability.accountClosure === true) : nothing}`;
}

// product-analytics: the switch for our own usage counts, with its one line (what they hold).
function statsRow(panel: YourDataPanel, a: YourDataActions) {
  if (panel.stats === undefined || !a.setStats) return nothing;
  return html`<div class="problems-setting" data-stats-setting>
      <label class="switch-row"><input type="checkbox" role="switch" data-stats-switch .checked=${panel.stats} @change=${(event: Event) => a.setStats?.((event.currentTarget as HTMLInputElement).checked)}><span>${t("data.stats")}</span></label>
      <p class="muted">${t("data.statsLine")}</p>
    </div>`;
}

// loop-self-bugs: the switch for the cell's generic problem reports, with its one line (what they hold).
function problemsRow(panel: YourDataPanel, a: YourDataActions) {
  if (panel.problems === null || panel.problems === undefined) return nothing;
  return html`<div class="problems-setting" data-problem-reports>
      <label class="switch-row"><input type="checkbox" role="switch" data-problems-switch .checked=${panel.problems} ?disabled=${panel.problemsBusy === true} @change=${(event: Event) => a.setProblems?.((event.currentTarget as HTMLInputElement).checked)}><span>${t("data.problems")}</span></label>
      <p class="muted">${t("data.problemsLine")}</p>
      ${panel.problemsError ? html`<p class="form-error" role="alert">${panel.problemsError}</p>` : nothing}
    </div>`;
}

const when = (at: string) => new Date(at).toLocaleString(locale() ?? [], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

function deleteBlock(panel: YourDataPanel, a: YourDataActions, native = false, accountClosure = false) {
  // b4 (integrator 11:55Z): while Deleting and once Deleted, when this page handed a zip over, one line says where the copy
  // is ("look in": the page cannot see the save); nothing when no zip was handed over.
  const copy = panel.downloaded ? html`<p class="muted" data-delete-copy>${t("data.copyKept")}</p>` : nothing;
  if (panel.step === "closed") return html`<div class="data-delete" role="status" data-account-closed><p>${t("data.accountClosed")}</p></div>`;
  if (panel.step === "done") {
    return html`<div class="data-delete" role="status" data-delete-done><p><strong>${t("data.deleted")}</strong></p>${copy}<button type="button" class="button primary" data-delete-reload @click=${() => a.reload()}>${t("data.startAgain")}</button></div>`;
  }
  if (panel.step === "deleting") {
    return html`<div class="data-delete" role="status" data-delete-deleting><span class="spinner" aria-hidden="true"></span><p>${t("data.deleting")}</p>${copy}</div>`;
  }
  if (panel.step === "confirm") {
    return html`<div class="data-delete confirm" role="alertdialog" aria-labelledby="delete-title" data-delete-confirm>
      <h3 id="delete-title">${t(native && !accountClosure ? "data.deleteAskNative" : "data.deleteAsk")}</h3>
      ${native ? nothing : html`<p>${t("data.deleteKept")}</p>`}<p class="muted">${BACKUP_LINE()}</p>
      ${panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
      <div class="inline-actions"><button type="button" class="button secondary" data-delete-cancel @click=${() => a.cancelDelete()}>${t("common.cancel")}</button><button type="button" class="button danger" data-delete-yes @click=${() => a.confirmDelete()}>${t("data.deleteAll")}</button></div>
    </div>`;
  }
  return nothing;
}







export type PlanLinks = { cancelHref: string; open(kind: "cancel" | "addon"): void; addon?: { line: string; button: string | null } | null };

function planSection(links: PlanLinks) {
  const addon = links.addon;
  return html`<section class="data-section" data-plan-section>
      ${addon ? html`<div class="switch-row" data-plan-addon><span>${addon.line}</span>${addon.button ? html`<button type="button" class="button secondary" data-plan-addon-button @click=${() => links.open("addon")}>${addon.button}</button>` : nothing}</div>` : nothing}
      <div class="inline-actions">
        <a class="button secondary" data-cancel-plan href=${links.cancelHref} target="_blank" rel="noopener" @click=${(event: Event) => { event.preventDefault(); links.open("cancel"); }}>${t("plan.cancel")}</a>
      </div>
    </section>`;
}

// i18n-es: the language switch, "Idioma / Language" in every language on offer (the current one first), so a person
// who landed in the wrong language still finds it. Each choice is named in its own language. The cell keeps the choice
// for the account, so every device, the mails and Tallis's answers follow it.
export type LanguageActions = { choose(code: Lang): void };
export function languageSection(a: LanguageActions, error = "") {
  const now = lang();
  const heading = [...new Set([now, ...LANGUAGES].map((code) => tIn(code, "lang.label")))].join(" / ");
  return html`<section class="data-section language-section" aria-labelledby="language-title" data-language-settings>
      <h2 id="language-title">${heading}</h2>
      <div class="inline-actions" role="group" aria-labelledby="language-title">${LANGUAGES.map((code) => html`<button type="button" class="button ${code === now ? "primary" : "secondary"}" lang=${code} data-language=${code} aria-pressed=${code === now ? "true" : "false"} @click=${() => a.choose(code)}>${languageName(code)}</button>`)}</div>
      ${error ? html`<p class="form-error" role="alert">${error}</p>` : nothing}
    </section>`;
}

// fair-usage: the plan's use in one line at the top (usage-line.ts words).
export type SettingsUsage = { plan: string; words: string; reset: string; free?: string | null };

// ui-simplify U5: Settings > Plan and billing. fair-usage: the plan's use in one line on top.
export function planSettings(usage: SettingsUsage | null, plan: PlanLinks | null) {
  return html`${usage ? html`<p class="settings-usage" data-settings-usage><strong>${usage.plan}</strong>${usage.free ? html`<span data-settings-free>${usage.free}</span>` : nothing}${usage.words ? html`<span data-settings-usage-words>${usage.words}</span>` : nothing}${usage.reset ? html`<span class="muted">${usage.reset}</span>` : nothing}</p>` : nothing}
    ${plan ? planSection(plan) : nothing}
    ${!usage && !plan ? html`<p class="muted" data-plan-none>${t("settings.planNone")}</p>` : nothing}`;
}

// ui-simplify U5: Settings > Data and privacy. Who sees what, Download and Delete everything, then the shared links,
// what Tallis learned (lane memory-learns), Keep track of people, and Opened by our team.
// mobile-polish: recording: the chat records this device (debug-replay); the consent line lives here after the first visit.
export function dataSettings(panel: YourDataPanel, a: YourDataActions, recording = false, shared: unknown = nothing, learned: unknown = nothing, people: unknown = nothing) {
  const log = panel.log;
  return html`<section class="data-section" aria-labelledby="your-data-title" data-your-data>
      <h2 id="your-data-title">${t("data.title")}</h2>
      <table class="who-sees" data-who-sees>
        <thead><tr><th scope="col"><span class="sr-only">${t("data.what")}</span></th>${WHO_COLUMNS.map((c) => html`<th scope="col">${t(c)}</th>`)}</tr></thead>
        <tbody>${WHO_SEES.map(([what, ...cells]) => html`<tr><th scope="row">${t(what)}</th>${cells.map((c) => html`<td class=${c}>${t(`data.${c}`)}</td>`)}</tr>`)}</tbody>
      </table>
      <ul class="data-lines" data-data-lines>${DATA_LINES.map((line) => html`<li>${t(line)}</li>`)}${recording ? html`<li data-recording-setting>${t("data.recording", CONSENT_LINE())}</li>` : nothing}</ul>
      ${statsRow(panel, a)}
      ${dataControls(panel,a)}
      ${panel.step === "idle" && panel.error ? html`<p class="form-error" role="alert">${panel.error}</p>` : nothing}
      ${shared}
      ${learned}
      ${problemsRow(panel, a)}
    </section>
    ${people}
    <section class="data-section" aria-labelledby="access-title" data-access-log>
      <h2 id="access-title" data-access-count>${log === null || panel.logError ? t("data.opened") : t("data.openedCount", log.length)}</h2>
      ${panel.logError ? html`<p class="form-error" role="alert">${panel.logError} <button type="button" class="button quiet small" @click=${() => a.retryLog()}>${t("common.tryAgain")}</button></p>`
        : log === null ? html`<p class="muted">${t("common.loading")}</p>`
        : log.length ? html`<ul class="access-lines">${log.map((e) => html`<li data-access-line><span>${when(e.at)}</span> · ${e.reason}</li>`)}</ul>` : nothing}
      <p class="muted" data-access-limit>${t("data.logLimit")}</p>
    </section>`;
}
