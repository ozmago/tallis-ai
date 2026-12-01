// Customer references are authority; source labels only bind a requested reference to a candidate URL.
import { createAuthority } from '@tallis/broker';
import { siteAfterQuotedName, stripRecipientDeliveryModifier } from '../../broker/src/job-authority.ts';
import { accountPageUrl } from '@tallis/browser';
export interface PersonReference { name: string; facts: string[]; pageFacts?: boolean }
const wordsOf = (value: string) => value.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const compact = (value: string) => value.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+|\p{M}/gu, '');
const whole = (text: string, value: string) => !!wordsOf(value) && (' ' + wordsOf(text) + ' ').includes(' ' + wordsOf(value) + ' ');
const generic = /^(?:me|you|us|them|him|her|it|myself|yourself|someone|somebody|anyone|everyone|people|person|customers?|clients?|candidates?|prospects?|contacts?|matching|potential|suitable|qualified|new|any|all|each|every|these|those|this|that|then|check)\b/i;
// A verb inside a denial, quotation or unrelated sentence is not a selection.
export function selectsCurrentPeopleList(words: string): boolean {
  return /^(?:please\s+)?(?:connect(?:\s+with)?|invite|message|contact|call|(?:read|open|view)(?:\s+(?:the\s+)?profiles?(?:\s+of)?)?)\s+(?:all(?:\s+of)?\s+)?(?:them|these people|those people|everyone (?:on|from|in) (?:the|this|that|your) list)[.!?]*$/i.test(words.trim());
}
export function customerPersonReferences(ownWords: string): PersonReference[] {
  const references: PersonReference[] = [];
  // `before`: the masked request before this term (pattern terms only), for the site phrase rule below.
  const add = (raw: string, literal = false, parsedRecipient = false, before?: string) => {
    // Strip only a complete trailing delivery modifier in the supported request
    // grammar (English). Quoted names remain literal, including words like Note.
    if (literal) {
      const name = raw.trim();
      if (name && name.length <= 250 && !/[<>]|https?:\/\//i.test(name) && !generic.test(name)) references.push({ name, facts: [] });
      return;
    }
    const term = (parsedRecipient ? raw : stripRecipientDeliveryModifier(raw)).replace(/\s+on\s+https?:\/\/.*$/i, '').trim().replace(/^["“'‘]|["”'’]$/g, '').split(/\s+\b(?:so|then|with|about|in my|in our|on https?:|to connect|to learn|to ask)\b/i)[0]!.trim().replace(/[.!?]+$/, '');
    if (!term || term.length > 250 || /[<>]|https?:\/\//i.test(term) || generic.test(term)) return;
    // J2 F5: masked quotes leave a span that starts with the place after a quoted name ('Invite "A" on Site.'): a place,
    // not a person, by the broker's rule.
    if (siteAfterQuotedName(ownWords, raw, before)) return;
    const role = /^(?:the|my|our)\s+(.+?)\s+(?:of|at|from)\s+(.+)$/i.exec(term);
    if (role) {
      if (!generic.test(role[1]!) && !/^(?:a|an|any|some|each|every)\b/i.test(role[2]!)) references.push({ name: '', facts: [role[1]!, role[2]!] });
      return;
    }
    const qualified = /^(.+?)\s+(?:(?:who works|working)\s+)?(?:at|from)\s+(.+)$/i.exec(term);
    references.push(qualified ? { name: qualified[1]!, facts: [qualified[2]!] } : { name: term, facts: [] });
  };
  // Each piece keeps its place in the masked request (`at` is where raw starts), so a site phrase is judged where it is.
  const split = (raw: string, at: number) => {
    let from = 0;
    for (const sep of [...raw.matchAll(/\s*(?:,|\band\b|\bor\b|&)\s*/gi), null]) {
      const to = sep ? sep.index : raw.length;
      add(raw.slice(from, to), false, false, request.slice(0, at + from));
      if (sep) from = sep.index + sep[0].length;
    }
  };
  // Reuse the broker's original-recipient grammar, never its discovery/uncertain-intent fallbacks.
  const authority = createAuthority(ownWords);
  for (const name of authority.recipientWords ?? []) add(name, authority.quotedPeople?.includes(name), true);
  let request = ownWords.split(/\b(?:with\s+(?:(?:this|the|a)\s+)?(?:message|note|text|body)|saying|body\s*:|text\s*:)\s*/i)[0]!;
  const endings: Record<string, string> = { '"': '"', '“': '”', "'": "'", '‘': '’' };
  const spans: [number, number][] = [];
  let start = -1, end = '';
  const letter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  for (let i = 0; i < request.length; i++) {
    const c = request[i]!;
    if (end) {
      if (c === end && !(c === "'" && letter(request[i - 1]) && letter(request[i + 1]))) {
        const before = request.slice(0, start);
        if (/\b(?:message|contact|invite|with|to|profile of|person named|read)\s*$/i.test(before)
          && !/\b(?:not|never|except|excluding|avoid)\b|don't/i.test(before.split(/[.;\n]/).at(-1) ?? '')) add(request.slice(start + 1, i), true);
        spans.push([start, i + 1]); end = ''; start = -1;
      }
    } else if (endings[c] && (c !== "'" || !letter(request[i - 1]))) { start = i; end = endings[c]!; }
  }
  if (start >= 0) spans.push([start, request.length]);
  for (const [from, to] of spans.reverse()) request = request.slice(0, from) + ' '.repeat(to - from) + request.slice(to);
  const patterns = [
    /\b(?:call|meeting)\s+with\s+([^.!?\n]+)/dgi,
    /\b(?:connect\s+with|invite|contact|message(?:\s+to)?|profile(?:s)?\s+of|person\s+named)\s+([^.!?\n]+)/dgi,
    /\blook\s*up\s+(.+?)\s+in\s+(?:my|our|the)\s+(?:messages|contacts)\b/dgi,
    /\b(?:read|open|view)\s+([^.!?\n]+?)(?:'s|’s)?\s+profile\b/dgi,
    /\bwhat\s+(?:did|does|has)\s+(.+?)\s+(?:post|write|say|publish)\b/dgi,
    /\bintroduce\s+(?:me|us)\s+to\s+([^.!?\n]+)/dgi,
  ];
  for (const pattern of patterns) for (const hit of request.matchAll(pattern)) {
    if (/\b(?:not|never|except|excluding|avoid)\b|don't/i.test(request.slice(0, hit.index).split(/[.;\n]/).at(-1) ?? '')) continue;
    split(hit[1]!, hit.indices![1]![0]);
  }
  // The customer's own named list differs from an earlier model answer or page list.
  if (/\b(?:connect|invite|contact|message|call)\b[\s\S]*\b(?:list|names|people)\b/i.test(request) && !/\b(?:not|never|except|excluding|avoid)\b|don't/i.test(request)) {
    for (const hit of request.matchAll(/^\s*(?:\d+[.)]|[-*])\s+(?:\*\*)?([^\n[—–]+?)(?:\*\*)?\s*$/gm)) add(hit[1]!);
  }
  return references.filter(ref => ref.facts.length || !references.some(other => wordsOf(other.name) === wordsOf(ref.name) && other.facts.length))
    .filter((ref, i, all) => all.findIndex(other => wordsOf(other.name) === wordsOf(ref.name) && JSON.stringify(other.facts.map(wordsOf)) === JSON.stringify(ref.facts.map(wordsOf))) === i);
}
export function personMatchesReference(ref: PersonReference, person: { name: string; headline?: string; details?: string }): boolean {
  const actual = wordsOf(person.name), requested = wordsOf(ref.name);
  const name = !requested || requested === actual || !requested.includes(' ') && actual.split(' ')[0] === requested;
  if (ref.facts.length && /\b(?:former|formerly|previous|previously|not|never|no longer|used to)\b/i.test(person.headline ?? '')) return false;
  return name && ref.facts.every(fact => whole((person.headline ?? '') + (ref.pageFacts ? ' ' + (person.details ?? '') : ''), fact));
}
export function personMatchesReferences(references: readonly PersonReference[], person: { name: string; headline?: string; details?: string }): boolean {
  const named = references.filter(reference => reference.name && personMatchesReference({ ...reference, facts: [] }, person));
  return named.length ? named.every(reference => personMatchesReference(reference, person)) : references.some(reference => !reference.name && personMatchesReference(reference, person));
}
export function customerNamesPerson(ownWords: string, person: { name: string; headline?: string; details?: string }): boolean {
  return personMatchesReferences(customerPersonReferences(ownWords), person);
}
// A name-shaped candidate address permits identity inspection, not identity proof.
// The arrival fence still checks the actual name and given work facts before exposing a read.
export function customerNamesProfileCandidate(ownWords: string, raw: string): boolean {
  return profileCandidateMatchesReferences(customerPersonReferences(ownWords), raw);
}
export function profileCandidateMatchesReferences(references: readonly PersonReference[], raw: string): boolean {
  try {
    if (accountPageUrl(raw, false)) return false;
    const url = new URL(raw); let path = url.pathname;
    for (let i = 0; i < 2; i++) path = decodeURIComponent(path);
    const parts = path.split('/').filter(Boolean);
    const at = parts.findIndex(part => /^(?:in|u|users?|members?|profiles?|contributors?|authors?)$/i.test(part) || part.startsWith('@'));
    const slug = at < 0 ? '' : parts[at]!.startsWith('@') ? parts[at]!.slice(1) : parts[at + 1] ?? '';
    const key = compact(slug);
    return !!key && references.some(ref => {
      if (!ref.name) return false;
      const named = compact(ref.name);
      return key === named || key.startsWith(named) && (/^\d/.test(key.slice(named.length)) || !wordsOf(ref.name).includes(' ') && wordsOf(slug).split(' ')[0] === wordsOf(ref.name));
    });
  } catch { return false; }
}
