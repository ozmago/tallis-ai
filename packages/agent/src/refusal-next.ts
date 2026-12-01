// Every refusal line the model reads ends with its next step (lane refusal-texts, 2026-10-18; research P3). Two live
// runs were lost to refusal wording (docs/failures.md 2026-10-06: a refusal that "sent the model back and forth", and
// one that promised a card). The broker's reason is a line for the customer too (the end report's "Not done"), so it
// says what happened; the step for the model is added here, by the refusal's code, once, at the one place a tool's
// result reaches the history (runner.ts). A line that already names its step keeps its own words.
import type { ClaimResult, InteractionRefusalCode, RefusalCode } from "@tallis/contracts";

// The broker's refusal codes. "kind_asks" only ever asks (a card), never refuses; its line is for completeness.
export const BROKER_NEXT: Record<RefusalCode, string> = {
  stopped: "Do not try again: finish and tell the customer the job is stopped.",
  site_stopped: "Do not use this site again today: finish and tell the customer.",
  unresolved_attempt: "Do not try it again: finish and tell the customer an earlier one is still being checked.",
  not_allowlisted: "Do not try it again: finish and tell the customer.",
  kind_asks: "Wait for the customer's answer on the card.",
  budget_run: "Do not try it again in this run: finish and tell the customer the limit is reached.",
  budget_day: "Do not try it again today: finish and tell the customer the limit is reached.",
  budget_week: "Do not try it again this week: finish and tell the customer the limit is reached.",
  budget_target: "Do not try it again for this person: finish and tell the customer the limit is reached.",
  duplicate_target: "Do not do it again: finish and tell the customer it was already done.",
  pace: "Do not try again now: finish and tell the customer it was not sent yet.",
  target_unproven: "Take a snapshot of the right page and propose it once more; if it still does not match, finish and say why.",
  target_not_in_job: "Do not propose it again: finish and tell the customer what this job cannot do.",
  model_not_autonomous: "Finish and tell the customer this model cannot do it on its own.",
  usage_budget: "Finish and tell the customer the spending limit is reached.",
  not_in_plan: "Do not propose it again: go on with the plan's lines, then finish.",
};

// The page tools' refusal codes (packages/browser).
export const PAGE_NEXT: Record<InteractionRefusalCode, string> = {
  guarded_label: "Do not click it again: to make this change use outwardAction, else go on without it.",
  mutation_capable_element: "Do not click it again: to make this change use outwardAction, else go on without it.",
  blocked_request: "Do not repeat it: read the page as it is now, or go on another way.",
  stale_ref: "Take a snapshot, then use a ref from it.",
  paused_for_customer: "Wait for the customer, or use requestHelp if they must do it.",
  page_unreadable: "Use another source, or finish with what you have.",
};

// A click the broker did not allow at its claim ("not clicked (<reason>)"): nothing was clicked.
export const CLAIM_NEXT: Record<Exclude<ClaimResult, { ok: true }>["reason"], string> = {
  already_claimed: "Do not try it again: it was tried once already. Finish and tell the customer.",
  stale: "Read the page and propose it again once, or finish.",
  expired: "Do not try it again: finish and tell the customer it was not sent; they can ask again.",
  stopped: BROKER_NEXT.stopped,
  not_approved: "Do not try it again: finish and tell the customer it was not sent.",
};

// The agent tools' common codes; the rest name their own step or get the plain one below.
export const TOOL_NEXT: Record<string, string> = {
  bad_arguments: "Call it once more with the arguments named above, or go on without it.",
  not_offered: "Go on with the job without it.",
  limit: "Go on without it, or finish.",
  unknown_tool: "Use only the tools you were given.",
  blocked_address: "Use another source.",
  invalid_url: "Use another source.",
  fetch_timeout: "Use another source.",
  fetch_failed: "Use another source.",
  // The cell browser's read of a public page (packages/browser public-read.ts).
  timeout: "Use another source.",
  unreadable: "Use another source.",
  challenge: "Do not try this page again: use another source.",
  refused: "Use another source.",
  too_big: "Use another source, or finish with what you have.",
  site_stopped: BROKER_NEXT.site_stopped,
};
export const PLAIN_NEXT = "Do not repeat the same call: try another way, or finish and tell the customer.";

