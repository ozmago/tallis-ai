// Copied from OpenClaw (MIT, Copyright (c) 2026 OpenClaw Foundation; see NOTICE):
// extensions/brave/src/brave-web-search-provider.runtime.ts (web mode), brave-web-search-provider.shared.ts
// (country and language checks) and src/agents/tools/web-search-provider-common.ts (freshness, site name).
// Changes for Tallis: web mode only (no LLM-context mode, no configurable base URL, no date range); the key
// is passed in by the caller (the tenant's search_credential), never read from the environment; results
// use `snippet` for Brave's description; the fetch function and the cache are injected. Fields are bounded
// here and NOT wrapped one by one: the caller wraps the whole result, URLs included, in one untrusted-content
// envelope (review RT-02, RT-03).
import { normalizeLowercaseStringOrEmpty, normalizeOptionalString, truncateUtf16Safe } from "./normalization.ts";
import { buildSearchCacheKey, DEFAULT_TIMEOUT_SECONDS, type WebCache } from "./web-cache.ts";

export const BRAVE_BASE_URL = "https://api.search.brave.com";
const BRAVE_SEARCH_ENDPOINT_PATH = "/res/v1/web/search";
export const DEFAULT_SEARCH_COUNT = 5;
export const MAX_SEARCH_COUNT = 10;
export const SEARCH_FRESHNESS = ["day", "week", "month", "year"] as const;
export type SearchFreshness = (typeof SEARCH_FRESHNESS)[number];
const RECENCY_TO_FRESHNESS: Record<SearchFreshness, string> = { day: "pd", week: "pw", month: "pm", year: "py" };

type BraveSearchResult = {
  title?: string;
  url?: string;
  description?: string;
  page_age?: string;
};

type BraveSearchResponse = {
  web?: {
    results?: BraveSearchResult[];
  };
};

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
  published?: string;
  siteName?: string;
}

export interface WebSearchPayload {
  query: string;
  provider: "brave";
  count: number;
  cached?: boolean;
  externalContent: { untrusted: true; source: "web_search"; provider: "brave" };
  results: WebSearchResult[];
}

export interface WebSearchError {
  error: string;
  message: string;
}

const BRAVE_COUNTRY_CODES = new Set([
  "AR", "AU", "AT", "BE", "BR", "CA", "CL", "DK", "FI", "FR", "DE", "GR", "HK", "IN", "ID", "IT", "JP", "KR",
  "MY", "MX", "NL", "NZ", "NO", "CN", "PL", "PT", "PH", "RU", "SA", "ZA", "ES", "SE", "CH", "TW", "TR", "GB",
  "US", "ALL",
]);

const BRAVE_SEARCH_LANG_CODES = new Set([
  "ar", "eu", "bn", "bg", "ca", "zh-hans", "zh-hant", "hr", "cs", "da", "nl", "en", "en-gb", "et", "fi", "fr",
  "gl", "de", "el", "gu", "he", "hi", "hu", "is", "it", "jp", "kn", "ko", "lv", "lt", "ms", "ml", "mr", "nb",
  "pl", "pt-br", "pt-pt", "pa", "ro", "ru", "sr", "sk", "sl", "es", "sv", "ta", "te", "th", "tr", "uk", "vi",
]);

const BRAVE_SEARCH_LANG_ALIASES: Record<string, string> = {
  ja: "jp",
  zh: "zh-hans",
  "zh-cn": "zh-hans",
  "zh-hk": "zh-hant",
  "zh-sg": "zh-hans",
  "zh-tw": "zh-hant",
};

export function normalizeBraveSearchLang(value: string | undefined): string | undefined {
  const lower = normalizeLowercaseStringOrEmpty(value);
  const canonical = BRAVE_SEARCH_LANG_ALIASES[lower] ?? lower;
  return BRAVE_SEARCH_LANG_CODES.has(canonical) ? canonical : undefined;
}

/** Normalize Brave country filter values. */
export function normalizeBraveCountry(value: string | undefined): string | undefined {
  const trimmed = normalizeOptionalString(value);
  if (!trimmed) {
    return undefined;
  }
  const canonical = trimmed.toUpperCase();
  return BRAVE_COUNTRY_CODES.has(canonical) ? canonical : "ALL";
}

const RESULT_URL_MAX_CHARS = 2_048;
export const RESULT_TITLE_MAX_CHARS = 256;
export const RESULT_SNIPPET_MAX_CHARS = 1_000;
const PUBLISHED_PATTERN = /^[0-9][0-9T:.+\-Z ]{3,39}$/;

export function normalizeResultUrl(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) {
      return undefined;
    }
    const text = url.toString();
    return text.length <= RESULT_URL_MAX_CHARS ? text : undefined;
  } catch {
    return undefined;
  }
}

