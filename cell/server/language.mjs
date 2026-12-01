// i18n-es (lane i18n-es, 2026-10-14): the language of this customer's Tallis, kept by the cell so every device, the
// words the cell shows and Tallis's answers follow it. Kept in /data/conversations/language.json: { lang, chosen }.
// `chosen` is true once the customer picked it in Settings; until then the chat reports its browser's language, and a
// pick always wins over a browser. No customer text.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { DATA_ROOT } from "./your-data.mjs";

export const LANGUAGE_ROUTE = "/settings/language";
// A language code as the chat's catalogs name them ("en", "es"); the chat shows English for one it has no file for.
const CODE = /^[a-z]{2,3}$/;

export class LanguageStore {
  constructor({ dir = join(DATA_ROOT, "conversations") } = {}) {
    this.file = join(dir, "language.json");
  }

  // { lang, chosen }: lang is null until the chat said one.
  get() {
    const { lang, chosen } = this.state();
    return { lang, chosen };
  }

  // Also `told`: the language the sign-in site last confirmed for the account (review F3: told again until it is).
  state() {
    try {
      const value = JSON.parse(readFileSync(this.file, "utf8"));
      if (value && CODE.test(value.lang)) return { lang: value.lang, chosen: value.chosen === true, told: CODE.test(value.told ?? "") ? value.told : null };
    } catch { /* none yet */ }
    return { lang: null, chosen: false, told: null };
  }

  write(value) {
    mkdirSync(dirname(this.file), { recursive: true });
    const temporary = `${this.file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temporary, this.file);
  }

  // The sign-in site took `lang` (a later change is told again).
  markTold(lang) {
    const now = this.state();
    if (now.lang === lang) this.write({ lang: now.lang, chosen: now.chosen, told: lang });
  }

  // { lang, chosen? }: a browser's language never replaces a pick.
  set(change) {
    if (!change || typeof change !== "object" || !CODE.test(change.lang ?? "")) throw Object.assign(new Error("a language is a code like \"es\""), { statusCode: 400 });
    const now = this.state();
    const chosen = change.chosen === true;
    if (now.chosen && !chosen) return { lang: now.lang, chosen: now.chosen };
    this.write({ lang: change.lang, chosen, told: now.told });
    return { lang: change.lang, chosen };
  }
}

// GET answers { lang, chosen }; PUT { lang, chosen } answers the same after the change. `tell(lang)`, when given, tells
// the sign-in site (so the account's mails and notifications follow it) and resolves true when it took it; until then
// every GET or PUT tells it again (review F3: a failed call or a missing token is not the end). Never awaited.
// `changed()`, when given, runs after each saved PUT (first-minute: the cell's browser takes the language; never awaited).
export async function languageRoute(request, response, { languages, readJson, send, tell = null, changed = null }) {
  const tellIfNeeded = () => {
    if (!tell) return;
    const now = languages.state();
    if (!now.lang || now.told === now.lang) return;
    Promise.resolve().then(() => tell(now.lang)).then((took) => { if (took === true) languages.markTold(now.lang); }, () => {});
  };
  try {
    if (request.method === "GET") { const view = languages.get(); tellIfNeeded(); return send(response, 200, view); }
    if (request.method === "PUT") {
      const after = languages.set(await readJson(request));
      tellIfNeeded();
      try { changed?.(); } catch { /* the language is saved; the browser takes it at its next start */ }
      return send(response, 200, after);
    }
    return send(response, 405, { error: "method not allowed" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    return send(response, status, { error: status === 500 ? "the language could not be saved" : error.message });
  }
}
