// lanes/country.md step 3: the cell's Chromium shows the tenant's own time zone and language, so a site sees the
// same place in the page as in the exit IP. Without it every cell's page said UTC and en-US (found 2026-10-02).
//
// The entrypoint runs this file with the config path and puts the three lines it prints into supervisord's
// environment for Chromium (TZ, --lang, --accept-lang). Each value is checked against a strict pattern before it
// is printed, because supervisord pastes it into Chromium's command line. A value that is present and wrong stops the
// cell (exit 64), never a silent fallback: a cell in the wrong place is worse than a cell that does not start.

import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export const DEFAULT_TIME_ZONE = "UTC";   // a config with no zone (from before the country lane); every start writes one
export const DEFAULT_LANGUAGE = "en";

const COUNTRY = /^[A-Z]{2}$/;
const LANGUAGE = /^[a-z]{2,3}$/;
const ZONE = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+){0,2}$/;

// A code the ICU data names: an assigned region (ZZ is "Unknown Region", an unassigned code comes back as itself).
const REGIONS = new Intl.DisplayNames(["en"], { type: "region" });
const LANGUAGES = new Intl.DisplayNames(["en"], { type: "language" });

export function validCountry(value) {
  if (typeof value !== "string" || !COUNTRY.test(value)) return false;
  const name = REGIONS.of(value);
  return name !== value && name !== "Unknown Region";
}

export function validLanguage(value) {
  return typeof value === "string" && LANGUAGE.test(value) && LANGUAGES.of(value) !== value;
}

// An IANA name that this Node's time zone data knows (the same ICU data family Chromium ships), in its own case: TZ is
// case sensitive for Chromium, so "asia/dubai" is refused rather than shown as UTC (review 1).
const ZONES = new Set(Intl.supportedValuesOf("timeZone"));
export function validTimeZone(value) {
  if (typeof value !== "string" || value.length > 64 || !ZONE.test(value)) return false;
  let resolved;
  try {
    resolved = new Intl.DateTimeFormat("en", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return false;
  }
  if (ZONES.has(value) || resolved === value) return true;
  const lower = value.toLowerCase();
  return resolved.toLowerCase() !== lower && ![...ZONES].some((zone) => zone.toLowerCase() === lower);
}

export class LocaleError extends Error {}

// { timeZone, lang, acceptLang } for Chromium. Absent values take the defaults (configs from before the country lane):
// the zone DEFAULT_TIME_ZONE, the language DEFAULT_LANGUAGE, and no country means a language with no region. A value
// that is present and not valid throws LocaleError. `saved`: the Settings language (customerLanguage below).
export function browserLocale(config, saved = null) {
  const has = (key) => config?.[key] !== undefined;
  if (has("timeZone") && !validTimeZone(config.timeZone)) throw new LocaleError("config.timeZone is not an IANA time zone");
  if (has("country") && !validCountry(config.country)) throw new LocaleError("config.country is not an ISO 3166-1 alpha-2 code in upper case");
  if (has("language") && !validLanguage(config.language)) throw new LocaleError("config.language is not an ISO 639-1 code in lower case");
  const timeZone = has("timeZone") ? config.timeZone : DEFAULT_TIME_ZONE;
  const language = customerLanguage(saved, config?.language) ?? DEFAULT_LANGUAGE;
  const country = has("country") ? config.country : undefined;
  return { timeZone, ...languageFlags(language, country) };
}

// --lang and --accept-lang for a language and the tenant's country (none: the language alone).
export function languageFlags(language, country) {
  const lang = country ? `${language}-${country}` : language;
  return { lang, acceptLang: country ? `${lang},${language}` : language };
}

// first-minute (2026-10-15, BUGS R-SC4): the browser speaks the customer's language, never one guessed from the exit IP.
// `saved` is the Settings language (language.mjs: { lang, chosen }). A language the customer picked in Settings wins;
// else the record's language (config.language, the host's --language); else the language their own device reported to
// the chat; else none (the caller's default).
export function customerLanguage(saved, recordLanguage) {
  if (saved?.chosen === true && validLanguage(saved.lang)) return saved.lang;
  if (validLanguage(recordLanguage)) return recordLanguage;
  if (validLanguage(saved?.lang)) return saved.lang;
  return null;
}

// The Settings language file, or null. Customer data: a missing or broken file never stops the cell. The entrypoint reads
// it as root, so never through a link and never a file that is not a small plain file.
export function readSavedLanguage(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 4096) return null;
    const value = JSON.parse(readFileSync(fd, "utf8"));
    return value && typeof value === "object" ? { lang: value.lang, chosen: value.chosen === true } : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

// CLI: browser-locale.mjs <config.json> [<language.json>] prints four lines: the zone, --lang, --accept-lang and the
// country (an empty line for none).
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    const config = JSON.parse(readFileSync(process.argv[2], "utf8"));
    const { timeZone, lang, acceptLang } = browserLocale(config, process.argv[3] ? readSavedLanguage(process.argv[3]) : null);
    process.stdout.write(`${timeZone}\n${lang}\n${acceptLang}\n${config.country ?? ""}\n`);
  } catch (error) {
    process.stderr.write(`cell browser locale: ${error instanceof LocaleError ? error.message : "config.json is not readable JSON"}\n`);
    process.exit(64);
  }
}
