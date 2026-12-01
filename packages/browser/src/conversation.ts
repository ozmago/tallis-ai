// Live test 3, attempts 2-4 (2026-09-25): on the compose page LinkedIn sends into the EXISTING conversation
// (POST voyagerMessagingDashMessengerMessages with message.conversationUrn), and the request never names the
// recipient. The page learns that conversation from a persisted read (GET .../voyagerMessagingGraphQL/graphql
// ?queryId=messengerConversations.<hash>&variables=(conversationIds:List(<urn>),count:1)) whose RESPONSE holds
// the conversation and its participants. This reads such a response, in memory only, and says which one
// conversation it proves and with whom; the caller keeps only the ids and never logs or saves the body.
//
// Live shapes (recorded read-only on 2026-09-25, ids redacted): the same queryId answers two different reads.
// - The inbox sync: data.messengerConversationsBySyncToken.elements[] (about 20 conversations). Not proof, and
//   ignored entirely: it neither proves nor withdraws a proof.
// - By id: data.messengerConversationsByIds[] (one conversation). Its entityUrn is
//   urn:li:msg_conversation:(urn:li:fsd_profile:<viewer>,2-<id>), its conversationParticipants[].hostIdentityUrn
//   are urn:li:fsd_profile:<id> for the viewer and the other person, and creator.hostIdentityUrn is either.
//   Every participant also carries backendUrn urn:li:member:<n> (which the first, shape-blind rule refused).
// Only a by-id answer with exactly one conversation (or none: review F2) decides (a list of several is ignored like the sync). The
// check is structural (Jev scan_scope structural 1.0): the entityUrn names the viewer; exactly two participants,
// each a profile, distinct, one of them the viewer; the creator, when named, one of the two; not a group chat.
// The caller then requires the other person to be the target.

export interface ConversationRead {
  conversationUrn: string;          // urn:li:msg_conversation:(urn:li:fsd_profile:<viewer>,<id>)
  viewer: string;                   // the owner's profile id (the mailbox)
  other: string;                    // the one other participant's profile id
}

// What one messengerConversations answer does to the compose page's proof:
// - ignored: not a one-conversation by-id answer (the inbox sync, several conversations, another shape, not
//   JSON). It neither proves nor withdraws. `why` is for the caller's memory only.
// - decides: a by-id answer with exactly one conversation. `read` when it proves that conversation, else `why`
//   names the rule it failed (and the latest deciding answer withdraws the proof).
export type ConversationAnswer =
  | { decides: false; why: string }
  | { decides: true; read: ConversationRead }
  | { decides: true; why: string };

const CONVERSATION = /^urn:li:msg_conversation:\(urn:li:fsd_profile:([A-Za-z0-9_-]+),([^,()\s]+)\)$/;
const PROFILE = /^urn:li:fsd_profile:([A-Za-z0-9_-]+)$/;
const MAX_BYTES = 2_000_000;

function decodings(s: string): string[] {
  const out = [s];
  let v = s;
  for (let i = 0; i < 4; i++) { let d: string; try { d = decodeURIComponent(v); } catch { break; } if (d === v) break; out.push(d); v = d; }
  return out;
}

// The read asked for exactly this one conversation: its variables (percent-decoded until stable) are
// (conversationIds:List(<that URN>),count:1), as live test 3 recorded them. [review f3]
export function variablesName(url: URL, conversationUrn: string): boolean {
  const raw = url.searchParams.get("variables");
  if (!raw) return false;
  return decodings(raw).some((v) => v === `(conversationIds:List(${conversationUrn}),count:1)`);
}

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

// What this response does to the proof. `raw` is the response body as text.
export function conversationAnswerOf(raw: string): ConversationAnswer {
  if (raw.length > MAX_BYTES) return { decides: false, why: "the answer is too large to read" };
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return { decides: false, why: "the answer is not JSON" }; }
  const data = isObject(body) && isObject(body.data) ? body.data : undefined;
  const byIds = data?.messengerConversationsByIds;
  if (!Array.isArray(byIds)) {
    return { decides: false, why: data && "messengerConversationsBySyncToken" in data ? "the inbox sync (messengerConversationsBySyncToken)" : "not a messengerConversationsByIds answer" };
  }
  const no = (why: string): ConversationAnswer => ({ decides: true, why });
  // The exact lookup answered with no conversation: it decides (withdraws). Several: ignored. [review F2]
  if (byIds.length === 0) return no("messengerConversationsByIds holds no conversation");
  if (byIds.length !== 1) return { decides: false, why: `messengerConversationsByIds holds ${byIds.length} conversations, not one` };
  const one = structural(byIds[0]);
  return typeof one === "string" ? no(one) : { decides: true, read: one };
}

// The structural rules for one conversation: its entityUrn names the viewer; not a group chat; exactly two distinct
// profile participants, the viewer and one other; the creator, when named, one of the two. Else why not.
function structural(c: unknown): ConversationRead | string {
  if (!isObject(c)) return "the conversation is not an object";
  const urn = typeof c.entityUrn === "string" ? c.entityUrn : "";
  const m = urn.match(CONVERSATION);
  if (!m) return "its entityUrn is not urn:li:msg_conversation:(urn:li:fsd_profile:<viewer>,<id>)";
  const viewer = m[1]!;
  if (c.groupChat === true) return "it is a group chat";
  const parts = c.conversationParticipants;
  if (!Array.isArray(parts)) return "it has no conversationParticipants";
  const ids = parts.map((p) => (isObject(p) && typeof p.hostIdentityUrn === "string" ? p.hostIdentityUrn.match(PROFILE)?.[1] : undefined));
  if (ids.some((id) => id === undefined)) return "a participant's hostIdentityUrn is not a profile URN";
  const set = new Set(ids as string[]);
  if (!set.has(viewer)) return "the viewer in its entityUrn is not a participant";
  if (parts.length !== 2 || set.size !== 2) return `it has ${set.size} distinct participants in ${parts.length}, not the viewer and one other person`;
  const other = [...set].find((id) => id !== viewer)!;
  if (c.creator !== undefined && c.creator !== null) {
    const creator = isObject(c.creator) && typeof c.creator.hostIdentityUrn === "string" ? c.creator.hostIdentityUrn.match(PROFILE)?.[1] : undefined;
    if (creator !== viewer && creator !== other) return "its creator is neither participant";
  }
  return { conversationUrn: urn, viewer, other };
}

// Lane send-once (live 2026-10-10, run_5becf413: no by-id read came on the compose page, only the inbox sync). The sync's
// conversations that pass the same structural rules. NEVER proof for a send (the sync stays ignored by the gate; Jev
// accept_sync 0.35, my call): only a sign that a one-to-one conversation with someone already exists, so the tools refuse
// typing on a compose page that proved nothing and name the existing thread instead. Not a sync answer: [].
export function syncConversationsOf(raw: string): ConversationRead[] {
  if (raw.length > MAX_BYTES) return [];
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return []; }
  const data = isObject(body) && isObject(body.data) ? body.data : undefined;
  const sync = data && isObject(data.messengerConversationsBySyncToken) ? data.messengerConversationsBySyncToken : undefined;
  const elements = sync && Array.isArray(sync.elements) ? sync.elements.slice(0, 200) : [];
  return elements.flatMap((c) => { const r = structural(c); return typeof r === "string" ? [] : [r]; });
}

// The one conversation this response proves, or undefined (tests and callers that need only the proof).
export function conversationReadOf(raw: string): ConversationRead | undefined {
  const a = conversationAnswerOf(raw);
  return a.decides && "read" in a ? a.read : undefined;
}
