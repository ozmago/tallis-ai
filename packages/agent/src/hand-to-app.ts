// sc3-follow-up-channels, slice 1 (integrator yes 2026-11-07T16:26:28Z, six conditions): Tallis writes a message the
// customer sends from their own app. One card per message holds the text and a button that opens the app with it
// (https://wa.me/<number>?text=<message>); the customer presses Send there. Tallis never drives the app, never sends and
// never says it was sent (docs/research/2026-10-16-whatsapp-instagram.md: the app's terms; decision 48: the card is the
// moment). Not an outward action by Tallis: no broker claim, only a line in the run record ("handed to app").
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolDef } from "./model.ts";

// (5) The apps are a generic list; each entry names how its link is made, never a client, site or industry.
export const HAND_TO_APPS = ["whatsapp", "mail"] as const;
export type HandToApp = (typeof HAND_TO_APPS)[number];
export const HAND_TO_APP_TEXT_MAX = 1000;
// What the cell gives the runner: posts one card in the run's chat; false when it could not.
export interface HandToAppSink {
  post(card: { runId: string; jobId: string; cardId: string; app: HandToApp; text: string; href: string; subject?: string; mailProposalId?: string; joinCardId?: string; rank?: number }): boolean;
  // sc3 slice 2: the mail card for the same message came after this card: one card in the chat from now on.
  join?(o: { runId: string; cardId: string; mailProposalId: string }): boolean;
}
export const HAND_TO_APP_MAX_CARDS = 10;
// E.164: at most 15 digits; 7 is the shortest number worth a link.
const NUMBER_DIGITS = /^\d{7,15}$/;

export const HAND_TO_APP_TOOL_DEF: ToolDef = {
  name: "handToApp",
  replay: "never",               // shows a card
  description: "A message the customer sends from their own app: the card shows it and opens the app with it. One per person. Never say it is sent.",
  parameters: {
    type: "object",
    properties: {
      app: { type: "string", enum: [...HAND_TO_APPS] },
      text: { type: "string", maxLength: HAND_TO_APP_TEXT_MAX },
      to: { type: "string", description: "Only a number or address they wrote" },
      subject: { type: "string" },
    },
    required: ["app", "text"],
    additionalProperties: false,
  },
};

// (1) The customer's own words ask for a message to someone through the app: the app's name and a word that asks for a
// message, in a sentence that is not a question about what was written or said (a read). English and Spanish, the
// customer's languages. A follow-up the customer tapped is Tallis's words, never theirs (the caller passes none).
const APP_WORDS: Record<HandToApp, RegExp> = {
  whatsapp: /(?<!\p{L})(?:whats\s?app|wasap|guasap)(?!\p{L})/iu,
  mail: /(?<!\p{L})(?:e-?mails?|mails?|correos?(?:\s+electr[oó]nicos?)?)(?!\p{L})/iu,
};
const MESSAGE_ASK = /(?<!\p{L})(?:message|messages|text|write|send|draft|reply|answer|follow[\s-]?ups?|remind|mensajes?|escr[ií]b\p{L}*|m[aá]nd\p{L}*|env[ií]\p{L}*|resp[oó]nd\p{L}*|cont[eé]st\p{L}*|recu[eé]rd\p{L}*|seguimiento)(?!\p{L})/iu;
// Spanish questions by their accented words only ("como te dije, mándale..." is a request).
const READ_QUESTION = /^\s*(?:what|which|who|whom|whose|when|where|why|how|did|does|do|is|are|was|were|has|have|had|qué|cuál|quién|cuándo|dónde|por qué|cómo)(?![\p{L}])/iu;
function askingSentences(ownWords: string | null | undefined): string[] {
  if (typeof ownWords !== "string" || !ownWords.trim()) return [];
  return ownWords.split(/(?<=[.!?\n])\s+|(?=[¿¡])/).map((s) => s.trim()).filter((s) => s && MESSAGE_ASK.test(s) && !READ_QUESTION.test(s.replace(/^[¿¡]/, "")));
}
export function handToAppAsked(ownWords: string | null | undefined, app: HandToApp = "whatsapp"): boolean {
  return askingSentences(ownWords).some((s) => APP_WORDS[app].test(s));
}
// b25: the words the request uses for an app ("correo", "email", "WhatsApp"), lowercased: a card for that app counts them
// as tried (the run's keep-going check sent a finish back for "correo" after the mail card).
export function appWordsIn(words: string | null | undefined, app: HandToApp): string[] {
  return [...new Set([...(words ?? "").matchAll(new RegExp(APP_WORDS[app].source, "giu"))].map((m) => m[0].toLowerCase().replace(/\s+/g, " ")))];
}
// sc3 slice 2: the apps the customer asked a message through, in the order they named them (the first named is the card's
// primary when both are hand-offs).
export function appsAsked(ownWords: string | null | undefined): HandToApp[] {
  const text = askingSentences(ownWords).join(" ");
  return HAND_TO_APPS.map((app) => ({ app, at: text.search(APP_WORDS[app]) })).filter((x) => x.at >= 0).sort((x, y) => x.at - y.at).map((x) => x.app);
}

