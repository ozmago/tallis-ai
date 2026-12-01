// bug-review-only-request-no-send-fallback-1101 (integrator yes 2026-11-08T01:08:19Z, five conditions; design and its fresh trust
// review in .state/batch-actions/b29/): a person's own "prepare invitations for these people so I can review them, do not send"
// request. The signed invitationPreparationRequest (broker) deliberately returns null for no-send words and stays exactly as it is;
// this recognizer creates no authority of any kind. It answers only whether the words ask to SEE prepared invitations for the
// chat's saved list without sending, and gives the strict exact-count command used ONLY to look the list up on a copy of the run
// record ("Invite these N people." / "Invite these people."). It never reaches the broker and is never saved on a record.
import { createAuthority } from "@tallis/broker";

const NUMBERS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];
// A quotation mark anywhere, or an apostrophe that is not inside a word: quoted wording never counts (conservative: the broker's
// own quoted-span helper is private and stays untouched).
const QUOTED = /["“”‘’«»]|(?:^|[^\p{L}])'|'(?![\p{L}])/u;
const PREFIX = String.raw`^(?:(?:can|could|would) you\s+)?(?:please\s+)?`;
const OBJECT = String.raw`(?:(?:a|an|the|some)\s+)?(?:invitations?|connection requests?)`;
const RECIPIENT = String.raw`(these\s+(?:(\d{1,2}|[a-z]+)\s+)?people|them|everyone\s+(?:on|in)\s+(?:the|that|this)\s+list|the\s+people\s+(?:you|we)\s+found)`;
// The no-send-now clause this path is for (an explicit read: the broker's own reading must agree, checked below).
const NO_SEND = String.raw`(?:\s*[,.;:?!]?\s*(?:but\s+|and\s+)?(?:do not|don't|never)\s+(?:actually\s+)?send(?:\s+(?:them|it|anything))?(?:\s+yet)?|\s*[,.;:?!]?\s*(?:as\s+)?(?:a\s+)?draft[- ]only)`;
const REVIEW = String.raw`(?:\s+(?:so|that)\s+I\s+can\s+(?:review|check|see)\s+them(?:\s+first)?|\s+for\s+(?:my\s+)?review(?:\s+first)?)?`;
const SHAPES = [
  new RegExp(`${PREFIX}(?:prepare|draft)\\s+${OBJECT}\\s+(?:for|to)\\s+${RECIPIENT}${REVIEW}${NO_SEND}[\\s.!]*$`, "i"),
  new RegExp(`${PREFIX}get\\s+${OBJECT}\\s+ready\\s+(?:for|to)\\s+${RECIPIENT}${REVIEW}${NO_SEND}[\\s.!]*$`, "i"),
];
// Integrator 2026-11-08T05:35:31Z (A): the action first, then "but only/just prepare|draft ...", and an explicit no-send clause
// (required here). The broker reads these words as a contact change with an explicit read; the review exit still happens before
// any model turn or tool, and the job's contact authority is never used (no proposal, plan, attempt or receipt).
const ACTION_FIRST = new RegExp(`${PREFIX}(?:invite|connect\\s+with)\\s+${RECIPIENT}\\s*[,;]?\\s*(?:but\\s+)?(?:only|just)\\s+(?:prepare|draft)\\s+(?:${OBJECT}|(?:the\\s+)?requests|them)${REVIEW}${NO_SEND}[\\s.!]*$`, "i");

// The strict exact-count lookup command, or null when these are not review-only preparation words.
export function reviewOnlyPreparation(words: string | null | undefined): string | null {
  if (typeof words !== "string" || !words.trim() || words.length > 500 || QUOTED.test(words)) return null;
  const text = words.trim().replace(/\s+/g, " ");
  const strictShape = SHAPES.map((shape) => shape.exec(text)).find(Boolean);
  const actionFirst = strictShape ? null : ACTION_FIRST.exec(text);
  const match = strictShape ?? actionFirst;
  if (!match) return null;
  // Condition (1): the broker's own reading of these exact words must be an explicit read with no change of any kind.
  let authority: ReturnType<typeof createAuthority>;
  try { authority = createAuthority(words); } catch { return null; }
  if (authority.explicitRead !== true || authority.intentUncertain === true) return null;
  if (strictShape && (authority.mode !== "read" || authority.changes.length !== 0)) return null;
  if (actionFirst && (authority.mode !== "change" || authority.changes.length !== 1 || authority.changes[0] !== "contact")) return null;
  const count = match[2];
  if (count === undefined) return "Invite these people.";
  const n = /^\d+$/.test(count) ? Number(count) : NUMBERS.indexOf(count.toLowerCase()) + 1;
  return Number.isSafeInteger(n) && n > 0 && n <= 20 ? `Invite these ${n} people.` : null;
}

// The one line the review-only answer ends with: it points to the existing reply that starts today's flow and its own card.
export const REVIEW_ONLY_LINE = "Nothing is sent. When you want to send them, reply: Connect with them.";
