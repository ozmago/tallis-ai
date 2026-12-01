import { html, nothing, type TemplateResult } from "lit";
import { icon } from "./view-common";
import { t } from "./i18n.ts";










export type AccountMenuState = {
  open: boolean;
  tallisTools?: boolean;
  status: "offline" | "paused" | "ok";
  plan: TemplateResult | typeof nothing;
  inviteUrl: string | null;
  destination: string;
};
export type AccountMenuActions = {
  toggle(open: boolean): void;
  agents(): void;
  tables(): void;
  connections(): void;
  email(): void;
  feedback(): void;
  settings(): void;
  logOut(): void;
};

const STATUS_WORD = { offline: "shell.rail.reconnecting", paused: "shell.rail.stopped", ok: "shell.rail.connected" } as const;

export function accountMenu(s: AccountMenuState, a: AccountMenuActions) {
  const on = (where: string) => (s.destination === where ? "active" : "");
  const run = (fn: () => void) => () => { a.toggle(false); fn(); };
  return html`<footer class="account" data-account>
    <div class="account-menu" role="menu" aria-label=${t("accountMenu.label")} data-account-menu ?hidden=${!s.open}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();   // the drawer around it stays open (drawer-tasks)
        a.toggle(false);
        (event.currentTarget as HTMLElement).closest("footer")?.querySelector<HTMLElement>("[data-account-open]")?.focus();   // focus back on Account
      }}>
      ${s.plan === nothing ? nothing : html`<div class="account-plan" data-account-plan>${s.plan}</div>`}
      ${s.tallisTools === false ? nothing : html`<button type="button" role="menuitem" class="button quiet ${on("tables")}" data-open-tables @click=${run(a.tables)}>${icon("table", 16)}<span>${t("shell.nav.tables")}</span></button>
      <button type="button" role="menuitem" class="button quiet ${on("connections")}" data-open-connections @click=${run(a.connections)}>${icon("plug", 16)}<span>${t("shell.nav.connections")}</span></button>
      <button type="button" role="menuitem" class="button quiet" data-open-email @click=${run(a.email)}>${icon("mail", 16)}<span>${t("shell.rail.email")}</span></button>`}
      ${s.inviteUrl ? html`<a role="menuitem" class="button quiet" data-invite href=${s.inviteUrl} target="_blank" rel="noopener" @click=${() => a.toggle(false)}>${icon("user-plus", 16)}<span>${t("shell.rail.invite")}</span></a>` : nothing}
      <button type="button" role="menuitem" class="button quiet" data-open-feedback data-founder-link @click=${run(a.feedback)}>${icon("message-circle", 16)}<span>${t("shell.feedback.title")}</span></button>
      <button type="button" role="menuitem" class="button quiet ${on("settings")}" data-open-settings data-testid="open-settings" aria-current=${s.destination === "settings" ? "page" : nothing} @click=${run(a.settings)}>${icon("settings", 16)}<span>${t("settings.title")}</span></button>
      <button type="button" role="menuitem" class="button quiet" data-log-out @click=${run(a.logOut)}>${icon("log-out", 16)}<span>${t("shell.rail.logOut")}</span></button>
    </div>
    <div class="account-row">
      <button type="button" class="button quiet account-open" data-account-open aria-haspopup="menu" aria-expanded=${s.open ? "true" : "false"} title=${t("accountMenu.label")}
        @click=${() => a.toggle(!s.open)}>
        <span class="account-avatar">${icon("user", 16)}</span>
        <span class="account-words"><strong>${t("accountMenu.title")}</strong>${s.status === "ok" ? nothing : html`<small class="mode-line ${s.status}" data-mode-line>${t(STATUS_WORD[s.status])}</small>`}</span>
      </button>
      <button type="button" class="button quiet account-settings" data-rail-settings aria-label=${t("settings.title")} title=${t("settings.title")} aria-current=${s.destination === "settings" ? "page" : nothing} @click=${run(a.settings)}>${icon("settings", 16)}<span>${t("settings.title")}</span></button>
    </div>
  </footer>
  ${s.open ? html`<button type="button" class="button quiet agent-menu-scrim" aria-label=${t("agents.closeMenu")} tabindex="-1" @click=${() => a.toggle(false)}></button>` : nothing}`;
}