export function resolveSiteName(url: string | undefined): string | undefined {
  if (!url) {
    return undefined;
  }
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

export interface BraveSearchInput {
  query: string;
  count?: number;
  country?: string;
  language?: string;
  freshness?: string;
}

export interface BraveSearchDeps {
  apiKey: string;
  fetchImpl?: typeof fetch;
  cache?: WebCache<WebSearchPayload>;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** Execute one Brave web search. Returns an error payload for bad input; throws on a provider failure. */
export async function executeBraveSearch(input: BraveSearchInput, deps: BraveSearchDeps): Promise<WebSearchPayload | WebSearchError> {
  const query = normalizeOptionalString(input.query);
  if (!query) {
    return { error: "missing_query", message: "query is required: the words to search for." };
  }
  if (input.count !== undefined && (!Number.isInteger(input.count) || input.count < 1 || input.count > MAX_SEARCH_COUNT)) {
    return { error: "invalid_count", message: `count must be an integer from 1 to ${MAX_SEARCH_COUNT}.` };
  }
  const count = input.count ?? DEFAULT_SEARCH_COUNT;
  const country = normalizeBraveCountry(input.country);
  const rawLanguage = normalizeOptionalString(input.language);
  const searchLang = rawLanguage ? normalizeBraveSearchLang(rawLanguage) : undefined;
  if (rawLanguage && !searchLang) {
    return {
      error: "invalid_language",
      message: "language must be a Brave-supported language code like 'en', 'en-gb', 'zh-hans', or 'zh-hant'. Leave it out to search every language.",
    };
  }
  const rawFreshness = normalizeLowercaseStringOrEmpty(input.freshness);
  if (rawFreshness && !(SEARCH_FRESHNESS as readonly string[]).includes(rawFreshness)) {
    return { error: "invalid_freshness", message: "freshness must be day, week, month, or year. Leave it out for any date." };
  }
  const freshness = rawFreshness ? RECENCY_TO_FRESHNESS[rawFreshness as SearchFreshness] : undefined;

  const cacheKey = buildSearchCacheKey(["brave", "web", query, count, country, searchLang, freshness]);
  const cached = deps.cache?.read(cacheKey);
  if (cached) {
    return { ...cached, cached: true };
  }

  const url = new URL(`${BRAVE_BASE_URL}${BRAVE_SEARCH_ENDPOINT_PATH}`);
  url.searchParams.set("q", query);
  if (country) {
    url.searchParams.set("country", country);
  }
  if (searchLang) {
    url.searchParams.set("search_lang", searchLang);
  }
  if (freshness) {
    url.searchParams.set("freshness", freshness);
  }
  url.searchParams.set("count", String(count));

  const timeout = AbortSignal.timeout(deps.timeoutMs ?? DEFAULT_TIMEOUT_SECONDS * 1000);
  const signal = deps.signal ? AbortSignal.any([deps.signal, timeout]) : timeout;
  const response = await (deps.fetchImpl ?? fetch)(url.toString(), {
    method: "GET",
    headers: { Accept: "application/json", "X-Subscription-Token": deps.apiKey },
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    // The body is not read: it is not needed, and nothing from the provider reaches the model unwrapped.
    await response.body?.cancel().catch(() => {});
    throw new BraveSearchError(response.status);
  }
  const text = await readBounded(response, 2_000_000);
  let data: BraveSearchResponse;
  try {
    data = JSON.parse(text) as BraveSearchResponse;
  } catch {
    throw new BraveSearchError(response.status, "the search provider did not answer with JSON");
  }
  const results = Array.isArray(data.web?.results) ? data.web.results : [];
  const mapped: WebSearchResult[] = results.slice(0, count).flatMap((entry) => {
    // Tallis: the URL is not wrapped, so it must be a plain http(s) URL, re-serialized (no raw spaces or
    // line breaks) and of the same bound OpenClaw keeps for result URLs.
    const entryUrl = normalizeResultUrl(entry.url);
    if (!entryUrl) {
      return [];
    }
    const title = typeof entry.title === "string" ? entry.title : "";
    const description = typeof entry.description === "string" ? entry.description : "";
    const published = typeof entry.page_age === "string" && PUBLISHED_PATTERN.test(entry.page_age) ? entry.page_age : undefined;
    const siteName = resolveSiteName(entryUrl);
    return [{
      title: truncateUtf16Safe(title, RESULT_TITLE_MAX_CHARS),
      url: entryUrl,
      snippet: truncateUtf16Safe(description, RESULT_SNIPPET_MAX_CHARS),
      ...(published ? { published } : {}),
      ...(siteName ? { siteName } : {}),
    }];
  });
  const payload: WebSearchPayload = {
    query,
    provider: "brave",
    count: mapped.length,
    externalContent: { untrusted: true, source: "web_search", provider: "brave" },
    results: mapped,
  };
  deps.cache?.write(cacheKey, payload);
  return payload;
}

export class BraveSearchError extends Error {
  readonly status: number;
  constructor(status: number, message?: string) {
    super(message ?? `the search provider answered HTTP ${status}`);
    this.name = "BraveSearchError";
    this.status = status;
  }
}

async function readBounded(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    return "";
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new BraveSearchError(response.status, "the search provider's answer was too large");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
