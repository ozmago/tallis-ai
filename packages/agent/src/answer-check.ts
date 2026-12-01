// meaning-2 lane (live test round 4, 2026-10-12): the last look at a research answer before the customer reads it. s09
// named products and a shop with 0 links, and a shop from earlier notes it never opened; s08 told the customer to "Tap
// Connect or Message" where the chat shows no such button, and printed the meaning line twice. Pure: no I/O.
// Generic (skills stay generic): a source is a site the run met as a web address, or a name the model says its answer
// names; nothing here knows any site.
import { siteKeyOf } from "@tallis/browser";
import type { ToolDef } from "./model.ts";
import { labelOf, urlsIn } from "./keep-going.ts";

// The research finish's list of the sources its answer names (Jev 0.82: the model's names plus the sites the run met).
export const SOURCES_FIELD = {
  type: "array", maxItems: 15, items: { type: "string", maxLength: 100 },
  description: "Each source (shop, site or brand page) your answer names for a fact, price or product, as it names it. Leave it out when none.",
};

export function withSourcesField(d: ToolDef): ToolDef {
  const params = d.parameters as { properties: Record<string, unknown> };
  return { ...d, parameters: { ...d.parameters, properties: { ...params.properties, sources: SOURCES_FIELD } } };
}

export interface SourceGaps {
  unlinked: { name: string; url: string }[];   // named, read in this run, but no link to that site in the answer
  unread: string[];                            // named, never opened or tried in this run
  unseen?: string[];                           // QA QT7: links in the answer no page, result or message of this run showed
}

// QA QT7 (s10: account links the run never saw, given as places to go): a link the answer gives must be one the run met
// (a page it read or opened, a link on such a page, a search result, the request or the chat), or the root of a site
// it met. Compared by host (without www.), path (no trailing slash) and query (sorted, utm_ tracking left out; review: an
// invented ?id= is another page); a link with no query matches the same page met with one. Profile links are checked
// elsewhere.
const linkKeys = (url: string): { bare: string; full: string } | null => {
  try {
    const u = new URL(trimUrl(url));
    const bare = `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}`;
    const query = [...u.searchParams].filter(([k]) => !/^utm_/i.test(k)).map(([k, v]) => `${k}=${v}`).sort().join("&");
    return { bare, full: query ? `${bare}?${query}` : bare };
  } catch { return null; }
};
export function unseenLinks(answer: string, shown: readonly string[], sites: readonly string[]): string[] {
  const known = new Set(shown.flatMap((u) => { const k = linkKeys(u); return k ? [k.bare, k.full] : []; }));
  const siteKeys = new Set(sites);
  const out: string[] = [];
  for (const raw of urlsIn(answer)) {
    const url = trimUrl(raw);
    if (isProfileLink(url) || out.includes(url)) continue;
    const keys = linkKeys(url);
    if (!keys || known.has(keys.full)) continue;
    const root = keys.full === keys.bare && !keys.bare.includes("/");
    if (root && siteKeys.has(keyOf(url) ?? "")) continue;
    out.push(url);
  }
  return out.slice(0, 10);
}

