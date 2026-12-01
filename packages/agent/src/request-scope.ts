import { createAuthority, invitationPreparationRequest } from '@tallis/broker';
import {numberedInvitationRequest,savedListInvitationRequest,stripRecipientDeliveryModifier} from '../../broker/src/job-authority.ts';

// Only the current customer's request supplies intent. Prior turns, plans and
// model-selected job classes are data, never permission to borrow a people list.
export function outwardPeopleRequest(words: string): boolean {
  if (typeof words !== 'string' || !words.trim()) return false;
  const intent = createAuthority(words);
  return intent.mode === 'change' && !intent.explicitRead && !intent.intentUncertain
    && intent.changes.some(kind => kind === 'contact' || kind === 'message');
}
// Mirror the broker's quote boundaries. Escaped inner quotes never turn a
// message payload into another command; apostrophes inside words stay ordinary.
function requestWords(words: string): string {
  const endings: Record<string, string> = { '"': '"', "'": "'", '“': '”', '‘': '’' };
  const word = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
  let out = '', from = 0, start = 0, end = '';
  for (let i = 0; i < words.length; i++) {
    if (words[i] === '\\') { i++; continue; }
    const c = words[i]!;
    if (end) {
      if (c === end && (!["'", '’'].includes(end) || !word(words[i + 1]))) {
        out += words.slice(from, start) + ' '; from = i + 1; end = '';
      }
    } else if (endings[c] && (c === '"' || c === '“' || !word(words[i - 1]))) {
      end = endings[c]!; start = i;
    }
  }
  return (out + words.slice(from, end ? start : words.length)).trim();
}
// The list must be the recipient of this command, not an object mentioned in
// an earlier research clause or in a message directed back to the customer.
const listRecipient = String.raw`(?:them|(?:these|those) people|(?:(?:everyone|everybody|(?:the )?people)\s+(?:(?:on|from|in)\s+(?:the|that|this|your)\s+(?:(?:saved|original)\s+)?list|(?:(?:listed|shown)\s+)?above))|(?:the|this|that|your)\s+(?:(?:saved|original)\s+)?list)`;
const quantity = String.raw`(?:(?:all|each)(?:\s+of)?\s+)?`;
// A bounded subset still names saved recipients; it does not request the whole list.
const recipientQuantity = String.raw`(?:${quantity}|(?:(?:at most|up to)\s+)?\d+\s+)`;
const command = String.raw`^(?:(?:and|then)\s+)?(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?`;
const end = String.raw`(?=\s*(?:$|[.!?,;:]|\b(?:with|without|about|using|via|on|at|for|to|saying|so|before|and|then|who|whose)\b))`;
const leadingAction = new RegExp(`${command}(?:connect|invite|contact|message|call|get in touch with|send)\\b`, 'i');
const wholeInvitations = new RegExp(`${command}(?:connect(?:\\s+(?:with|to))?|invite)\\s+${quantity}${listRecipient}[.!?]*$`, 'i');
const listCommands = [
  new RegExp(`${command}(?:connect(?:\\s+(?:with|to))?|invite|contact|message|call|get in touch with)\\s+${recipientQuantity}${listRecipient}${end}`, 'i'),
  new RegExp(`${command}send\\s+(?:(?:a|the|this|that|same|short|brief|personal)\\s+)*(?:messages?|invitations?|connection requests?)\\s+to\\s+${recipientQuantity}${listRecipient}${end}`, 'i'),
  new RegExp(`${command}send\\s+${recipientQuantity}${listRecipient}\\s+(?:(?:a|the|this|that|same|short|brief|personal)\\s+)*(?:messages?|invitations?|connection requests?)\\b`, 'i'),
];
// This recognizes recipient syntax only; actual displayed rows and source proof
// are checked before a numbered request gains any person authority.
function numberedRecipient(words: string): string | null {
  const text = requestWords(invitationPreparationRequest(words) ?? numberedInvitationRequest(words) ?? words);
  const match = new RegExp(`${command}(?:connect(?:\\s+(?:with|to))?|invite|contact|message|call|get in touch with)\\s+(.+)$`, 'i').exec(text);
  if (!match) return null;
  const body = stripRecipientDeliveryModifier(match[1]!);
  const recipient = body.split(/\s+(?:about|saying|regarding)\s+/i)[0]!;
  // A quantity is not an ordinal selection. Keep the existing bounded-list path.
  if (/^\d+\s+(?:people|persons?|contacts?|invitations?|messages?)\b/i.test(body)) return null;
  return /(?:^\s*#?\d|\b(?:numbers?|rows?)\s+#?\d|(?:,|\band\b)\s*#?\d)/i.test(recipient) ? body : null;
}
export type NumberedListSelection = { kind: 'selected'; numbers: number[] } | { kind: 'invalid' };
export function numberedListSelection(words: string, rows: readonly {number: number; name: string}[]): NumberedListSelection | null {
  const recipient = numberedRecipient(words);
  if (recipient === null || !outwardSavedListRequest(words)) return null;
  const invalid: NumberedListSelection = {kind: 'invalid'};
  if (!rows.length || rows.some(row => !Number.isSafeInteger(row.number) || row.number < 1)
    || new Set(rows.map(row => row.number)).size !== rows.length) return invalid;
  let body = recipient.replace(/\s+(?:from|on|in)\s+(?:the|that|this|your)\s+(?:(?:saved|original)\s+)?list[.!?]*$/i, '').replace(/[.!?]+$/, '').trim();
  const named = new Set<number>();
  const names = [...new Set(rows.map(row => row.name))].sort((a,b) => b.length-a.length);
  const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  for (const name of names) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${escape(name)}(?=$|[^\\p{L}\\p{N}])`, 'giu');
    if (!re.test(body)) continue;
    const matches = rows.filter(row => row.name.normalize('NFC').toLowerCase() === name.normalize('NFC').toLowerCase());
    if (matches.length !== 1) return invalid;
    named.add(matches[0]!.number);body = body.replace(re, '$1');
  }
  body = body.replace(/\b(?:numbers?|rows?)\s*/gi, '').trim();
  if (named.size) body = body.replace(/^[\s,()&]+|[\s,()&]+$/g, '').replace(/^(?:and\s+)+|(?:\s+and)+$/gi, '').trim();
  const unit = String.raw`#?\d+(?:\s*[-–]\s*#?\d+)?`;
  if (!new RegExp(`^${unit}(?:(?:\\s*,\\s*(?:and\\s+)?|\\s+(?:and|&)\\s+)${unit})*$`, 'i').test(body)) return invalid;
  const selected = new Set<number>();
  for (const match of body.matchAll(/#?(\d+)(?:\s*[-–]\s*#?(\d+))?/g)) {
    const from=Number(match[1]),to=Number(match[2]??match[1]);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from<1 || to<from || to-from>=rows.length) return invalid;
    for(let n=from;n<=to;n++){if(!rows.some(row=>row.number===n))return invalid;selected.add(n);}
  }
  if (!selected.size || named.size && (named.size!==selected.size || [...named].some(n=>!selected.has(n)))) return invalid;
  return {kind:'selected',numbers:rows.filter(row=>selected.has(row.number)).map(row=>row.number)};
}

export function outwardSavedListRequest(words: string): boolean {
  if (!outwardPeopleRequest(words)) return false;
  if (savedListInvitationRequest(words)) return true;
  const intent = createAuthority(words);
  // Reported or non-leading clauses retain ordinary broker authority.
  // Only an actual leading command may borrow a previous chat list.
  const commandWords = invitationPreparationRequest(words) ?? numberedInvitationRequest(words) ?? words;
  return !intent.task?.reply && leadingAction.test(commandWords.trim())
    && (numberedRecipient(commandWords) !== null || listCommands.some(pattern => pattern.test(requestWords(commandWords))));
}

// No selection or qualifier: every member is part of this invitation request.
export function wholeSavedListRequest(words: string, sourceSize?: number): boolean {
  if (!outwardSavedListRequest(words)) return false;
  const invitation = savedListInvitationRequest(words);
  if (invitation) return invitation.count === undefined || invitation.count === sourceSize;
  if (wholeInvitations.test(words.trim())) return true;
  const intent = createAuthority(words);
  // An exact numbered preparation covers the whole list only after source-size
  // validation; subset/filter wording never becomes a whole-list command.
  return intent.preparationOnly === true && sourceSize !== undefined
    && intent.limits.people === sourceSize
    && /\b(?:these|those)\s+[a-z0-9]+\s+people\b/i.test(requestWords(words))
    && /^Invite at most \d+ people from that list(?:\s+(?:for (?:my|our) review|so (?:I|we) can review them(?: before anything is sent)?))?[.!?]*$/i.test(invitationPreparationRequest(words) ?? '');
}

// Reuses the same recipient parser; this gate limits prebinding to blank invitations.
export function blankNumberedRequest(words: string): boolean {
  const commandWords = numberedInvitationRequest(words) ?? words;
  return outwardSavedListRequest(words) && numberedListSelection(words, []) !== null
    && new RegExp(`${command}(?:connect|invite)\\b`, 'i').test(commandWords.trim())
    && !/\b(?:with|add|include|write)\s+(?:(?:a|the|this|that|short|personal)\s+)*(?:note|message)\b/i.test(commandWords);
}
