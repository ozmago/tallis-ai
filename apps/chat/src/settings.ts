// ui-simplify U5 (Sally's call, 2026-10-16: "too much going on"): Settings in five sections like ChatGPT's. On a phone
// (or a narrow column) a list of the sections first, one tap opens one with a Back; wider, tabs on the left and the
// section beside them. The sections' own parts stay where they were (your-data.ts, notifications.ts ...).
import { nativeCompanion } from "./native-companion.ts";
import { html, nothing } from "lit";
import { t } from "./i18n.ts";
import { icon } from "./view-common";

type MessageKey = Parameters<typeof t>[0];
export type SettingsTab = "general" | "plan" | "data" | "sites" | "account";
export const SETTINGS_TABS: ReadonlyArray<{ id: SettingsTab; label: MessageKey; icon: string }> = [
  { id: "general", label: "settings.tab.general", icon: "sliders-horizontal" },
  { id: "plan", label: "settings.tab.plan", icon: "credit-card" },
  { id: "data", label: "settings.tab.data", icon: "shield" },
  { id: "sites", label: "settings.tab.sites", icon: "plug" },
  { id: "account", label: "settings.tab.account", icon: "user" },
];
export const isSettingsTab = (value: unknown): value is SettingsTab => SETTINGS_TABS.some((tab) => tab.id === value);

// install (bug-install-banner-covers-chat): present while Chrome says the app can be installed; the novice looked for it
// in Settings and in the task menu, never in the account menu.
export type SettingsActions = { pick(tab: SettingsTab | null): void; install?: (() => void) | null };

// `open`: the section the person picked, or null (a phone shows the list; wider shows General).
export function settingsView(open: SettingsTab | null, sections: Record<SettingsTab, unknown>, a: SettingsActions, allowed: readonly SettingsTab[] = SETTINGS_TABS.map(tab => tab.id)) {
  const tabs = SETTINGS_TABS.filter(tab => allowed.includes(tab.id) && !(nativeCompanion() && tab.id === "plan"));
  const selected = open && tabs.some(tab => tab.id === open) ? open : null;
  const shown = selected ?? tabs[0]!.id;
  const label = SETTINGS_TABS.find((tab) => tab.id === shown)!.label;
  return html`<section class="management-view settings-view ${selected ? "picked" : ""}" data-settings-view data-testid="settings">
    <header class="view-header"><div><h1>${t("settings.title")}</h1></div>${a.install ? html`<button type="button" class="button secondary small" data-install-app data-settings-install @click=${a.install}>${icon("download", 16)}<span>${t("settings.install")}</span></button>` : nothing}</header>
    <div class="settings-layout">
      <nav class="settings-tabs" aria-label=${t("settings.title")} data-settings-tabs>${tabs.map((tab) => html`<button type="button" class="button quiet" data-settings-tab=${tab.id}
        aria-current=${tab.id === shown ? "page" : nothing} @click=${() => a.pick(tab.id)}>${icon(tab.icon, 16)}<span>${t(tab.label)}</span>${icon("chevron-right", 16)}</button>`)}</nav>
      <div class="settings-panel" data-settings-panel=${shown}>
        <button type="button" class="button quiet small settings-back" data-settings-back @click=${() => a.pick(null)}>${icon("arrow-left", 16)}<span>${t("settings.title")}</span></button>
        <h2 class="settings-panel-title">${t(label)}</h2>
        ${sections[shown]}
      </div>
    </div>
  </section>`;
}
