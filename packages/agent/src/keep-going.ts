



import { siteKeyOf } from "@tallis/browser";
import type { ToolDef } from "./model.ts";

// The brand part of a site key ("shop.example.co.uk" -> "example"): the registrable domain's first label.
export function labelOf(site: string): string {
  return site.split(":")[0]!.toLowerCase().replace(/^www\d*\./, "").split(".")[0]!;
}

// The sites a webSearch query restricts itself to (site:host), as site keys.
export function sitesInQuery(query: string): string[] {
  const out: string[] = [];
  for (const m of query.matchAll(/(?:^|\s)site:\s*([^\s()"']+)/gi)) {
    const host = m[1]!.replace(/^https?:\/\//i, "").split("/")[0]!;
    const key = siteKeyOf(`https://${host}/`);
    if (key && !out.includes(key)) out.push(key);
  }
  return out;
}

// The web addresses in a text (a search result's envelope, a page's link list).
export function urlsIn(text: string): string[] {
  return [...text.matchAll(/https?:\/\/[^\s"'<>\\)\]]+/gi)].map((m) => m[0]);
}

const DOMAIN = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24}\b/gi;
const WORD_MIN = 4;

// The sites a request names, by label: a written address ("example.es"), or a word of the request that is the label of a
// site the run met (a search result, a page, a try), so "on example" counts once the run has seen example.com. Short
// words never count (WORD_MIN).
export function namedSites(text: string, seenUrls: readonly string[]): string[] {
  const named = new Set<string>();
  for (const m of text.matchAll(DOMAIN)) {
    if (/@/.test(text.slice(Math.max(0, m.index! - 1), m.index!))) continue;          // an e-mail address
    // agent-sees lane: a file name or a word in an address's path or query ("site.example/prices.pdf") is not a site.
    // The address's own text: from the last space or opening mark (Codex review 3: "(https://..." and "[a](https://...").
    const before = text.slice(0, m.index!).split(/[\s(<\[\]"'`]/).pop() ?? "";
    if (/[/?=#&]/.test(before) && !/^[a-z][a-z0-9+.-]*:\/\/$/i.test(before)) continue;
    const key = siteKeyOf(`https://${m[0]}/`);
    if (key && /[a-z]/i.test(labelOf(key))) named.add(labelOf(key));
  }
  const seen = new Set(seenUrls.flatMap((u) => { const k = siteKeyOf(u); return k ? [labelOf(k)] : []; }));
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}-]+/u)) if (w.length >= WORD_MIN && seen.has(w)) named.add(w);
  return [...named];
}

// research-depth lane (keep-going review F11): a site the request names by brand only ("on <brand>") that the run never
// met as a web address. The research finish asks the model which sites the request names (Jev 0.35 on a word pattern;
// my own call: the model knows which words are sites, a pattern does not); a name counts only when it is a word of the
// customer's own request, so nothing a page said can add one.
export const SITES_FIELD = {
  type: "array", maxItems: 10, items: { type: "string", maxLength: 100 },
  description: "Requested sites/apps verbatim, not products used as fit criteria. Omit if none.",
};

export function withSitesField(d: ToolDef): ToolDef {
  const params = d.parameters as { properties: Record<string, unknown> };
  return { ...d, parameters: { ...d.parameters, properties: { ...params.properties, sites: SITES_FIELD } } };
}

const SITE_WORD_MIN = 3;

// The labels of the names the model gave that are words of the request (a written address counts by its label).
export function sitesNamedBy(names: unknown, request: string): string[] {
  if (!Array.isArray(names)) return [];
  const words = new Set(request.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter(Boolean));
  const labels = new Set(namedSites(request, []));
  const out: string[] = [];
  for (const n of names.slice(0, 10)) {
    if (typeof n !== "string") continue;
    const name = n.trim().toLowerCase().slice(0, 100);
    const domain = name.match(DOMAIN)?.[0];
    const key = domain ? siteKeyOf(`https://${domain}/`) : null;
    // A name, not an address: its longest word of the request ("The Guardian" is guardian, never the).
    const label = key ? labelOf(key) : (name.split(/[^\p{L}\p{N}-]+/u)
      .filter((w) => w.length >= SITE_WORD_MIN && /\p{L}/u.test(w) && (words.has(w) || labels.has(w)))
      .sort((a, b) => b.length - a.length)[0] ?? "");
    if (label.length < SITE_WORD_MIN || !/\p{L}/u.test(label)) continue;
    if ((words.has(label) || labels.has(label)) && !out.includes(label)) out.push(label);
  }
  return out;
}

// The named sites the run never tried (no page load, fetch or site: search on any domain with that label).
// `loose` (a name the model gave, research-depth F11): also tried when a tried label has it as a part or starts with
// it (eval: "Northgate Robotics Meetup" after reading northgate-robotics.example was sent back as never tried).
export function untriedSites(named: readonly string[], tried: readonly string[], o: { loose?: boolean } = {}): string[] {
  const t = [...new Set(tried.map(labelOf))];
  return named.filter((n) => !t.some((l) => l === n || (o.loose && (l.split("-").includes(n) || l.startsWith(n)))));
}

// ...and the ones the answer does not even mention (the run is then not done).
export function unmentioned(untried: readonly string[], answer: string): string[] {
  const a = answer.toLowerCase();
  return untried.filter((n) => !a.includes(n));
}

export function untriedLine(untried: readonly string[]): string {
  const list = untried.join(", ");
  return `refused (untried_site): the request names ${list}, and this run never tried ${untried.length > 1 ? "them" : "it"}. Try now: open or fetch its search or listing page, use webSearch with site: on it, or its other country domains. If it cannot be done, finish again and say why in your answer.`;
}

// The answer when the model's last turn (the runner's lastWord) gave none or could not run: only the run's own record,
// hosts and counts, never page text (untrusted) or the model's notes.
export function recordAnswer(o: { tried: readonly string[]; searches: number; pages: readonly string[]; stopped: readonly string[] }): string {
  // Searches and sites remain in the run record. The fallback is an outcome, never an activity dump
  // or an instruction for the customer to repeat the job themselves.
  if (o.pages.length) return "I could not finish checking these pages. I can try again.";
  if (o.stopped.length) return "I could not read this site. Ask me to check other sources.";
  return "I could not verify a result. Ask me to check other sources.";
}

// readList (item 3): offered to research runs that have the site browser. Reads only: safe to run again after a crash.
export const READ_LIST_TOOL_DEF: ToolDef = {
  name: "readList",
  replay: "safe",
  description: "Read the current page's repeated items (search results, listings, products) as rows: title, price, link and short details such as place and date. It also follows the page's next-page links, up to pages pages in all, and the last page becomes the current page. Read only: it never clicks or types. Use it on a results or listing page instead of reading the page text, then answer from the rows.",
  parameters: { type: "object", properties: {
    pages: { type: "integer", minimum: 1, maximum: 5, description: "How many pages to read, this one included (default 3)" },
  }, additionalProperties: false },
};
