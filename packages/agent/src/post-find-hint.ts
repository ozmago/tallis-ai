import type {ChatTurn} from './chat-history.ts';
import type {RunRecord} from './runner.ts';
import {createAuthority, savedListInvitationRequest, stripRecipientDeliveryModifier} from '../../broker/src/job-authority.ts';
import {outwardSavedListRequest, wholeSavedListRequest} from './request-scope.ts';
import {savedListTargets} from './plan.ts';
import {sourceForChatTurn, savedListBindings} from './saved-list-selection.ts';
import {sameReadTarget} from './read-authority.ts';

// A hint detector, NEVER an intent grant. The suggested reply must arrive as a
// new authenticated customer message and pass ordinary recipient binding.
export function invitationHintLanguage(words: string): 'en' | 'es' | null {
  if (/["“”‘’]/u.test(words) || /\b(?:not|never|don't|except|excluding|another|other|no|nunca|excepto|otra|otro)\b/iu.test(words)
    || /\b(?:with|con)\s+(?:(?:a|the|this|that|short|personal|una?|esta|esa)\s+)*(?:note|message|nota|mensaje)\b|\b(?:saying|diciendo)\b/iu.test(words)) return null;
  // The ordinary authority parser can retain an unsupported "everyone ..."
  // phrase as a person constraint. It is still a list reference for a hint only;
  // any independently named person keeps this fallback out of the request.
  if (createAuthority(words).people.some(person => !/^(?:everyone|everybody)(?:\s+(?:shown|listed|above|on|from|in)\b|$)/iu.test(person))) return null;
  if (/\b(?:notes?|messages?|text|body|wording|words|greetings?|write|include|including|add|notas?|mensajes?|texto|cuerpo|palabras|saludo|escribe|incluye|a[ñn]ade)\b/iu.test(stripRecipientDeliveryModifier(words))) return null;
  // This suggests wording only. Requiring another positive command grammar here
  // would recreate the very failure the fallback is meant to explain.
  if (/^\s*[¿]?\s*(?:(?:can|could|would)\s+you\s+)?(?:please\s+)?(?:explain|tell|show|read|how|why|what|should|explica|lee|muestra|c[oó]mo|por qu[eé])\b/iu.test(words)) return null;
  const es = /(?:^|\s)(?:conecta(?:r)?|conexi[oó]n|invitar?|invitaci[oó]n|invitaciones)(?:\s|$|[.!?,])/iu.test(words)
    && /\b(?:ellos|ellas|estas|esas|personas|lista|grupo|nombres|perfiles)\b/iu.test(words);
  const en = /\b(?:connect|connection|invites?|invited|inviting|invitations?)\b/iu.test(words)
    && /\b(?:them|these|those|everyone|everybody|list|group|bunch|people|names|profiles)\b/iu.test(words);
  return es ? 'es' : en ? 'en' : null;
}

export function postFindInvitationHint(words: string, turns: readonly ChatTurn[], records: readonly RunRecord[], scope: RunRecord['chatScope']): {source: RunRecord; question: string} | null {
  const language = invitationHintLanguage(words);
  if (!language) return null;
  const counted = savedListInvitationRequest(words)?.count;
  // Existing supported messages, numbered requests and note-bearing actions keep
  // their path. A count reference also needs the actual displayed row count.
  if (counted === undefined && outwardSavedListRequest(words)) return null;
  const turn = turns.at(-1);
  const source = turn && sourceForChatTurn({chatScope:scope} as RunRecord, turn, records);
  if (!source || source.unverifiedPeopleList) return null;
  const rows = savedListTargets([turn!.sourceReply ?? turn!.reply]);
  const sameName = (a: string | undefined, b: string) => a?.normalize('NFC').toLowerCase().replace(/\s+/g,' ').trim() === b.normalize('NFC').toLowerCase().replace(/\s+/g,' ').trim();
  const proof = savedListBindings(source, {samePlanName:sameName,samePersonResource:sameReadTarget});
  if (!rows.length || rows.some(row => row.urls.length !== 1 || !proof.some(p => sameName(p.name,row.name) && sameReadTarget(p.url,row.urls[0]!)))) return null;
  if (wholeSavedListRequest(words,rows.length)) return null;
  return {source,question:language === 'es'
    ? `Para enviar invitaciones a estas ${rows.length} personas, responde: Conecta con ellos`
    : `To send invitations to these ${rows.length} people, reply: Connect with them`};
}
