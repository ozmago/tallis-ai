// Broker-owned authority state. Callers persist each mutation atomically under the tenant lock,
// before a tool effect or question is posted. This ledger does not replace outward-action claims.
import type { TargetIntent } from '@tallis/contracts';
import { sha256 } from './util.ts';
import {siteOf,onSite} from './site.ts';

export type AuthorityKind = 'read' | 'contact' | 'message' | 'spend' | 'change' | 'grant';
export interface AuthorityStep {
  id: string;
  kind: AuthorityKind;
  site: string;
  targetUrl?: string;
  actionSha256?: string;
  // Internal native-reader context; the agent socket cannot assert these fields.
  operation?: 'reply' | 'named_reply' | 'unmatched_reply' | 'reply_form' | 'basket' | 'purchase' | 'listed_contact' | 'contact_note' | 'listed_contact_note';
  priceUnknown?: true;
  sourceTargetUrl?: string;
  person?: string;
  recipients?: { person: string; targetUrl: string }[];
  account?: string;
  amount?: number;
  currency?: string;
}
export interface AuthorityTotals { people: string[]; messages: number; money: number; moneyByCurrency: Record<string, number>; moneyUnknown?: boolean; sites: string[]; accounts: string[] }
export interface AuthorityQuestion {
  id: string; key: string; jobId?: string; step: Omit<AuthorityStep, 'id'>; reasons: string[];
  answer?: 'yes' | 'leave_out';
}
export interface AuthorityEvent {
  stepId?: string; questionId?: string; jobId?: string;
  type: 'asked' | 'yes' | 'leave_out' | 'reserved' | 'skipped' | 'released';
  step?: Omit<AuthorityStep, 'id'>;
  reasons?: string[];
}
export interface JobAuthority {
  version: 1;
  rootJobId?: string;
  requestSha256: string;
  sites: string[];
  resources?: string[];
  peopleUrls?: string[];
  identityPins?: Record<string, string>;
  sourceText?: string;
  explicitLimits?: string[];
  proposalBindings?: Record<string, string>;
  nativeQuestions?: Record<string, string>;
  discovery?: boolean;
  people: string[];
  recipientWords?: string[];
  quotedPeople?: string[]; // retain literal-name provenance before deduplicating inference
  explicitRead?: true;
  preparationOnly?: true; // preparation still needs the customer's existing Send approval
  accounts: string[];
  mode: 'read' | 'change';
  intentUncertain?: true; // failed derivation defers to the normal native action/card policy
  changes: AuthorityKind[];
  limits: { people?: number; messages?: number; money?: number; sites?: number; accounts?: number; currency?: string };
  totals: AuthorityTotals;
  questions: AuthorityQuestion[];
  unquotedPeople?: string[];
  siteAliases?: Record<string, string>; // host-declared physical origin -> original scope for totals
  task?: { reply: boolean; order: boolean; basket: boolean; contacts: boolean; form?: boolean; note?: boolean; unpricedOrder: boolean };
  reservations: string[];
  events: AuthorityEvent[];
}
// origin (contracts, 2026-11-06): on an allowed read, whether the reader may reuse this permission for the whole origin.
export interface AuthorityCheck { status: 'allowed' | 'ask' | 'skip'; questionId?: string; origin?: 'cache' | 'url' }
// bug-url-in-request-blocks-public-reads: any question, exception or denial for a site in this job root's persisted
// ledger makes every URL on that site an exact check (the 11-04 parking review: an origin cache must never bypass an
// exact unanswered, left-out or used exception, also after a restart, when the reader's memory is empty).
// Second safety review of 3aef2779e: no word list finds every restriction, so the rule is shaped to be never looser than
// before the relaxation where that matters. A request with no link or domain keeps main's narrow rule (nothing new
// asks). A request with a link or domain reads other public sites only when its words hold no negation and no
// limiting word in the languages below; anything else asks, as every such request did before. Restriction wordings
// in other languages, or without any of these words, are the known limit.
// Latin-script edges (sixth safety review): a Latin limit word written against Chinese, Japanese or Korean text with no
// space is still a word.
const L = '(?<![\\p{Script=Latin}\\p{N}])', R = '(?![\\p{Script=Latin}\\p{N}])';
const NAMED_SITE_LIMIT = new RegExp([
  // English
  `${L}(?:only|solely|exclusively|just|purely|strictly|alone|nowhere|instead|rather|avoid|exclude|excluding|except|skip|ignore|leave\\s+out|apart\\s+from|other\\s+than|limit|limited|limits|restrict|restricted|confine|stay|stick|keep\\s+to|not|never|no|nor|none|nothing|without|don't|dont|doesn't|won't|can't|cannot)${R}`,
  // Spanish, Portuguese, Italian
  `${L}(?:solo|sólo|solamente|únicamente|unicamente|exclusivamente|apenas|somente|só|soltanto|esclusivamente|no|não|non|nunca|nada|ningún|ninguna|ninguno|nenhum|nenhuma|nessun|nessuna|niente|mai|sin|sem|senza|excepto|exceto|salvo|tranne|evita|evitar|evite|evitare|limita|limitar|limitare|quédate|fica|resta)${R}`,
  // French
  `${L}(?:seulement|uniquement|exclusivement|ne|pas|jamais|rien|aucun|aucune|sans|sauf|évite|éviter|limite|limiter|reste)${R}|${L}n'`,
  // German, Dutch
  `${L}(?:nur|lediglich|allein|bloß|bloss|ausschließlich|ausschliesslich|nicht|kein|keine|keinen|keiner|nie|niemals|ohne|außer|ausser|vermeide|beschränke|bleib|bleibe|alleen|enkel|slechts|uitsluitend|niet|geen|nooit|zonder|behalve|vermijd|beperk|blijf)${R}`,
  // Chinese, Japanese, Korean (no\\s+word\\s+boundaries)
  '只|仅|僅|不|别|別|勿|だけ|のみ|以外|ない|만|말고|않',
].join('|'), 'iu');
const NO_SITE_LIMIT = /\b(?:no|without)\s+(?:web\s+)?browsing\b|\b(?:do not|don't|never)\s+(?:open|read|visit|browse|search|research)\b/i;
// One host key for a page's site: case, a trailing dot and a leading www. fold; scheme and port do not count.
function hostKey(raw: string | undefined): string | undefined {
  try { return new URL(raw ?? '').hostname.toLowerCase().replace(/\.$/, '').replace(/^www\./, ''); } catch { return undefined; }
}
// The person, account, sign-in, access and identity routes a public read never covers (also used by the agent's run
// cache, fifth safety review: a cached site's /u/0 or /settings page still goes to the broker).
export function publicIdentityRoute(raw: string | URL): boolean {
  let target: URL;
  try { target = typeof raw === 'string' ? new URL(raw) : raw; } catch { return true; }
  let publicPath = target.pathname + (target.hash.startsWith('#/') || target.hash.startsWith('#!/') ? '/' + target.hash.slice(1) : '');
  try { for (let i = 0; i < 2; i++) publicPath = decodeURIComponent(publicPath); } catch { publicPath = '/account'; }
  return /(?:^|\/)(?:settings|accounts?|login|log-in|signin|sign-in|signup|sign-up|auth|oauth2?|sso|authorize|connect|approve|in|u|users?|members?|profiles?)(?:[;\/?#]|$)|(?:^|\/)@|\/apps\/(?:verify|approve|connect|authorize|install)(?:[;\/?#]|$)/i.test(publicPath);
}
function ledgerOrigin(a: JobAuthority, site: string): 'cache' | 'url' {
  const key = hostKey(site);
  if (!key) return 'url';
  return a.questions.some(q => hostKey(q.step.site) === key || hostKey(q.step.targetUrl) === key
    || q.step.recipients?.some(r => hostKey(r.targetUrl) === key)) ? 'url' : 'cache';
}
const norm = (s: string) => s.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
function site(raw: string): string {
  const u = new URL(raw);
  if (!['http:', 'https:', 'tel:', 'mailto:', 'mcp:'].includes(u.protocol) || u.username || u.password) throw new Error('invalid authority site');
  return /^https?:$/.test(u.protocol) ? u.origin : `${u.protocol}${u.host ? `//${u.host}` : ''}`;
}
const unique = (xs: string[]) => [...new Set(xs)];
const scopeSite = (a: JobAuthority, raw: string) => a.sites.find(original => original === raw || (()=>{const scope=siteOf(original,true);return scope ? onSite(raw,scope) : false;})());
// Locate quoted payloads without treating apostrophes inside words as quote endings.
function quotedRanges(text: string): [number, number][] {
  const ranges: [number, number][] = [];
  const endings: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’' };
  const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  let end = '', start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\') { i++; continue; }
    const c = text[i]!;
    if (end) {
      if (c === end && (!['\'', '’'].includes(end) || !word(text[i + 1]))) { ranges.push([start, i + 1]); end = ''; }
    } else if (endings[c] && (c === '"' || c === '“' || !word(text[i - 1]))) { end = endings[c]!; start = i; }
  }
  if (end) ranges.push([start, text.length]);
  return ranges;
}
function withoutQuoted(text: string): string {
  let out = '', from = 0;
  for (const [start, end] of quotedRanges(text)) { out += text.slice(from, start) + ' '; from = end; }
  return out + text.slice(from);
}

// bug-j2-quoted-name-site-phrase (J2 F5): quotes are masked before recipient spans are cut, so after a quoted name the
// span can start with the place it was named on ('Invite "A" on Site.': span "on Site"). Such a leading phrase is a
// place only when it sits right after a masked quote (`before`, the masked text before the span, ends in the two or
// more spaces a masked quote leaves) and, in the customer's own words, a closing quote is followed by that same
// phrase as whole words; an unquoted name that starts with On or At elsewhere ('invite On Lee') stays a person.
// Shared with the agent's named-person list.
export function siteAfterQuotedName(words: string, span: string, before: string | undefined): boolean {
  const lead = /^\s*((?:on|at|via|through|using)\s+[^\s.,;!?]+)/i.exec(span)?.[1];
  if (!lead || before === undefined || !/\s{2,}$/.test(before)) return false;
  const phrase = new RegExp(`^\\s*${lead.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{N}])`, 'iu');
  return quotedRanges(words).some(([, end]) => phrase.test(words.slice(end)));
}

// Apply only to unquoted recipient spans, never to the original request/body.
// Shared with named reads so delivery words cannot become a second identity.
export function stripRecipientDeliveryModifier(raw: string): string {
  return raw.trim().replace(/(?:^|\s+)(?:(?:without|with no)\s+(?:(?:a|any|personal|short|brief)\s+)*(?:notes?|messages?)|sin\s+(?:(?:una?|ninguna?)\s+)?(?:notas?|mensajes?))[.!?]*$/i, '');
}

// A complete, affirmative numbered invitation. The customer path alone may
// resolve these ordinals against a current displayed list; this only classifies
// the same original words for the broker and the admission parser.
export function numberedInvitationRequest(words: string): string | null {
  const match = /^\s*(?:por favor\s+)?(?:conecta\s+con|invita\s+a|invita\s+al)\s+(?:(?:los|las|el|la)\s+)?((?:(?:n[uú]meros?|filas?)\s+)?#?\d+(?:\s*[-–]\s*#?\d+)?(?:(?:\s*,\s*(?:(?:y|e)\s+)?|\s+(?:y|e)\s+)#?\d+(?:\s*[-–]\s*#?\d+)?)*)(?:\s+(?:de|en)\s+la\s+lista)?(?:\s+sin\s+(?:(?:una?|ninguna?)\s+)?(?:notas?|mensajes?))?[.!?]*\s*$/iu.exec(words);
  if (!match) return null;
  const numbers = match[1]!.replace(/^(?:n[uú]meros?|filas?)\s+/iu, '').replace(/\s+(?:y|e)\s+/giu, ' and ').replace(/,\s*(?:y|e)\s+/giu, ', and ');
  return `Connect with numbers ${numbers} from the list without a note`;
}

// bug-numbered-non-english, named part: a complete, affirmative Spanish named invitation ("Conecta con Cora Reed y Dara
// Finch sin nota") reads as its English twin, so the same recipient grammar binds exactly those people. Names are letter
// words only (no digits, no quotes); the request's own small words can never be part of a name, so anything more (a
// note, another clause, a refusal) leaves this null and the ordinary path binds nothing, as before.
const ES_NAME = String.raw`(?:(?!(?:con|sin|notas?|mensajes?|una?|que|por|para|y|e|o|a|personas?|gente|listas?|contactos?|n[uú]meros?|filas?|tod[oa]s?|primer[oa]s?|[uú]ltim[oa]s?)(?![\p{L}\p{M}'’.-]))\p{L}[\p{L}\p{M}'’.-]*)`;
// A person's first word is never an article, pronoun or determiner ("ellos", "estas seis personas", "la lista"): those
// are list or pronoun requests, which keep their own path.
const ES_FIRST = String.raw`(?!(?:ell[oa]s?|[eé]l|est[oa]s?|es[oa]s?|aquell[oa]s?|l[oa]s?|la|el|mis?|tus?|sus?|nuestr[oa]s?|cada|cualquiera|alguien|nadie|otr[oa]s?)(?![\p{L}\p{M}'’.-]))`;
const ES_PERSON = `${ES_FIRST}${ES_NAME}(?:\\s+${ES_NAME}){0,4}`;
const ES_NAMED = new RegExp(`^\\s*(?:por favor\\s+)?(?:conecta\\s+con|invita\\s+a)\\s+(${ES_PERSON}(?:(?:\\s*,\\s*(?:(?:y|e)\\s+)?|\\s+(?:y|e)\\s+)${ES_PERSON})*)(\\s+sin\\s+(?:(?:una?|ninguna?)\\s+)?(?:notas?|mensajes?))?[.!]?\\s*$`, 'iu');
export function namedInvitationRequest(words: string): string | null {
  const match = ES_NAMED.exec(words);
  if (!match) return null;
  const names = match[1]!.replace(/\s*,\s*(?:y|e)\s+/giu, ', and ').replace(/\s+(?:y|e)\s+/giu, ' and ');
  return `Connect with ${names}${match[2] ? ' without a note' : ''}`;
}

// Intent only: the native saved-list resolver must still prove the displayed
// recipients. Full-string matching keeps denials, notes and extra people intact.
export function savedListInvitationRequest(words: string): {normalized: string; count?: number} | null {
  const text = stripRecipientDeliveryModifier(words).replace(/[.!?]+$/, '').trim();
  const en = /^(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:connect\s+(?:with|to)|invite|send\s+(?:connection\s+invitations?|connection\s+requests?|invitations?)\s+to)\s+(.+)$/iu.exec(text);
  const es = /^(?:por\s+favor[,]?\s+)?(?:conecta\s+con|invita\s+a|env[ií]a\s+(?:invitaciones?(?:\s+de\s+conexi[oó]n)?|solicitudes?\s+de\s+conexi[oó]n)\s+a)\s+(.+)$/iu.exec(text);
  const recipient = (en ?? es)?.[1];
  if (!recipient) return null;
  const all = en
    ? /^(?:(?:all|each)(?:\s+of)?\s+)?(?:them|(?:these|those)\s+people|(?:everyone|everybody|(?:the\s+)?people)\s+(?:(?:on|from|in)\s+(?:the|this|that)\s+(?:saved\s+)?list|(?:(?:listed|shown)\s+)?above))$/iu
    : /^(?:ellos|ellas|(?:estas|esas)\s+personas|(?:todas\s+)?las\s+personas\s+(?:de|en)\s+(?:esta|esa|la)\s+lista)$/iu;
  if (all.test(recipient)) return {normalized:'Connect with them'};
  const counted = (en ? /^(?:these|those)\s+(\d+|[a-z]+)\s+people$/iu
    : /^(?:estas|esas)\s+(\d+|[\p{L}]+)\s+personas$/iu).exec(recipient);
  if (!counted) return null;
  const numbers = en
    ? ['one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty']
    : ['una','dos','tres','cuatro','cinco','seis','siete','ocho','nueve','diez','once','doce','trece','catorce','quince','dieciséis','diecisiete','dieciocho','diecinueve','veinte'];
  const word = counted[1]!.normalize('NFC').toLowerCase();
  const count = /^\d+$/.test(word) ? Number(word) : numbers.indexOf(word) + 1;
  return Number.isSafeInteger(count) && count > 0 ? {normalized:'Connect with them',count} : null;
}


// Extract only the customer's initial addressed recipient, never words found on a page.
// The full original request remains available for every source and limit check.
export function addressedReplyActor(text: string): string | undefined {
  const start=/^\s*(?:please\s+)?(?:ask\s+("[^"]+"|“[^”]+”|[^"“.;\n]+?)\s+(?:if|whether)\b|let\s+("[^"]+"|“[^”]+”|[^"“.;\n]+?)\s+know\b)/i.exec(text);
  const actor=(start?.[1] ?? start?.[2])?.trim();
  if(!start || !actor || actor.length>512 || /[.;\n]/.test(actor) || /^(?:me|us|yourself|myself|if|whether)$/i.test(actor)) return;
  // Existing generic shop references keep their established reply interpretation.
  if(/^(?:the|my|our|a|an|this|that|their) (?:shop|seller|business|company|provider|host|sender|organizer)\b/i.test(actor)) return;
  if(/\b(?:read|draft)[- ]only\b|\b(?:do not|don't|never)\s+(?:actually\s+)?(?:send|reply|message|contact)\b/i.test(withoutQuoted(text))) return;
  const tail=text.slice(start[0].length);
  // A pronoun can refer back to this source. Any independent later operation or
  // denial is not interpreted as this single addressed communication.
  const later=/(?:[.;\n]\s*|\b(?:and|then)\s+)(?:(?:do not|don't|never)\s+)?(?:reply|respond|send|message|ask|let|connect|invite|buy|delete|approve|allow)\b[^.;\n]*/gi;
  if([...tail.matchAll(later)].some(m=>!/^\s*[.;]?\s*(?:(?:and|then)\s+)?(?:reply|respond)\s+to\s+(?:their|the|this|that)\s+(?:mail|email|message)\s*$/i.test(m[0]))) return;
  return actor;
}

// Separate the source a reply identifies from the instruction describing its body.
// Quoted subjects and any later explicit reply directive retain their full constraints.
export function replySourceRequest(text: string): string {
  const ranges=quotedRanges(text);
  const quoted=(index:number)=>ranges.some(([from,to])=>index>=from&&index<to);
  const replies=[...text.matchAll(/(?:^|[.;]\s*|\b(?:and|then)\s+)(?:send\s+(?:(?:a|the)\s+)?reply|reply)\b/gi)].filter(m=>!quoted(m.index));
  // A later pronoun refers back to the already-identified source, not a sender name.
  const reference=/\s+(?:and|then)\s+(?:send\s+(?:(?:a|the)\s+)?reply|reply|respond)\s+to\s+(?:it|this|that)(?:\s+(?:mail|email|message))?(?=\s|[.;]|$)/gi;
  for(const match of text.matchAll(reference)) {
    const subject=/\b(?:about|subject|titled)\s+(.+)$/i.exec(text.slice(0,match.index));
    // An unquoted title may itself contain these words; do not shorten its constraint.
    if(/\b(?:about|subject|titled)\s*$/i.test(text.slice(0,match.index)) || subject && !/^["“]/.test(subject[1]!.trim())) continue;
    if(!quoted(match.index) && !replies.some(r=>r.index>=match.index+match[0].length)) return text.slice(0,match.index);
  }
  const body=/\b(?:with|saying)\s+["“‘']|\s+(?:and\s+)?asking\s+(?:whether|if|that|them|him|her|it|you|for)\b|\s+and\s+ask\b/gi;
  for(const match of text.matchAll(body)) {
    if(/\b(?:about|subject|titled)\s*$/i.test(text.slice(0,match.index))) continue;
    if(!quoted(match.index) && !replies.some(r=>r.index>match.index)) return text.slice(0,match.index);
  }
  return text;
}

// Preparation is a current leading request, never quoted/reported instructions.
// Absolute no-send and draft-only restrictions keep their existing authority.
export function invitationPreparationRequest(words: string): string | null {
  const text = withoutQuoted(words).trim();
  if (/\b(?:read|draft)[- ]only\b|\b(?:do not|don't|never)\s+(?:actually\s+)?(?:send|reply|message|contact|connect|invite)\b/i.test(text)) return null;
  if (/\b(?:not|except|excluding|skip|only|who|whose|where|first|last)\b/i.test(text)) return null;
  const prefix = String.raw`^(?:(?:can|could|would) you\s+)?(?:please\s+)?`;
  const object = String.raw`(?:(?:a|an|the|some)\s+)?(?:invitations?|connection requests?)`;
  const match = new RegExp(`${prefix}(?:prepare|draft)\\s+${object}\\s+(?:for|to)\\s+(.+)$`, 'i').exec(text)
    ?? new RegExp(`${prefix}get\\s+${object}\\s+ready\\s+(?:for|to)\\s+(.+)$`, 'i').exec(text);
  if (!match) return null;
  const numbers = ['one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty'];
  const recipient = match[1]!.replace(/^(?:these|those) (\d+|[a-z]+) people\b/i, (span, word: string) => {
    const count = /^\d+$/.test(word) ? Number(word) : numbers.indexOf(word.toLowerCase()) + 1;
    return Number.isSafeInteger(count) && count > 0 ? `at most ${count} people from that list` : span;
  });
  return `Invite ${recipient}`;
}

// Deliberately narrow deterministic grammar. Unsupported quantities or identities are not guessed.
// Quoted identities and explicit "at most N" bounds have an auditable span in the original request.
// Broader language support needs the same source-grounding and ambiguity tests before it is enabled.
// A link or domain the customer's words leave out: its clause (from the last ; line break or full stop before it) holds a
// negation. One rule for the broker's scope and the cell's chat targets (bug-excluded-link-becomes-site-target).
export function excludedMention(words: string, index: number): boolean {
  const clause = words.slice(0, index).split(/[;\n]|\.\s/).at(-1) ?? '';
  return /\b(?:not|never|except|exclude|excluding|avoid|skip|ignore|leave\s+out|apart\s+from|other\s+than)\b|don['’]t/i.test(clause);
}
export function createAuthority(ownWords: string, targets: readonly TargetIntent[] = [], aliases?: (url: string) => readonly string[]): JobAuthority {
  if (typeof ownWords !== 'string' || ownWords.length > 100_000) throw new Error('invalid authority request');
  const quoted = quotedRanges(ownWords);
  const sites: string[] = [];
  const resources: string[] = [];
  const mentioned: [number, number][] = [];
  for (const match of ownWords.matchAll(/https?:\/\/[^\s<>"']+/gi)) {
    mentioned.push([match.index, match.index + match[0].length]);
    if (excludedMention(ownWords, match.index)) continue;
    try { const raw = match[0].replace(/[.,;!?:]+$/, ''); sites.push(site(raw)); resources.push(new URL(raw).href); } catch { /* not authority */ }
  }
  let bareMention = false;
  for (const m of ownWords.matchAll(/(?<![\w@/])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}(?::\d{1,5})?(?:\/[^\s<>"']*)?/gi)) {
    if (mentioned.some(([from, to]) => m.index >= from && m.index < to)) continue;
    bareMention = true;
    if (excludedMention(ownWords, m.index)) continue;
    try { const u = new URL(`https://${m[0].replace(/[.,;!?:]+$/, '')}`); sites.push(u.origin); resources.push(u.href); } catch { /* no authority */ }
  }
  const preparation = invitationPreparationRequest(ownWords);
  const listInvitation = savedListInvitationRequest(ownWords);
  const discovery = !mentioned.length && !bareMention
    && /\b(?:find|research|search|check|read|inspect|compare|summarize|list|show|tell|give|suggest|recommend|locate|closest|nearest|best|cheapest|public|web|browse|look(?: this| that| it)? up|get in touch with|call|draft|write|invite|connect|contact|send|message|change|post|delete|buy|spend)\b|^\s*(?:who|what|where|when|why|how|which)\b/i.test(preparation ?? listInvitation?.normalized ?? ownWords)
    && !/\b(?:do not|don't|never)\s+(?:open|read|visit|browse|search|research)\b/i.test(ownWords);
  const limits: JobAuthority['limits'] = {};
  if (listInvitation?.count !== undefined) limits.people = listInvitation.count;
  const units: Record<string, 'people' | 'messages' | 'sites' | 'accounts'> = { people: 'people', person: 'people', persons: 'people', message: 'messages', messages: 'messages', site: 'sites', sites: 'sites', account: 'accounts', accounts: 'accounts' };
  for (const m of (preparation ?? ownWords).matchAll(/\bat most (\d+) (people|persons?|messages?|sites?|accounts?)\b/gi)) {
    const k = units[m[2]!.toLowerCase()]!;
    const n = Number(m[1]);
    if (!Number.isSafeInteger(n)) throw new Error('invalid authority bound');
    limits[k] = Math.min(limits[k] ?? n, n);
  }
  for (const m of ownWords.matchAll(/\bat most ([A-Z]{3}) (\d+(?:\.\d{1,2})?)\b/g)) {
    const n = Number(m[2]);
    if (!Number.isSafeInteger(Math.round(n * 100))) throw new Error('invalid authority money bound');
    if (limits.currency && limits.currency !== m[1]) throw new Error('conflicting authority currencies');
    limits.currency = m[1]; limits.money = Math.min(limits.money ?? n, n);
  }
  const affirmative = (index: number) => !/\b(?:not|never|except|excluding|avoid)\b|don't/i.test(ownWords.slice(0, index).split(/[;\n]|\.\s/).at(-1) ?? '');
  const accounts = [...ownWords.matchAll(/\baccount "([^"\n]+)"/gi)].filter(m => affirmative(m.index)).map(m => norm(m[1]!));
  const quoteEnds: Record<string,string> = {'"':'"', "'":"'", '“':'”', '‘':'’'};
  const quotedCandidates = quoted.map(([from,to])=>({index:from,value:ownWords.slice(from+1,to-1),closed:ownWords[to-1]===quoteEnds[ownWords[from]!]})).filter(m => {
    const before = ownWords.slice(0, m.index);
    const body = /\b(?:with|the|a|this|following)\s+(?:message|body|text|words?)\s*$/i.test(before)
      || /\b(?:saying|say|body|text|wording)\s*$/i.test(before)
      || /\b(?:reply|respond)\b[^;\n]*\bwith\s*$/i.test(before);
    return m.closed && !body && affirmative(m.index) && !/account\s*$/i.test(before)
      // bug-invite-quoted-recipient: "Invite" directly before a quoted name names a recipient, as "contact" does.
      && /(?:\b(?:read|to|with|contact|message|call|invite|named|person|people)|,|\band|\bor)\s*$/i.test(before);
  });
  // Preserve the established identity parser; quote provenance must not create identities.
  const people = quotedCandidates.filter(m=>ownWords[m.index]==='"').map(m=>norm(m.value));
  // A customer's recipient address is authority; an address quoted inside a message body is not.
  for (const m of ownWords.matchAll(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/gi)) {
    const name = norm(m[0]);
    if (quoted.some(([from, to]) => m.index >= from && m.index < to)) continue;
    if (affirmative(m.index) && namedActor({ people: [], sourceText: ownWords }, name)) people.push(name);
  }
  if (people.some(p => /^[^@\s]+@[^@\s]+$/.test(p))) sites.push('mailto:');
  const policyWords = (preparation ?? numberedInvitationRequest(ownWords) ?? listInvitation?.normalized ?? namedInvitationRequest(ownWords) ?? withoutQuoted(ownWords))
    // A leading customer recipient list scopes its command, not a later plan.
    // Keep ownWords intact for denials, source identity and explicit bounds.
    .replace(/^\s*(?:please\s+)?for\s+([^:;\n]+):\s*(connect|invite|contact|message)\b/i,
      (_match, names: string, verb: string) => `${verb}${verb.toLowerCase() === 'connect' ? ' with' : ''} ${names};`)
    .replace(/^\s*(?:please\s+)?ask ((?:the|my|our|a|an) (?:shop|seller|business|company|provider|host|sender|organizer))\b/i, 'Reply to $1')
    .replace(/(^\s*(?:(?:can|could) you\s+)?(?:please\s+)?|[.;]\s*|\b(?:and|then)\s+)get in touch with\b/gi, '$1contact')
    .replace(/(^\s*(?:please\s+)?|[.;]\s*|\b(?:and|then)\s+)send connection requests? to\b/gi, '$1connect with')
    .replace(/(^\s*(?:(?:can|could) you\s+)?(?:please\s+)?|[.;]\s*|\b(?:and|then)\s+)send invitations? to\b/gi, '$1invite')
    .replace(/(^\s*(?:please\s+)?|[.;]\s*|\b(?:and|then)\s+)send ([^.;\n]+?) (?:a|an) connection request\b/gi, '$1connect with $2')
    .replace(/(^\s*(?:please\s+)?|[.;]\s*|\b(?:and|then)\s+)turn (?:off|on)\b/gi, '$1change')
    .replace(/\band write (each(?: one)?|them|these people|those people) (?:a |one )?(?:personal |short |brief )?note to connect\b/gi, 'and connect with $1 with a note')
    .replace(/^\s*(?:please\s+)?use (?:the|a) (?:contact )?form\b/i, 'Message the form');
  const verbs: Record<string, AuthorityKind> = { connect: 'contact', call: 'contact', send: 'message', message: 'message', reply: 'message', contact: 'contact', invite: 'contact', spend: 'spend', buy: 'spend', order: 'spend', purchase: 'spend', post: 'change', delete: 'change', change: 'change', apply: 'change', upload: 'change', set: 'change', update: 'change', save: 'change', add: 'change', create: 'change', edit: 'change', fix: 'change', book: 'change', reserve: 'change' };
  const intents = [...policyWords.matchAll(/(?:^\s*(?:(?:can|could) you\s+)?(?:please\s+)?|[.;]\s*(?:please\s+)?|\b(?:and|then)\s+(?:please\s+)?)(connect|invite|call|send|contact|message|reply|spend|buy|order|purchase|post|delete|change|apply|upload|set|update|save|add|create|edit|fix|book|reserve)\b/gi)]
    .filter(m => !/\b(?:not|never|except|excluding|avoid|how to|instructions for|tutorial|meaning of|phrase)\b|don't/i.test(policyWords.slice(0, m.index).split(/[;\n]|\.\s/).at(-1) ?? '')).map(m => m[1]!.toLowerCase());
  const addressed = addressedReplyActor(ownWords);
  const changes = unique([...intents.map(v => verbs[v]!), ...(addressed ? ['message'] : [])]) as AuthorityKind[];
  const replyIntent = !!addressed || intents.includes('reply') || intents.includes('send') && /\bsend\s+(?:(?:a|the|my)\s+)?(?:(?:short|brief)\s+)?reply\b/i.test(policyWords);
  const unquotedPeople: string[] = [];
  if (!replyIntent && changes.some(kind=>kind==='contact'||kind==='message')) {
  // Preserve unquoted recipient constraints too; a plan may resolve a list, not replace a named person.
  const quoted = quotedRanges(ownWords);
  const andBeforeQuote = quoted.some(([start]) => /\band\s*$/i.test(ownWords.slice(0, start)));
  const andAfterQuote = quoted.some(([, end]) => /^\s*,?\s*and\b/i.test(ownWords.slice(end)));
  const recipientSeparator = new RegExp(`\\s*,\\s*(?:and(?:\\s+|$))?|${andAfterQuote ? '^\\s*and(?:\\s+|$)|' : ''}${andBeforeQuote ? '\\s+and\\s*$|' : ''}\\s+and\\s+`, 'i');
  for (const m of policyWords.matchAll(/(?:^\s*(?:(?:can|could) you\s+)?(?:please\s+)?|[.;]\s*(?:please\s+)?|\b(?:and|then)\s+(?:please\s+)?)(?:connect\s+with|invite|message|contact|send\s+(?:(?:a|the)\s+)?(?:message|note)\s+to)\s+([^.;\n]+)/gi)) {
    // J2 F5: a span that starts with the place after a quoted name ("Invite "A" on Site") loses that phrase, up to the
    // next recipient separator; a recipient after it ("... on Site and B") stays (Codex review).
    const span=siteAfterQuotedName(ownWords, m[1]!, policyWords.slice(0, m.index + m[0].length - m[1]!.length))
      ? m[1]!.replace(/^\s*(?:on|at|via|through|using)\s+[\s\S]*?(?=\s*,|\s+and\s+|$)/i, '') : m[1]!;
    const names=span.split(/\s+\b(?:on|at|via|through|using|with|about|so|because|then|to\s+connect|and\s+(?:send|message|contact|connect|invite|find|search|read))\b/i)[0]!;
    // Empty quote-masked suffixes add no person. Without any literal recipient,
    // retain an incomplete request's constraint instead of enabling name fallback.
    // bug-quoted-recipient-conjunction: quotes are masked before this split, so a span may begin or end with the
    // conjunction that sat beside a quoted name ("and Dara Finch", "and "). Only then is an edge "and" a separator (and
    // after a comma: "A, B, and C"); an unquoted name that starts or ends with the word And stays whole (integrator 20:48Z).
    // bug-name-and-delivery-modifier: a complete trailing delivery modifier ("without a note") comes off the whole span
    // before it is split, so "Anders And without a note" keeps the name's own And and the modifier is never a person.
    // A lowercase "and" left at the end is the conjunction before the modifier ("Ben Ray and without a note", Codex
    // review); a capital one is the name's own ("Anders And", integrator 20:48Z).
    // Stripped once only (the pieces are not stripped again), and an untouched span keeps its own edges for the split.
    const stripped = stripRecipientDeliveryModifier(names);
    const once = stripped !== names.trim() && stripped.replace(/\s*,\s*$/, '').replace(/\s+and$/, '').replace(/\s*,\s*$/, '');
    const stripPiece = (raw: string) => stripRecipientDeliveryModifier(raw) || (people.length ? '' : raw);
    // The last piece already lost its modifier with the whole span; each earlier one is stripped once as before (Codex:
    // "Cora Reed without a note and Ivo Marsh without a note").
    const pieces = once ? once.split(recipientSeparator).map((raw, i, all) => i < all.length - 1 ? stripPiece(raw) : raw) : names.split(recipientSeparator).map(stripPiece);
    for(const name of pieces.map(norm).filter(Boolean)) {
      if(!/^(?:these|those|this|that|him|her|it|the|my|our|your|all|each|every|them|people|contacts?|person|someone|somebody|anyone|at most)\b/i.test(name)) { people.push(name); unquotedPeople.push(name); }
    }
  }
  }
  const mode = changes.length ? 'change' : 'read';
  // Not recognizing wording is not a read-only instruction. Keep explicit restrictions,
  // but let an uncertain native action reach the broker's ordinary exact card policy.
  const explicitRead = /\b(?:read|draft)[- ]only\b|\b(?:do not|don't|never)\s+(?:(?:actually|want to|wish to)\s+)?(?:send|reply|answer|respond|message|contact|connect|invite|change|buy|delete)\b/i.test(policyWords);
  const plainRead = /^\s*(?:please\s+)?(?:read|find|search|check|inspect|research|look|summari[sz]e|compare|list|show)\b/i.test(policyWords)
    && !/\b(?:answer|respond|send|reply|ask|tell|let|connect|invite|contact|post|buy|delete|change)\b/i.test(policyWords);
  const intentUncertain = !explicitRead && (!changes.length && !plainRead
    || intents.length>0 && intents.every(v=>v==='send') && !replyIntent && !/\b(?:message|email|mail)\b/i.test(policyWords));
  // The contract marks original profile/site targets as customer-typed or pasted, unlike later added targets.
  const recipientWords = unique(people);
  const quotedPeople = unique(quotedCandidates.map(m=>norm(m.value)).filter(name=>recipientWords.includes(name)));
  const peopleUrls = targets.flatMap(t => t.kind === 'profile_url' ? [new URL(t.canonicalUrl).href] : []);
  for (const target of targets) {
    if (target.kind === 'profile_url' || target.kind === 'site') {
      const url = target.kind === 'site' ? target.origin : target.canonicalUrl;
      sites.push(site(url)); resources.push(new URL(url).href);
    } else if (target.kind === 'person') people.push(norm(target.name));
  }
  const explicitLimits = Object.keys(limits);
  if (people.length || peopleUrls.length) limits.people ??= unique([...people, ...peopleUrls]).length;
  if (!changes.includes('message') && !intentUncertain) limits.messages ??= 0;
  if (!changes.includes('spend')) limits.money ??= 0;
  if (mode === 'read' && !intentUncertain) { limits.messages = 0; limits.people = 0; limits.money = 0; }
  const order = intents.some(v => ['order', 'buy', 'purchase'].includes(v));
  const unitNames = new Intl.DisplayNames(['en'], { type: 'currency' });
  const currencyUnits = [...new Set(Intl.supportedValuesOf('currency').map(code => unitNames.of(code)!.split(/\s+/).at(-1)!.toLowerCase().replace(/[^a-z]/g, '')).filter(Boolean))];
  const currencyWords = new RegExp(`\\b(?:${currencyUnits.join('|')})s?\\b`, 'i');
  const task = { reply: replyIntent, note: /\bnote\b/i.test(policyWords) && !/\b(?:without|no|never|do not|don't)\b[^.;\n]*\bnote\b/i.test(policyWords), form: /^\s*(?:please\s+)?use (?:the|a) (?:contact )?form\b/i.test(withoutQuoted(ownWords)), order, basket: order || /^\s*(?:please\s+)?(?:put|add)\b[\s\S]*\b(?:basket|cart)\b/i.test(policyWords),
    contacts: (changes.includes('contact') || changes.includes('message') && !replyIntent) && !people.length && !peopleUrls.length && /\b(?:find|search|list|them|these|those|above|shown|listed)\b/i.test(policyWords),
    unpricedOrder: order && !currencyWords.test(policyWords) && !/\b[A-Z]{3}\b/.test(policyWords) && !/[$€£¥]|\b(?:usd|eur|gbp|dollars?|euros?|pounds?|budget|spend|price|cost|under|over|maximum|minimum|max|ceiling|capped|cap|within|below|above|at most|up to|less than|more than|limit|afford|cheap|expensive|reasonable)\b/i.test(policyWords) };
  const record: JobAuthority = { ...(preparation ? {preparationOnly:true as const} : {}), quotedPeople, ...(explicitRead ? {explicitRead:true as const} : {}), ...(intentUncertain ? {intentUncertain:true as const} : {}), task, version: 1, requestSha256: sha256(ownWords), sites: unique(sites), resources: unique(resources), peopleUrls, sourceText: ownWords, explicitLimits, discovery, people: unique(people), recipientWords, unquotedPeople: unique(unquotedPeople), accounts: unique(accounts), mode, changes, limits,
    totals: { people: [], messages: 0, money: 0, moneyByCurrency: {}, sites: [], accounts: [] }, questions: [], reservations: [], events: [] };
  if (aliases) {
    const physicalSites = new Map<string, Set<string>>();
    const expand = (raw: string) => [raw, ...aliases(raw).map(value => {
      const u = new URL(value); if (!/^https?:$/.test(u.protocol) || u.username || u.password) throw new Error('invalid host authority alias');
      const original = new URL(raw); if (/^https?:$/.test(original.protocol)) {const names=physicalSites.get(u.origin) ?? new Set<string>(); names.add(original.origin);physicalSites.set(u.origin,names);}
      return u.href;
    })];
    record.resources = unique(record.resources!.flatMap(expand));
    record.peopleUrls = unique(record.peopleUrls!.flatMap(expand));
    record.siteAliases = Object.fromEntries([...physicalSites].filter(([,originals])=>originals.size===1).map(([physical,originals])=>[physical,[...originals][0]!]));
    record.sites = unique([...record.sites, ...record.resources.flatMap(raw => {const u=new URL(raw); return /^https?:$/.test(u.protocol)?[u.origin]:[];})]);
  }
  return record;
}
function cleanStep(input: AuthorityStep): AuthorityStep {
  if (!input || typeof input.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(input.id)) throw new Error('invalid authority step id');
  if (!['read', 'contact', 'message', 'spend', 'change', 'grant'].includes(input.kind)) throw new Error('invalid authority kind');
  for (const v of [input.person, input.account]) if (v !== undefined && (typeof v !== 'string' || !norm(v) || v.length > 512)) throw new Error('invalid authority identity');
  if ((input.kind !== 'read' || input.actionSha256 !== undefined) && !/^[a-f0-9]{64}$/.test(input.actionSha256 ?? '')) throw new Error('missing broker action digest');
  if (['contact', 'message'].includes(input.kind) && !input.person && !input.recipients?.length) throw new Error('missing authority recipient');
  if (input.kind === 'spend' && !input.priceUnknown && (typeof input.amount !== 'number' || !Number.isFinite(input.amount) || input.amount < 0 || !Number.isSafeInteger(Math.round(input.amount * 100)) || Math.abs(input.amount * 100 - Math.round(input.amount * 100)) > 1e-6 || !/^[A-Z]{3}$/.test(input.currency ?? ''))) throw new Error('invalid authority amount');
  if (input.priceUnknown && (input.kind !== 'spend' || input.amount !== undefined || input.currency !== undefined || input.operation !== 'purchase')) throw new Error('invalid unpriced purchase');
  if (input.operation !== undefined && !['reply', 'named_reply', 'unmatched_reply', 'reply_form', 'basket', 'purchase', 'listed_contact', 'contact_note', 'listed_contact_note'].includes(input.operation)) throw new Error('invalid native operation');
  if (input.kind !== 'spend' && (input.amount !== undefined || input.currency !== undefined)) throw new Error('unexpected authority amount');
  let recipients: AuthorityStep['recipients'];
  if (input.recipients !== undefined) {
    if (!['contact', 'message'].includes(input.kind) || input.person !== undefined || !Array.isArray(input.recipients) || !input.recipients.length || input.recipients.length > 100) throw new Error('invalid authority recipients');
    recipients = input.recipients.map(r => {
      if (!r || typeof r.person !== 'string' || !norm(r.person) || r.person.length > 512 || typeof r.targetUrl !== 'string') throw new Error('invalid authority recipient');
      const u = new URL(r.targetUrl);
      if (site(u.href) !== site(input.site)) throw new Error('authority recipient site differs');
      return { person: norm(r.person), targetUrl: u.href };
    }).sort((a, b) => a.targetUrl.localeCompare(b.targetUrl) || a.person.localeCompare(b.person));
    if (new Set(recipients.map(r => r.targetUrl)).size !== recipients.length) throw new Error('duplicate authority recipient');
  }
  const targetUrl = new URL(input.targetUrl ?? input.site);
  if (site(targetUrl.href) !== site(input.site)) throw new Error('authority target site differs');
  if(input.sourceTargetUrl && site(input.sourceTargetUrl)!==site(input.site)) throw new Error('reply source site differs');
  return { ...(input.sourceTargetUrl ? {sourceTargetUrl:new URL(input.sourceTargetUrl).href}:{}), ...(input.operation ? { operation: input.operation } : {}), ...(input.priceUnknown ? { priceUnknown: true as const } : {}), id: input.id, kind: input.kind, site: site(input.site), targetUrl: targetUrl.href, ...(input.actionSha256 !== undefined ? { actionSha256: input.actionSha256 } : {}), ...(input.person ? { person: norm(input.person) } : {}), ...(recipients ? { recipients } : {}), ...(input.account ? { account: norm(input.account) } : {}), ...(input.kind === 'spend' ? { amount: input.amount, currency: input.currency } : {}) };
}
function namedActor(a: Pick<JobAuthority, 'people' | 'sourceText'>, name: string): boolean {
  if (!name) return false;
  if (a.people.includes(name)) return true;
  if (a.people.length || /^(?:them|him|her|it|me|us)$/.test(name)) return false;
  const text = norm((a.sourceText ?? '').replace(/"[^"\n]*"/g, ' '));
  let at = text.indexOf(name);
  while (at >= 0) {
    const before = text.slice(0, at);
    const after = text.slice(at + name.length);
    const clause = before.split(/[;\n]|\.\s/).at(-1) ?? '';
    const boundary = !/[\p{L}\p{N}]$/u.test(before) && !/^[\p{L}\p{N}]/u.test(after);
    const recipient = /\b(?:to|with|contact|message|call|profile of|person named)\s*$/.test(before)
      || /(?:,|\band|\bor)\s*$/.test(before) && /\b(?:to|with|contact|message|call)\b/.test(clause);
    if (boundary && recipient && !/\b(?:not|never|except|excluding|avoid)\b|don't/.test(clause)) return true;
    at = text.indexOf(name, at + 1);
  }
  return false;
}
function projected(a: JobAuthority, s: AuthorityStep): AuthorityTotals {
  const canonicalSite = a.siteAliases?.[s.site] ?? scopeSite(a,s.site) ?? s.site;
  return {
    sites: unique([...a.totals.sites, canonicalSite]),
    accounts: unique([...a.totals.accounts, ...(s.account ? [`${canonicalSite}\n${s.account}`] : [])]),
    people: unique([...a.totals.people, ...(['contact', 'message'].includes(s.kind) ? s.recipients?.map(r => r.targetUrl) ?? (s.person ? [s.targetUrl ?? s.person] : []) : [])]),
    messages: a.totals.messages + (s.kind === 'message' ? 1 : 0),
    ...(a.totals.moneyUnknown || s.priceUnknown ? { moneyUnknown: true } : {}),
    moneyByCurrency: { ...a.totals.moneyByCurrency, ...(s.kind === 'spend' && !s.priceUnknown ? { [s.currency!]: (Math.round((a.totals.moneyByCurrency[s.currency!] ?? 0) * 100) + Math.round(s.amount! * 100)) / 100 } : {}) },
    money: (Math.round(a.totals.money * 100) + (s.kind === 'spend' && !s.priceUnknown && s.currency === a.limits.currency ? Math.round(s.amount! * 100) : 0)) / 100,
  };
}
// Product resources are authority only when the ORIGINAL request names them positively.
// Discovery of public pages never authorizes a connected account. Unsupported wording asks.
function connectedReadSource(a: JobAuthority, s: AuthorityStep): boolean {
  if (s.kind !== 'read' && s.kind !== 'change') return false;
  const u = new URL(s.targetUrl ?? s.site);
  if (u.protocol !== 'mcp:') return false;
  const text = withoutQuoted(a.sourceText ?? '').replace(/https?:\/\/\S+|\S+@\S+/gi, ' ');
  if (s.kind === 'change') {
    if (u.hostname === 'account') return false;
    const name=u.hostname.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const roles=new RegExp(`\\b(?:to|in|on|from|using|through|add|create|change|update|save|edit|remove|delete)\\s+(?:my|our|the connected)\\s+${name}\\b(?=\\s*(?:$|[.!?,;]|\\b(?:app|service|for|and|or|then|with|about)\\b))`,'gi');
    return [...text.matchAll(roles)].some(m=>{
      const clause=text.slice(0,m.index!+m[0].length).split(/[.;\n]|\band\b|\bthen\b/i).at(-1)!;
      return /^\s*(?:(?:can|could) you\s+)?(?:please\s+)?(?:add|create|change|update|save|edit|remove|delete)\b/i.test(clause)
        && !/\b(?:not|never|except|excluding|avoid|tutorial|instructions|explanation|guide|meaning|phrase|how to)\b|don't/i.test(clause);
    });
  }
  const pattern = u.hostname === 'account'
    ? u.pathname === '/calendar' ? /\b(?:read|check|show|open|search|list|inspect|in|from)\s+(?:(?:in|through)\s+)?(?:my|our|the connected)\s+(?:calendar|availability|appointments?)\b(?=\s*(?:$|[.!?,;]|\b(?:for|from|between|on|at|today|tomorrow|this|next|and|or|then|to|with|about)\b))|^\s*find\s+(?:me\s+)?a\s+free\s+(?:hour|time|slot)\b(?![\s\S]*\b(?:public|web|software|articles?|documents?)\b)/gi
      : u.pathname === '/files' ? /\b(?:read|check|show|open|search|list|inspect|in|from)\s+(?:(?:in|through)\s+)?(?:my|our|the connected)\s+(?:files?|documents?)\b(?=\s*(?:$|[.!?,;]|\b(?:for|from|between|on|at|today|tomorrow|this|next|and|or|then|to|with|about)\b))/gi : null
    : new RegExp(`\\b(?:read|check|show|open|search|list|inspect|in|from)\\s+(?:(?:in|through)\\s+)?(?:my|our|the connected)\\s+${u.hostname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b(?=\\s*(?:$|[.!?,;]|\\b(?:for|from|between|on|at|today|tomorrow|this|next|and|or|then|to|with|about)\\b))`, 'gi');
  if (!pattern) return false;
  return [...text.matchAll(pattern)].some(m => !/\b(?:not|never|except|excluding|avoid)\b|don't/i.test(text.slice(0, m.index).split(/[;\n]|\.\s/).at(-1) ?? ''));
}
export function checkAuthority(a: JobAuthority, input: AuthorityStep, jobId?: string): AuthorityCheck {
  const s = cleanStep(input);
  // A repeated reservation never authorizes another effect, including after an unknown outcome.
  if (a.reservations.includes(s.id)) return { status: 'skip' };
  const totals = projected(a, s);
  const reasons: string[] = [];
  const urlHint = s.person === norm(s.targetUrl!);
  const target = new URL(s.targetUrl ?? s.site);
  let accessPath = target.pathname;
  try { for (let i = 0; i < 2; i++) accessPath = decodeURIComponent(accessPath); } catch { accessPath = '/auth'; }
  const accessRead = /^(?:auth|login|signin|sso|accounts?)\./i.test(target.hostname) || /(?:^|\/)(?:accounts?|login|signin|sign-in|signup|auth|oauth2?|sso|authorize|approve)(?:\/|$)/i.test(accessPath)
    || /\/apps\/(?:connect|install|verify)/i.test(accessPath) || [...target.searchParams].some(([k, v]) => /^(?:action|intent|operation)$/i.test(k) && /^(?:authorize|approve|connect|login|signin|sign-in)$/i.test(v));
  const fallbackRead = a.intentUncertain && s.kind === 'read' && !a.people.length && !!scopeSite(a,s.site) && !a.identityPins?.[s.targetUrl!];
  const profileDiscovery = (fallbackRead || (!!a.task?.contacts || a.changes.includes('contact') || a.changes.includes('message') && !a.task?.reply) && urlHint) && !accessRead;
  const namedReply = (a.task?.reply || a.intentUncertain) && s.operation === 'named_reply' && s.kind === 'message';
  const resolvedPerson = !!s.person && !!a.unquotedPeople?.some(name=>name.split(/\s+/).every(part=>s.person!.split(/\s+/).includes(part)));
  const notedContact = ['contact_note','listed_contact_note'].includes(s.operation ?? '') && !!a.task?.note && a.changes.includes('contact') && s.kind === 'message';
  const listed = (a.task?.contacts || !!s.person && namedActor(a,s.person) || resolvedPerson) && (a.changes.includes(s.kind) || notedContact) && ['listed_contact','listed_contact_note'].includes(s.operation ?? '') && !a.sites.length && a.discovery;
  const currentBrowser = s.kind === 'read' && s.account === 'current browser account' && /^https?:/.test(s.site) && (!!scopeSite(a,s.site) || a.discovery);
  const connected = s.kind === 'read' && new URL(s.targetUrl ?? s.site).protocol === 'mcp:';
  // Ordinary public evidence is independent of the language or intent keywords in the request.
  // A named site is context, not exclusivity. Explicit restrictions, identities and effects retain their checks.
  const identityRead = publicIdentityRoute(target);
  // Restrictions (safety reviews 1-4): read on the customer's whole raw words, NFKC-normalized with curly quotes folded,
  // nothing masked and nothing cut out, so neither a quote nor a link (IDN, IPv6, no space after it) can hide a limit
  // word; a word inside an address only adds a question. Whether the request names a site uses main's own link rule on
  // the same raw words, or a site target (a pointed page, a skill, a numbered selection).
  // Fifth safety review: every test is the union with main's own expression on the original words, so no
  // normalization (folded or fullwidth quotes, NFKC slashes) can make a request looser than before; "read-only" keeps
  // its "only".
  const original = a.sourceText ?? '';
  const rawWords = original.normalize('NFKC').replace(/[’‘]/g, "'").replace(/[“”]/g, '"');
  const siteLink = /https?:\/\/|(?<![\w@/])(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}\b/i;
  const namesSite = a.sites.length > 0 || siteLink.test(rawWords) || siteLink.test(original) || siteLink.test(withoutQuoted(original));
  const baseLimit = NO_SITE_LIMIT.test(withoutQuoted(original)) || NO_SITE_LIMIT.test(rawWords) || NO_SITE_LIMIT.test(original);
  const restrictedRead = baseLimit || namesSite && (NAMED_SITE_LIMIT.test(rawWords) || NAMED_SITE_LIMIT.test(original));
  // A durable unanswered/denied/one-use exception must not silently become a blanket read permission after upgrade: the
  // same page in any form (scheme, www, case, encoding, trailing slash, query, fragment) under any job of this root.
  // Third review: also repeated slashes, ;params and an index document name serve the same page on many servers.
  // Seventh review: decoded twice; a trailing .html/.htm and an index name with a slash after it fold too.
  const pageKey = (raw: string | undefined) => { try { const u = new URL(raw ?? ''); let path = u.pathname; try { for (let i = 0; i < 2; i++) path = decodeURIComponent(path); } catch { /* keep */ }
    path = path.replace(/;[^/]*/g, '').replace(/\/{2,}/g, '/').replace(/\/+$/, '').replace(/\/(?:index|default)\.[a-z0-9]{2,5}$/i, '').replace(/\.html?$/i, '').replace(/\/+$/, '').toLowerCase();
    return `${hostKey(u.href)}${path}`; } catch { return undefined; } };
  const page = pageKey(s.targetUrl ?? s.site);
  const priorReadQuestion = !!page && a.questions.some(q => q.step.kind === 'read' && pageKey(q.step.targetUrl ?? q.step.site) === page);
  const publicRead = !!a.sourceText?.trim() && s.kind === 'read' && /^https?:$/.test(target.protocol) && !s.person && !s.account && !accessRead && !identityRead && !restrictedRead && !priorReadQuestion;
  const originalConnected = connectedReadSource(a, s);
  if (!scopeSite(a,s.site) && !originalConnected && !listed && !publicRead && !(a.discovery && !connected && s.kind === 'read' && (!s.account || currentBrowser) && (!s.person || namedActor(a, s.person) || profileDiscovery))) reasons.push('site outside request');
  const originalProfile = a.peopleUrls?.includes(s.targetUrl!) || s.kind === 'read' && a.resources?.includes(s.targetUrl!);
  const pinned = a.identityPins?.[s.targetUrl!];
  const taskPerson = namedReply || listed || (!!scopeSite(a,s.site) || listed || a.discovery && !a.sites.length && s.kind === 'read') && (s.kind === 'read' && profileDiscovery || a.task?.contacts && (s.kind === 'contact' || notedContact)
    || !a.people.length && ((a.task?.reply || a.intentUncertain) && (s.operation === 'reply' || a.intentUncertain && s.operation === 'reply_form') || a.changes.includes('message') && s.operation === 'reply_form') && s.kind === 'message' && urlHint);
  const requestedThreads = (a.resources ?? []).filter(raw => { const u = new URL(raw); return u.pathname !== '/' || !!u.search || !!u.hash; });
  if ((a.task?.reply || a.intentUncertain) && ['reply', 'named_reply', 'reply_form'].includes(s.operation ?? '') && requestedThreads.length && !requestedThreads.includes(s.sourceTargetUrl ?? s.targetUrl!)) reasons.push('thread outside request');
  const settingsRead = s.kind === 'read' && urlHint && !!scopeSite(a,s.site) && a.changes.includes('change') && /\b(?:settings?|preferences?)\b/i.test(withoutQuoted(a.sourceText ?? '')) && /^\/(?:accounts?\/)?(?:settings?|preferences?)\/?$/i.test(target.pathname);
  const inferredNames = !a.explicitRead && a.quotedPeople !== undefined && !a.quotedPeople.length && a.recipientWords !== undefined && a.recipientWords.every(name => a.unquotedPeople?.includes(name));
  const originalPerson = settingsRead || originalProfile && (!pinned || pinned === s.person) && (inferredNames || !(a.recipientWords ?? a.people).length || namedActor(a, s.person ?? '') || resolvedPerson);
  if (s.person && !(pinned ? pinned === s.person : namedActor(a, s.person)) && !originalPerson && !taskPerson && !(s.kind === 'read' && urlHint && originalProfile)) reasons.push('person outside request');
  if (s.recipients?.some(r => !namedActor({ people: a.people, sourceText: withoutQuoted(a.sourceText ?? '') }, r.person) && !a.peopleUrls?.includes(r.targetUrl))) reasons.push('person outside request');
  if (s.account && !currentBrowser && !a.accounts.includes(s.account) && !(originalConnected && s.account === (new URL(s.site).hostname === 'account' ? 'connected account' : new URL(s.site).hostname))) reasons.push('account outside request');
  if (s.operation === 'unmatched_reply') reasons.push('mail outside request');
  const fallbackIntent = a.intentUncertain && (s.kind === 'message' && ['reply','named_reply','reply_form'].includes(s.operation ?? '') || s.kind === 'contact' && a.peopleUrls?.includes(s.targetUrl!));
  if (s.kind !== 'read' && !fallbackIntent && !a.changes.includes(s.kind) && !notedContact && !(a.task?.basket && s.operation === 'basket' && s.kind === 'change')) reasons.push('change outside request');
  if (s.kind !== 'read' && /\b(?:read|draft)[- ]only\b/i.test(withoutQuoted(a.sourceText ?? ''))) reasons.push('change outside read-only request');
  if (s.priceUnknown && (!a.task?.unpricedOrder || a.limits.money !== undefined)) reasons.push('price not verified');
  if (s.kind === 'spend' && a.totals.moneyUnknown && a.limits.money !== undefined) return { status: 'skip' }; // remaining monetary capacity is unknowable
  if (s.kind === 'grant') reasons.push('access approval');
  if (s.kind === 'spend' && !s.priceUnknown && !a.task?.unpricedOrder && (!a.limits.currency || a.limits.currency !== s.currency || a.limits.money === undefined)) reasons.push('money outside request');
  for (const k of ['people', 'messages', 'money', 'sites', 'accounts'] as const) {
    const n = Array.isArray(totals[k]) ? totals[k].length : totals[k];
    if (k === 'messages' && notedContact && !a.explicitLimits?.includes('messages')) continue;
    if (a.limits[k] !== undefined && n > a.limits[k]!) reasons.push(`${k} total exceeds ${a.limits[k]}`);
  }
  let questionId: string | undefined;
  if (reasons.length) {
    const { id: _id, ...scope } = s;
    // Bind total expansions to the projected values too: a yes to message 3 cannot allow message 4.
    const exceeded = Object.fromEntries((['people', 'messages', 'money', 'sites', 'accounts'] as const).filter(k => reasons.some(r => r.startsWith(`${k} total`))).map(k => [k, totals[k]]));
    const key = sha256(JSON.stringify({ scope, reasons, exceeded, jobId }));
    let q = a.questions.find(q => q.key === key);
    if (!q) {
      q = { id: `authority_${key}`, key, ...(jobId ? { jobId } : {}), step: scope, reasons };
      a.questions.push(q); a.events.push({ type: 'asked', questionId: q.id, ...(jobId ? { jobId } : {}), stepId: s.id, reasons, step: scope });
      return { status: 'ask', questionId: q.id };
    }
    const answer = a.events.find(e => (e.type === 'yes' || e.type === 'leave_out') && e.questionId === q!.id)?.type;
    if (answer !== 'yes' || a.events.some(e => e.type === 'reserved' && e.questionId === q!.id)) {
      a.events.push({ type: 'skipped', questionId: q.id, stepId: s.id });
      return { status: 'skip', questionId: q.id };
    }
    questionId = q.id;
    a.events.push({ type: 'reserved', questionId: q.id, stepId: s.id, ...(jobId ? { jobId } : {}), step: scope });
  } else { const { id: _id, ...scope } = s; a.events.push({ type: 'reserved', stepId: s.id, ...(jobId ? { jobId } : {}), step: scope }); }
  if (s.person && !urlHint && originalProfile && !pinned) (a.identityPins ??= {})[s.targetUrl!] = s.person;
  a.totals = totals; a.reservations.push(s.id);
  return { status: 'allowed', ...(questionId ? { questionId } : {}), ...(s.kind === 'read' ? { origin: questionId ? 'url' as const : ledgerOrigin(a, s.site) } : {}) };
}
// Only the customer-authenticated broker surface may call this; never expose it to the agent.
export function answerAuthority(a: JobAuthority, questionId: string, answer: 'yes' | 'leave_out'): void {
  if (!['yes', 'leave_out'].includes(answer)) throw new Error('invalid authority answer');
  const q = a.questions.find(q => q.id === questionId);
  if (!q) throw new Error('unknown authority question');
  const recorded = a.events.find(e => (e.type === 'yes' || e.type === 'leave_out') && e.questionId === questionId)?.type;
  if (recorded !== undefined) { if (recorded === answer) return; throw new Error('authority question already answered'); }
  q.answer = answer; a.events.push({ type: answer, questionId });
}
// A reservation is permission to try, never evidence that a page opened or an outward action succeeded.
export function authorityReceipt(a: JobAuthority, jobId?: string): string {
  return a.events.filter(e => e.type === 'asked' && (!jobId || e.jobId === jobId)).map(asked => {
    const reserved = a.events.some(e => e.type === 'reserved' && e.questionId === asked.questionId && !a.events.some(r => r.type === 'released' && r.stepId === e.stepId));
    const answered = a.events.find(e => (e.type === 'yes' || e.type === 'leave_out') && e.questionId === asked.questionId);
    const step = asked.step!;
    const group = step.recipients?.map(r => r.targetUrl.startsWith('mailto:') ? r.person : `${r.person} (${r.targetUrl})`).join(', ');
    const url = new URL(step.targetUrl ?? step.site);
    const location = url.protocol === 'mcp:' ? url.hostname === 'account' ? `the connected ${url.pathname.slice(1)}` : `the connected ${url.hostname} app` : step.targetUrl ?? step.site;
    const target = group ? `${step.kind === 'contact' ? 'Contact' : 'Message'} to ${group}${step.account ? ` using account ${step.account}` : ''}`
      : [step.amount !== undefined ? `${step.currency} ${step.amount}` : undefined, location,
        step.person && !/^https?:\/\//.test(step.person) ? step.person : undefined, step.kind === 'read' && url.protocol === 'mcp:' && step.account === (url.hostname === 'account' ? 'connected account' : url.hostname) ? undefined : step.account].filter(Boolean).join(', ');
    const totals = asked.reasons!.flatMap(reason => {
      const match = /^(people|messages|money|sites|accounts) total exceeds (.+)$/.exec(reason);
      if (match && match[2] === '0' && !a.explicitLimits?.includes(match[1]!)) return [];
      return match ? [`over your limit of ${match[2]} ${match[1] === 'money' ? step.currency ?? a.limits.currency ?? 'money' : match[1]}`] : [];
    });
    const why = totals.length ? ` (${totals.join('; ')})` : '';
    if (answered?.type === 'yes') return `${target}: you said yes${why}; ${reserved ? 'this step was allowed.' : 'this step was not taken.'}`;
    return `${target}: left out${why}${answered?.type === 'leave_out' ? ' as you chose.' : ' because you did not answer.'}`;
  }).join('\n');
}

// Only broker evidence that a proposal expired, was rejected or was never done may release a hold.
// Unknown/attempting effects are retained, and the spent attempt token is never reusable.
export function releaseAuthority(a: JobAuthority, stepId: string): void {
  if (!a.reservations.includes(stepId) || a.events.some(e => e.type === 'released' && e.stepId === stepId)) return;
  a.events.push({ type: 'released', stepId });
  const released = new Set(a.events.filter(e => e.type === 'released').map(e => e.stepId));
  a.totals = { people: [], messages: 0, money: 0, moneyByCurrency: {}, sites: [], accounts: [] };
  for (const e of a.events) if (e.type === 'reserved' && e.step && e.stepId && !released.has(e.stepId)) a.totals = projected(a, { ...e.step, id: e.stepId });
}