const WORD_MIN = 4;
const DOMAIN = /\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\b/gi;
const trimUrl = (url: string): string => url.replace(/[.,;:!?'")\]*_]+$/, "");
const keyOf = (url: string): string | null => siteKeyOf(trimUrl(url));
const withoutUrls = (s: string): string => s.replace(/https?:\/\/[^\s"'<>)\]]+/gi, " ");
// b25 (re-probe 2026-11-07): an email address names a person to write to, never a source to open; its domain is not a site.
const withoutAddresses = (s: string): string => s.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g, " ");
// files-edit lane (live probe 2026-10-16: "status.pptx" was flagged as a site never opened): a file's name ends in a
// file kind no site ends in, so it is never a source.
const FILE_NAME = /\.(?:xlsx?|pptx?|docx?|csv|tsv|pdf|txt|json|html?|xml|png|jpe?g|gif|webp|svg|wav)$/i;

// A profile link in the one form the chat draws Connect and Message after (apps/chat/src/markdown.ts profileLink; review
// F8: the same rule, lowercase slug, that host only).
export const PROFILE_LINK = /^https:\/\/www\.linkedin\.com\/in\/[a-z0-9][a-z0-9-]{1,99}\/?$/;
export const isProfileLink = (url: string): boolean => PROFILE_LINK.test(trimUrl(url));

// The answer says a source refused it (review F5): only then is a refused source not "not opened" in the answer.
const SAYS_REFUSED = /refus|block|\b403\b|bot check|captcha|could(?:n['’]t| not)|unable|not (?:open|load|read|reach|access)|stopped|denied/i;

// The sources an answer names that it gives no link for, and those the run never opened. Sites are compared by their
// whole site key (review F2: shop.com is not shop.net); a capitalised word or a brand the model names finds a site by its
// label. `read`: every address of a page the run read (the asked one and the final one after redirects, review F4) and
// pages the site browser opened; `seen`: addresses it only met (search results); `refused`: site keys it was refused or
// stopped on today; `texts`: the text of the pages it read (a name one of them says is that page's fact, not a source
// left unopened: eval rerun, a listing's agency sent the model looking for the agency's site).
export function sourceGaps(answer: string, o: { named?: unknown; read: readonly string[]; seen: readonly string[]; refused?: readonly string[]; texts?: readonly string[] }): SourceGaps {
  const urls = urlsIn(answer);
  const linked = new Set(urls.filter((u) => !isProfileLink(u)).flatMap((u) => keyOf(u) ?? []));
  // A profile link is never opened by design (the profile is checked when the customer taps Connect): not a source.
  const profiles = new Set(urls.filter(isProfileLink).flatMap((u) => keyOf(u) ?? []));
  const readAt = new Map<string, string>();
  for (const u of o.read) { const k = keyOf(u); if (k && /\p{L}/u.test(labelOf(k)) && !readAt.has(k)) readAt.set(k, trimUrl(u)); }
  const seen = new Set(o.seen.flatMap((u) => keyOf(u) ?? []).filter((k) => !readAt.has(k)));
  const refused = new Set(o.refused ?? []);
  const known = [...new Set([...readAt.keys(), ...seen, ...linked, ...refused])];
  const prose = withoutAddresses(withoutUrls(answer));
  // A site counts as named when the answer writes it as a name: a written address ("shop.example", by its whole site),
  // or a capitalised word that is a site's label. A common word never does ("the pages I read", "best value"), and the
  // words of a written address are not names of their own.
  const found = new Map<string, string | null>();             // name as the answer writes it -> site key (null: none met)
  const taken = () => new Set(found.values());
  for (const m of prose.matchAll(DOMAIN)) { if (FILE_NAME.test(m[0])) continue; const k = keyOf(`https://${m[0]}/`); if (k && !/^\d/.test(m[0]) && !taken().has(k)) found.set(m[0], k); }
  const words = prose.replace(DOMAIN, " ").split(/[^\p{L}\p{N}-]+/u).filter((w) => /^\p{Lu}/u.test(w));
  for (const w of words) {
    const l = w.toLowerCase();
    const k = [...readAt.keys()].find((x) => labelOf(x) === l && l.length >= 3) ?? [...seen].find((x) => labelOf(x) === l && l.length >= WORD_MIN);
    if (k && !taken().has(k)) found.set(w, k);
  }
  for (const raw of Array.isArray(o.named) ? o.named.slice(0, 15) : []) {
    if (typeof raw !== "string") continue;
    const name = raw.replace(/\s+/g, " ").trim().slice(0, 100);
    if (name.length < 3 || !prose.toLowerCase().includes(name.toLowerCase())) continue;   // only what the answer says
    const domain = new RegExp(DOMAIN.source, "i").exec(name)?.[0];
    if (domain && FILE_NAME.test(domain)) continue;
    const compact = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
    const parts = name.toLowerCase().split(/[^\p{L}\p{N}-]+/u).filter((w) => w.length >= 3);
    // A brand that is the site's label, a word of it, or its start (review F3: Mercadinho is mercadinho-shop.example).
    const fits = (k: string) => { const l = labelOf(k); return l === compact || parts.includes(l) || l.split("-").includes(compact) || (compact.length >= WORD_MIN && l.startsWith(compact)); };
    const k = domain ? keyOf(`https://${domain}/`) : known.find(fits) ?? null;
    if (k === null ? !found.has(name) : !taken().has(k)) found.set(name, k);
  }
  const gaps: SourceGaps = { unlinked: [], unread: [] };
  const readText = (o.texts ?? []).join("\n").toLowerCase();
  const lineOf = (name: string) => answer.split("\n").filter((l) => l.toLowerCase().includes(name.toLowerCase())).join(" ");
  for (const [name, k] of found) {
    if (k !== null && profiles.has(k)) continue;
    const url = k !== null ? readAt.get(k) : undefined;
    if (url) { if (!linked.has(k!)) gaps.unlinked.push({ name, url }); continue; }
    // Not read in this run: a link to it is not a read (review F1); a refusal is fine only where the answer says it.
    if (k !== null && refused.has(k) && SAYS_REFUSED.test(lineOf(name))) continue;
    if (readText.includes(name.toLowerCase())) continue;
    if (!gaps.unread.includes(name)) gaps.unread.push(name);
  }
  return gaps;
}

// The send-back: with the names for the model's turn (`names`), without them for the saved step history (review F9: a
// name may come from the customer's brain).
export function sourcesLine(g: SourceGaps, o: { names?: boolean } = {}): string {
  const parts: string[] = [];
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  if (o.names === false) {
    if (g.unlinked.length) parts.push(`${n(g.unlinked.length, "source")} named with no link to the page read there`);
    if (g.unread.length) parts.push(`${n(g.unread.length, "source")} named that this run never opened`);
    if (g.unseen?.length) parts.push(`${n(g.unseen.length, "link")} no page of this run showed`);
    return `refused (sources): ${parts.join("; ")}; the names are in the NOTE.`;
  }
  if (g.unlinked.length) parts.push(`your answer names ${g.unlinked.map((u) => u.name).join(", ")} with no link to the page you read there`);
  if (g.unread.length) parts.push(`it names ${g.unread.join(", ")}, which this run never opened`);
  if (g.unseen?.length) parts.push(`it gives ${g.unseen.join(", ")}, which no page of this run showed`);
  return `refused (sources): ${parts.join("; ")}. Give each source's link (a page you read, starting with https://) right after the fact it gives; open a source you did not read before you name it, or leave it out. Give only links a page or search result showed you, or say that a link is a guess. Then finish again.`;
}

// After the one send-back (or on a last answer, which has no turn left): the runner adds what is still missing itself.
export function withSourceFixes(answer: string, g: SourceGaps): string {
  const lines: string[] = [];
  if (g.unlinked.length) lines.push(`Links: ${g.unlinked.map((u) => `${u.name} ${u.url}`).join(", ")}`);
  if (g.unread.length) lines.push(`Not opened in this run, so not checked: ${g.unread.join(", ")}.`);
  if (g.unseen?.length) lines.push(`Links no page showed (guesses): ${g.unseen.join(", ")}`);
  return lines.length ? `${answer.trim()}\n\n${lines.join("\n")}` : answer;
}

// "Tap Connect or Message next to a person" where the chat shows no such button: the chat draws them only after a profile
// link (`buttons` = how many the answer holds). An answer that lists links but none of them a profile link (live s08: 10
// freelancer pages) shows no button, so that sentence goes. Only a sentence that points at the chat's own buttons ("next
// to" an item); an instruction for a site ("click Message on the site") stays (review F6). An answer with no link keeps
// it: it points to an earlier list in the chat (chat eval: "tap Connect next to a person in my last list"). An answer
// that would be left empty is kept whole.
const TAP_BUTTON = /\b(?:tap|click|press|use)\b[^.!?\n]{0,40}\b(?:Connect|Message)\b[^.!?\n]{0,30}\b(?:next to|beside|by each|under each)\b/i;
export function withoutMissingButtons(answer: string, buttons: number): string {
  if (buttons > 0 || !TAP_BUTTON.test(answer) || urlsIn(answer).length === 0) return answer;
  const out = answer.split("\n").map((line) => {
    if (!TAP_BUTTON.test(line)) return line;
    const kept = line.split(/(?<=[.!?])\s+/).filter((s) => !TAP_BUTTON.test(s)).join(" ").trim();
    return kept && !/^[-*•\d.)\s]+$/.test(kept) ? kept : null;
  }).filter((l): l is string => l !== null).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return out || answer;
}

// The meaning line once: a later sentence that repeats the same meaning line goes ("I took X to mean Y."). A line with
// another meaning stays (review F7: a correction is never dropped).
const MEANING = /^I (?:took|take|have taken|am taking|assumed|assume|understood|read) .{1,80}? (?:to mean|as meaning|as|to be)\b/i;
const meaningKey = (s: string) => s.toLowerCase().replace(/["“”'‘’*.,;:!?]/g, "").replace(/\b(?:a|an|the)\b/g, " ").replace(/\s+/g, " ").trim();
export function oneMeaningLine(answer: string): string {
  const said = new Set<string>();
  const out = answer.split("\n").map((line) => {
    const sentences = line.split(/(?<=[.!?])\s+/);
    const kept = sentences.filter((s) => {
      const plain = s.trim().replace(/^[-*•\s]+/, "");
      if (!MEANING.test(plain)) return true;
      const key = meaningKey(plain);
      if (said.has(key)) return false;
      said.add(key);
      return true;
    });
    return kept.length === sentences.length ? line : kept.join(" ").trim() || null;
  }).filter((l): l is string => l !== null);
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

// round5-fixes item 1 (live round 5, arm C s02 and s07: 10 steps, then the whole answer was "Done."): an answer made
// only of words that say the work is over holds no result. A number, a link or any other word is a result; "Nothing
// was found" is one too. A few languages' "done" words, no site or brand.
const SAYS_NOTHING = new Set([
  "done", "all", "finished", "finish", "complete", "completed", "ok", "okay", "here", "it", "is", "are", "the", "result",
  "results", "task", "job", "request", "i", "ive", "have", "has", "been", "that", "thats", "this", "see", "above", "below",
  "reading", "ready", "your", "answer", "there", "you", "go", "as", "requested", "asked", "now", "work", "its",
  "hecho", "listo", "terminado", "fertig", "erledigt", "fait", "terminé", "fatto", "feito", "pronto",
]);
export function emptyAnswer(answer: string): boolean {
  if (/https?:\/\/|\p{N}/u.test(answer)) return false;
  const words = answer.toLowerCase().replace(/['’]/g, "").match(/\p{L}+/gu) ?? [];
  return words.every((w) => SAYS_NOTHING.has(w));
}

// The one send-back, and the runner's own words when the answer still holds no result (or there is no turn left).
export const EMPTY_ANSWER_LINE = "refused (no_result): your answer holds no result: it says the work is over, not what you found. Write what you found, with the links you read (when one word is the whole answer, put it in a sentence); if you found nothing, say so plainly and what you tried. Then finish again.";
export const NOTHING_TO_REPORT = "I found nothing to report for this request.";
