// i18n-es (lane i18n-es, 2026-10-14): every word the chat shows comes from one catalog per language, src/locales/<code>.ts.
// English is the source; another language is one more file there (Vite finds it, no other change). The language is the
// one the customer picked in Settings (kept by their cell, so every device follows), else this device's browser
// language when a catalog has it, else English. Node (unit tests) loads English only.
import en, { type Messages } from "./locales/en.ts";

export type { Messages } from "./locales/en.ts";
export type Lang = string;
type Args<K extends keyof Messages> = Messages[K] extends (...args: infer A) => string ? A : [];

// Each catalog file's default export, by its file name. A catalog may leave a key out; English fills it.
let found: Record<string, Partial<Messages>> = {};
try {
  found = import.meta.glob("./locales/*.ts", { eager: true, import: "default" }) as Record<string, Partial<Messages>>;
} catch { /* not built by Vite (node tests): English only */ }
const CATALOGS: Record<string, Partial<Messages>> = { en };
for (const [path, catalog] of Object.entries(found)) {
  const code = /\/([a-z]{2,3})\.ts$/.exec(path)?.[1];
  if (code && catalog) CATALOGS[code] = catalog;
}

// The languages on offer, English first. Each names itself in its own catalog ("Español").
export const LANGUAGES: readonly Lang[] = ["en", ...Object.keys(CATALOGS).filter((code) => code !== "en").sort()];
export const languageName = (code: Lang) => tIn(code, "lang.name");

// The first of the browser's languages that has a catalog ("es-MX" picks es), else English.
export function browserLang(preferred: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages ?? [navigator.language]): Lang {
  for (const tag of preferred) {
    const code = String(tag).toLowerCase().split("-")[0]!;
    if (CATALOGS[code]) return code;
  }
  return "en";
}
export const known = (code: unknown): code is Lang => typeof code === "string" && Object.hasOwn(CATALOGS, code);

// This device remembers the last language, so the page opens in it before the cell answers (a convenience: storage that
// throws just starts from the browser's language).
const LANG_KEY = "tallis.lang";
function storedLang(): Lang | null {
  try { const value = localStorage.getItem(LANG_KEY); return known(value) ? value : null; } catch { return null; }
}

let current: Lang = storedLang() ?? browserLang();
const listeners = new Set<() => void>();
export const lang = () => current;
// Intl's locale for dates and numbers in the current language.
export const locale = () => (current === "en" ? undefined : current);

export function setLang(code: Lang, remember = true): boolean {
  if (!known(code)) return false;
  if (remember) { try { localStorage.setItem(LANG_KEY, code); } catch { /* this page only */ } }
  if (code === current) return false;
  current = code;
  if (typeof document !== "undefined") document.documentElement.lang = code;
  for (const listener of listeners) listener();
  return true;
}
export function onLangChange(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); }
if (typeof document !== "undefined") document.documentElement.lang = current;

// The words for `key` in the current language (English when the catalog lacks it).
export function t<K extends keyof Messages>(key: K, ...args: Args<K>): string {
  const value = (CATALOGS[current]?.[key] ?? en[key]) as string | ((...a: unknown[]) => string);
  return typeof value === "function" ? value(...args) : value;
}

// A plain-string key in one given language (the switch names each language in its own words).
export function tIn(code: Lang, key: { [K in keyof Messages]: Messages[K] extends string ? K : never }[keyof Messages]): string {
  return (CATALOGS[code]?.[key] ?? en[key]) as string;
}