// The step a code names, or undefined when it has none of its own.
export function nextFor(code: string): string | undefined {
  const maps: Record<string, string>[] = [BROKER_NEXT, PAGE_NEXT, CLAIM_NEXT, TOOL_NEXT];
  return maps.find((m) => Object.hasOwn(m, code))?.[code];
}

// A next step in a line: an imperative at the start of a clause ("go on", "finish", "use", ...), "Next:", or what
// Tallis does next. English and Spanish (the chat's catalogs). A floor, not a reading: the check script uses it too.
const STEPS_EN = "use|call|finish|go on|go back|try|ask|wait|pick|open|read|take|pass|propose|skip|tell|say|do not|don't|look|navigate|snapshot|search|tap|check|move on|keep|stop|send|type|click|scroll|choose|give|add|sign in|log in|leave|start|continue|close|return|retry|answer|write|copy|paste|remove|request|hand|find|make|set|turn|reload|refresh|contact|reply|confirm|press|let|come back|fix|change|get|put|load|note|report|end|drop|delete|undo|see|connect|allow|share|update|install|enter|upload|attach|move|select|restart|accept|resend|work|save|split|shorten|list|ignore|resume|point|clear|wait";
const STEPS_ES = "actívalos|actívala|actívalo|pídelo|toca|pulsa|prueba|vuelve|inténtalo|intenta|abre|revisa|comprueba|mira|inicia|espera|elige|añade|usa|escribe|envía|pide|pega|copia|cierra|entra|conecta|cambia|activa|desactiva|recarga|actualiza|confirma|di|dile|sigue|pon|quita|borra|guarda|sube|selecciona|permite|acepta|reinicia";
const CLAUSE = String.raw`(?:^|[.;:!?]\s+|,\s+(?:then|or|and|so|y|o|luego)\s+|\b(?:then|or|so|and|y|o|luego|first|primero)\s+|[(]\s*)`;
const NEXT_EN = new RegExp(`${CLAUSE}(?:please\\s+)?(?:${STEPS_EN})\\b`, "i");
const NEXT_ES = new RegExp(`${CLAUSE}(?:${STEPS_ES})(?![\\p{L}])`, "iu");
const NEXT_WORDS = /\bnext:|\b(?:Tallis|it|we|your agent|the agent) (?:tries|asks|checks|keeps|will (?!not)|goes on|waits|retries|picks)|\btry again\b|\bin (?:a minute|a moment|\d+ (?:seconds?|minutes?|hours?))\b|\btomorrow\b|\bmañana\b|\bvuelve a\b|\bde nuevo\b|\botra vez\b|\bTallis (?:lo )?(?:intenta|vuelve|pregunta|sigue|comprueba|espera)\b|\bgo on\b|\bfinish\b|\btap\b|\btoca\b|\bthe run (?:ends|stops)\b/i;
const PREFIX = /^(?:refused(?: by the (?:broker|browser))?|not clicked) \([^)]*\):\s*/i;   // its code is not a step
export function hasNext(text: string): boolean {
  const t = text.replace(PREFIX, "");
  return NEXT_EN.test(t) || NEXT_ES.test(t) || NEXT_WORDS.test(t);
}

// A failed tool's line as the model reads it: its own words, then its code's step when the line names none.
export function withNext(line: string, code: string | undefined): string {
  if (!code || hasNext(line)) return line;
  const step = nextFor(code) ?? PLAIN_NEXT;
  return `${line.trimEnd()}${/[.!?]$/.test(line.trimEnd()) ? "" : "."} ${step}`;
}
