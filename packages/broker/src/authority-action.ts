// Reuse the action card's identity. Never bind an authority exception to model rationale or refs.
import type { OutwardActionInput } from '@tallis/contracts';
import type { AuthorityStep } from './job-authority.ts';
import { cardSha256For } from './action-hash.ts';
import { canonicalJson, sha256 } from './util.ts';
export const AUTHORITY_REFUSED = 'This step is outside this task. Leave it out and continue with the requested work.';
export interface AuthorityMoney { amount: number; currency: string }
// Only the browser's single-person certificate and an otherwise body-only form
// can identify an invitation. Labels alone never prove a selected recipient.
export function invitationEffect(input: Pick<OutwardActionInput, 'kind' | 'web' | 'targetProof' | 'canonicalUrl'>): 'contact' | 'message' | undefined {
  if (input.kind !== 'web.other' || input.web?.control.role !== 'button'
    || !/^(?:invite|send invitations?)$/i.test(input.web.control.name.trim().replace(/\s+/g, ' '))
    || input.targetProof.match === 'none' || input.targetProof.observed.canonicalUrl !== input.canonicalUrl) return;
  const people = input.web.fields.filter(f => f.label === 'Conversation: person');
  const body = input.web.fields.filter(f => f.label !== 'Conversation: person');
  if (people.length !== 1 || body.length > 1 || body.some(f => !/^(?:Note|Message|Write a message)$/.test(f.label))) return;
  const name = input.targetProof.observed.name.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (name && people[0]!.valueSha256 !== sha256(name)) return;
  return body.some(f => f.valueSha256 !== sha256('')) ? 'message' : 'contact';
}
export function authorityAction(input: OutwardActionInput, money?: AuthorityMoney): AuthorityStep {
  const url = new URL(input.canonicalUrl);
  const noun = input.kind.split('.').at(-1)!;
  const invitation = invitationEffect(input);
  const kind = money ? 'spend' : input.web?.fields.some(f => f.label === 'Grant: kind') ? 'grant'
    : invitation ? invitation
    : input.kind === 'web.other' && /^connect$/i.test(input.web?.control.name ?? '') ? 'contact'
    : input.kind === 'web.other' && /^(?:send(?: reply| message| now| request)?|reply)$/i.test(input.web?.control.name ?? '') && input.web?.fields.some(f => /^(?:Reply|Message|Write a message)$/.test(f.label)) ? 'message'
    : noun === 'message' || noun.endsWith('_note') ? 'message' : noun === 'connect' || noun === 'call' ? 'contact' : 'change';
  const actionSha256 = cardSha256For('authority', input);
  return { id: `astep_${sha256(canonicalJson({ actionSha256, runId: input.runId, snapshotId: input.snapshotId, generation: input.generation, elementFingerprint: input.elementFingerprint }))}`,
    kind, site: /^https?:$/.test(url.protocol) ? url.origin : `${url.protocol}${url.host ? `//${url.host}` : ''}`, targetUrl: url.href, actionSha256,
    ...(['message', 'contact'].includes(kind) ? { person: input.targetProof.observed.name || input.canonicalUrl } : {}),
    ...(invitation && !money && kind !== 'grant' ? { operation: invitation === 'message' ? 'contact_note' as const : 'listed_contact' as const } : {}), ...(money ?? {}) };
}
// Reuse readWebChange's trusted Total prefix; raw form fields with that label are escaped there.
// Ambiguous currency signs, grouping, multiple totals or missing totals are not guessed.
export function authorityAmount(fields: readonly { label: string; value: string }[]): AuthorityMoney | null {
  const totals = fields.filter(f => f.label.startsWith('Total: '));
  if (totals.length !== 1) return null;
  const raw = totals[0]!.value.trim();
  const prefix = /^([A-Z]{3}|€)\s*((?:0|[1-9]\d*)(?:[.,]\d{1,2})?)$/.exec(raw);
  const suffix = /^((?:0|[1-9]\d*)(?:[.,]\d{1,2})?)\s*([A-Z]{3}|€)$/.exec(raw);
  const currency = prefix?.[1] ?? suffix?.[2];
  const number = prefix?.[2] ?? suffix?.[1];
  if (!currency || !number) return null;
  const amount = Number(number.replace(',', '.'));
  return Number.isSafeInteger(Math.round(amount * 100)) ? { amount, currency: currency === '€' ? 'EUR' : currency } : null;
}
