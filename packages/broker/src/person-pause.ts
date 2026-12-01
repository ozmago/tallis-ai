// bug-any-site-unknown-ends-named-batch (decision 46; design r3 A, integrator 2026-11-07): on a site target an unknown
// web change pauses the whole site, with one exception. A one-person action (Connect, Invite, Send invitation(s),
// Send..., Reply, carrying the browser's own "Conversation: person" key and at most one body field) for ANOTHER person
// the customer named is not paused by it, so a request that names several people tries the others. The same person
// stays paused at any address. Anything that is not such an action (uploads, toggles, forms, money, a list row, an
// older proposal without its form, a heading that is not a person the request names) keeps the site paused, either
// way round. Never a reason to act: it can only lift one pause.
import type { OutwardKind, WebChange } from "@tallis/contracts";
import { sha256 } from "./util.ts";

export const PERSON_FIELD = "Conversation: person";
const PERSON_CONTROL = /^(?:invite|send invitations?|connect|send(?: reply| message| now)?|reply)$/i;
const BODY = /^(?:Note|Message|Write a message|Reply)$/;

interface Acting { kind: OutwardKind; web?: WebChange }

// The person key of a one-person action, or null for anything else.
export function personKey(a: Acting): string | null {
  const web = a.web;
  if (a.kind !== "web.other" || !web || web.control.role !== "button" || !PERSON_CONTROL.test(web.control.name.trim().replace(/\s+/g, " "))) return null;
  const people = web.fields.filter((f) => f.label === PERSON_FIELD);
  const rest = web.fields.filter((f) => f.label !== PERSON_FIELD);
  if (people.length !== 1 || rest.length > 1 || rest.some((f) => !BODY.test(f.label))) return null;
  return people[0]!.valueSha256;
}

// The heading's words as the integrator's guard reads them: NFKC, lowercased, punctuation dropped.
export function nameWords(name: string): Set<string> {
  return new Set(name.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean));
}

// Safety review of the code (2026-11-07, finding 1): a page's single heading is often its title ("Search results",
// "Messaging"), so a key alone is no person. The key must be exactly a person the customer named (the job authority's
// people, the same comparison the authority uses for a conversation's person), else it is no one we can tell apart.
function namedPerson(key: string, named: readonly string[]): string | undefined {
  return named.find((person) => sha256(person) === key);
}

// True only when both are one-person actions for two people the request names, and neither name's word set holds the
// other's (integrator's guard: "ada north" inside "ada north lee" is the same person; the safe side, rare).
export function otherPerson(unknown: Acting, next: Acting, namedUnknown: readonly string[], namedNext: readonly string[]): boolean {
  const a = personKey(unknown), b = personKey(next);
  if (!a || !b || a === b) return false;
  const x = namedPerson(a, namedUnknown), y = namedPerson(b, namedNext);
  if (!x || !y) return false;
  const wx = nameWords(x), wy = nameWords(y);
  const [small, large] = wx.size <= wy.size ? [wx, wy] : [wy, wx];
  return small.size > 0 && ![...small].every((w) => large.has(w));
}