// The number as digits, when it reads as one (digits with spaces, dots, dashes, brackets or one leading +), else null.
export function numberDigits(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!/^\+?[\d\s().-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  return NUMBER_DIGITS.test(digits) ? digits : null;
}
// (2) The numbers the customer wrote in their own words, as digits.
export function numbersWritten(ownWords: string | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const m of (ownWords ?? "").matchAll(/\+?\d[\d\s().-]{5,22}\d/g)) { const d = numberDigits(m[0]); if (d) out.add(d); }
  return out;
}

// (3) The message only: control and format characters out, spaces kept as written, at most the cap.
export function handMessageText(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, (c) => (c === "\n" ? "\n" : c === "\t" ? " " : "")).replace(/[ \t]+\n/g, "\n").trim();
  if (!text || Array.from(text).length > HAND_TO_APP_TEXT_MAX) return null;
  return text;
}

// The link the card opens: the app's own documented address (app-links.json, data), made by the code (never a
// model-written link): the base, the recipient (a number's digits, a plain address) or nothing, then the subject (when
// the app has one) and the message as its query parameters.
type AppLink = { base: string; text: string; subject?: string };
const APP_LINKS = JSON.parse(readFileSync(join(import.meta.dirname, "..", "app-links.json"), "utf8")) as Record<HandToApp, AppLink>;
for (const app of HAND_TO_APPS) {
  const link = APP_LINKS[app];
  if (!link || !/^(?:https:\/\/[a-z0-9.-]+\/|mailto:)$/.test(link.base) || !/^[a-z]{1,16}$/.test(link.text) || (link.subject !== undefined && !/^[a-z]{1,16}$/.test(link.subject))) throw new Error(`app-links.json: no valid link for ${app}`);
}
// A plain email address (no display name, no comment, no second address), as a mailto link may carry it.
const ADDRESS = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const emailAddress = (raw: unknown): string | null => (typeof raw === "string" && ADDRESS.test(raw.trim()) && raw.trim().length <= 254 ? raw.trim() : null);
// (2) The addresses the customer wrote in their own words: each whole token that parses as one address (emailAddress),
// lowercased, as numbersWritten does for numbers; a part of an address is never one (integrator review of b25).
export function addressesWritten(ownWords: string | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const m of (ownWords ?? "").matchAll(/(?<![A-Za-z0-9._%+@-])[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,253}(?![A-Za-z0-9@-])/g)) {
    const address = emailAddress(m[0].replace(/\.+$/, ""));
    if (address) out.add(address.toLowerCase());
  }
  return out;
}
export const appHasSubject = (app: HandToApp): boolean => APP_LINKS[app]?.subject !== undefined;
export function handToAppHref(app: HandToApp, text: string, to: string | null, subject: string | null = null): string {
  const link = APP_LINKS[app];
  const parts = [...(link.subject !== undefined && subject ? [`${link.subject}=${encodeURIComponent(subject)}`] : []), `${link.text}=${encodeURIComponent(text)}`];
  return `${link.base}${to ?? ""}?${parts.join("&")}`;
}
// The card's link back to its recipient, when it is exactly one this code makes for that app, message and subject (the
// cell checks a card with it): the recipient (digits or address) or null; undefined when it is not such a link.
export function handToAppLinkTo(app: HandToApp, text: string, href: string, subject: string | null = null): string | null | undefined {
  const link = APP_LINKS[app];
  if (!link || typeof href !== "string" || !href.startsWith(link.base)) return undefined;
  const head = href.slice(link.base.length).split("?")[0] ?? "";
  const to = head === "" ? null : app === "mail" ? emailAddress(head) : numberDigits(head) === head ? head : null;
  if (head !== "" && to === null) return undefined;
  return href === handToAppHref(app, text, to, subject) ? to : undefined;
}

// (4) The run record's line for the acceptance: the app and how long the message is, never its words or the number.
export const handedLine = (app: HandToApp, text: string, addressed: boolean) =>
  `handed to app: ${app}, ${Array.from(text).length} chars${addressed ? `, with the ${app === "mail" ? "address" : "number"} they wrote` : ""}`;
// A subject as a card shows it: one line, control characters out, at most 200 characters; null when empty.
export function subjectLine(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const line = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ").replace(/\s+/g, " ").trim();
  return line ? Array.from(line).slice(0, 200).join("") : null;
}

// (3) A run that handed a message to an app never says it was sent: a sentence that claims a send is left out (the
// card is the moment; Tallis cannot see the app). English and Spanish.
const SENT_CLAIM = /\b(?:i|we|tallis)\s+(?:have\s+|'ve\s+|just\s+)?sent\b|\b(?:i've|we've)\s+(?:just\s+)?sent\b|\b(?:was|were|has been|have been|is|are)\s+(?:now\s+)?sent\b|\b(?:message|messages)\s+sent\b|\b(?:he|hemos|ha|han)\s+(?:enviado|mandado)\b|\b(?:enviad[oa]s?|mandad[oa]s?)\b/i;
export function withoutSentClaim(summary: string): string {
  if (!SENT_CLAIM.test(summary)) return summary;
  const sentences = summary.match(/[^.!?\n]+[.!?]*\s*|\n+/g) ?? [summary];
  return sentences.filter((s) => !SENT_CLAIM.test(s)).join("").replace(/\n{3,}/g, "\n\n").trim();
}
