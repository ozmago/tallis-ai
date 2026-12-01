import { html, type TemplateResult } from "lit";
import type { LoadState } from "./types";
import { locale, t } from "./i18n.ts";

export const relativeTime = (value: number | null) => {
  if (!value) return t("view.notChecked");
  const seconds = Math.round((value - Date.now()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
  if (Math.abs(seconds) < 60) return formatter.format(seconds, "second");
  const minutes = Math.round(seconds / 60);
  if (Math.abs(minutes) < 60) return formatter.format(minutes, "minute");
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return formatter.format(hours, "hour");
  return formatter.format(Math.round(hours / 24), "day");
};
// One decimal: English as before (toFixed), another language in its own digits ("1,5 MB").
const oneDecimal = (value: number) => {
  const code = locale();
  return code ? new Intl.NumberFormat(code, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value) : value.toFixed(1);
};
export const formatBytes = (bytes: number) => bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${oneDecimal(bytes / 1024)} KB` : bytes < 1073741824 ? `${oneDecimal(bytes / 1048576)} MB` : `${oneDecimal(bytes / 1073741824)} GB`;

export function loadMessage<T>(state: LoadState<T>, empty: string, retry: () => void): TemplateResult | null {
  if (state.phase === "loading" && !(state.data as any)?.length) return html`<div class="view-state"><span class="spinner" aria-hidden="true"></span><p>${t("common.loading")}</p></div>`;
  if (state.phase === "empty") return html`<div class="view-state"><p>${empty}</p></div>`;
  if (state.phase === "unavailable" || state.phase === "error") return html`<div class="view-state error"><h2>${state.phase === "unavailable" ? t("view.unavailable") : t("view.couldNotLoad")}</h2><p>${state.message}</p><button class="button secondary" @click=${retry}>${t("common.tryAgain")}</button></div>`;
  return null;
}

// design pass (kd-d4): the page's title, with what waits for the person first (a card to approve, a help to give).
export const pageTitle = (name: string, waits: "card" | "help" | null) => waits === "help" ? t("title.help", name) : waits === "card" ? t("title.card", name) : name;

export const icon = (name: string, size = 18) => html`<i data-lucide=${name} data-icon-size=${String(size)} aria-hidden="true"></i>`;

// phone-qa: Refresh on a list keeps its rows on screen and Reload often brings back the same page, so a tap looked dead.
// Each tap turns the button's icon once (a short fade with reduced motion): the customer sees the tap worked.
export const turnOnce = (event: Event) => {
  const button = event.currentTarget as HTMLElement;
  button.classList.remove("turning"); void button.offsetWidth; button.classList.add("turning");
};
export const turnEnd = (event: Event) => (event.currentTarget as HTMLElement).classList.remove("turning");
export const refreshButton = (onRefresh: () => void) => html`<button type="button" class="icon-button turns" title=${t("common.refresh")} aria-label=${t("common.refresh")}
  @click=${(event: Event) => { turnOnce(event); onRefresh(); }} @animationend=${turnEnd}>${icon("refresh-cw")}</button>`;
