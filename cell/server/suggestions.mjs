// Suggestion cards and next-step chips (contract 7e, lane onboarding-a). Pure functions: no disk, no
// clock of their own, no network.
//
// Rules (lanes/onboarding-a.md, do not weaken):
// - Templates are generic: no place, person, industry, company or example value. A slot ({target},
//   { in place}, {helpWith}, {address}) is filled only from the customer's own profile answers (or,
//   for the email card, the cell's own address); anything else stays a visible placeholder in
//   brackets, like [company], that the customer fills. suggestions.test.mjs fails on any other word.
// - A card or chip only fills the composer. Nothing here sends, starts a job or opens a page.
// - Nothing else from memory appears in a card: only the four profile answers, each in its own slot.
// - i18n-es: in another language the words come from the catalog (locales/<code>.mjs "suggest.<template>.<field>"), the
//   slots and the customer's answers as they are; English stays these templates.

import { i18n as cellI18n } from "./i18n.mjs";

export const CARD_KINDS = ["profile", "find", "research", "message", "question", "help", "email"];
export const MAX_CARDS = 3;
export const MAX_CHIPS = 2;

// needs: "target", "helpWith", "mail" (the cell has an agent address). A prefill of null is an information card
// (email). The profile card ("Say who you want to reach") is gone (first-run, decision 49): who to reach is offered in
// context when a request needs it, never before the work.
export const CARD_TEMPLATES = Object.freeze([
  { template: "find", kind: "find", needs: "target", title: "Find people to connect with",
    prefill: "Find 10 {target}{ in place} I could connect with", getsBack: "A list with Connect buttons", approvalLine: true },
  { template: "research", kind: "research", title: "Research a company",
    prefill: "Research [company]: what they do, recent news, and who to talk to", getsBack: "A short brief with sources", approvalLine: false },
  { template: "message", kind: "message", title: "Draft a first message",
    prefill: "Draft a first message to [name] about [topic]", getsBack: "A draft to approve", approvalLine: true },
  // action-first item 5 (decision 54): the shapes the action eval finishes (a reply in a site's messages; a change, an
  // order or a send on a site, each on its card). The site card's kind is "help" (the customer's own task): the
  // contract has no action kind (Jev 0.19: own call, no contract change).
  { template: "reply", kind: "message", title: "Reply to a message",
    prefill: "Reply to [name] in my messages on [site]: [what to say]", getsBack: "A reply to approve", approvalLine: true },
  { template: "site_task", kind: "help", title: "Get something done on a site",
    prefill: "On [site]: [what to change or send]", getsBack: "The change, done for you", approvalLine: true },
  { template: "question", kind: "question", title: "Ask a quick question",
    prefill: "Explain [topic] in five lines", getsBack: "A short answer", approvalLine: false },
  { template: "help", kind: "help", needs: "helpWith", title: "Your task this week",
    prefill: "Help me with: {helpWith}", getsBack: "First steps", approvalLine: true },
  { template: "email", kind: "email", needs: "mail", title: "Email your agent at {address}", prefill: null,
    getsBack: "Forward anything and say what to do", approvalLine: false },
].map(Object.freeze));

// action-first item 5: the cards that are one action the customer approves; one of them always leads.
export const ACTION_TEMPLATES = Object.freeze(["message", "reply", "site_task"]);

// Next-step chips, by what the finished run was. `prefillBare` is used when the profile has no target.
export const CHIP_TEMPLATES = Object.freeze([
  // action-first item 5 (Jev 0.88): after a find, an action on what it found comes first.
  { template: "message_one", kind: "message", after: "find", title: "Draft a message to one of them",
    prefill: "Draft a first message to [name] about [topic]", getsBack: "A draft to approve", approvalLine: true },
  { template: "find_more", kind: "find", after: "find", title: "Find 10 more like these",
    prefill: "Find 10 more {target}{ in place} I could connect with", prefillBare: "Find 10 more [who] I could connect with",
    getsBack: "A list with Connect buttons", approvalLine: true },
  { template: "message_about", kind: "message", after: "research", title: "Draft a first message about this",
    prefill: "Draft a first message to [name] about [topic]", getsBack: "A draft to approve", approvalLine: true },
  { template: "find_there", kind: "find", after: "research", title: "Find people to contact there",
    prefill: "Find [role] at [company] I could contact", getsBack: "A list with Connect buttons", approvalLine: true },
  // blank-slate UI3: a chip after every finished result, not only a find or research: after a plain answer, the people
  // she wants to reach (only when she said who; the same words as the Find card).
  { template: "find", kind: "find", after: "question", title: "Find people to connect with",
    prefill: "Find 10 {target}{ in place} I could connect with", getsBack: "A list with Connect buttons", approvalLine: true },
  { template: "find_like", kind: "find", after: "send", title: "Find 10 more like them",
    prefill: "Find 10 more {target}{ in place} I could connect with", prefillBare: "Find 10 more [who] I could connect with",
    getsBack: "A list with Connect buttons", approvalLine: true },
].map(Object.freeze));

// An optional slot carries its own little word before the value ("{ in place}"; Spanish "{ en place}").
const SLOT = /\{( [^{}\s]+ )?(target|place|helpWith|address)\}/g;
// One line, no control characters, as the customer typed it otherwise.
export const oneLine = (text) => String(text ?? "").replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim();

// Fills the slots. A slot with no value: an optional one (" in place") drops out; a required one makes
// the whole text unusable (null), so the caller never shows a half-filled card.
export function fillSlots(text, values) {
  if (text === null) return null;
  let missing = false;
  const out = text.replace(SLOT, (_all, prefix, name) => {
    const value = oneLine(values[name]);
    if (!value) { if (!prefix) missing = true; return ""; }
    return `${prefix ?? ""}${value}`;
  });
  return missing ? null : out;
}

export const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayNumber = (day) => Math.floor(Date.parse(`${day}T00:00:00Z`) / 86_400_000);
export const cardId = (template, day) => `card.${template}.${day}`;
export const chipId = (template, day) => `chip.${template}.${day}`;

// The template an id names, for dismiss and the tap counter; null for anything else.
export function templateOfId(id) {
  const match = /^(card|chip)\.([a-z_]{1,32})\.(\d{4}-\d{2}-\d{2})$/.exec(String(id ?? ""));
  if (!match) return null;
  const list = match[1] === "card" ? CARD_TEMPLATES : CHIP_TEMPLATES;
  const template = list.find((t) => t.template === match[2]);
  return template ? { context: match[1], day: match[3], template } : null;
}

// A template's words in `lang` (the catalog's, else the template's own English).
function wordsOf(template, lang, words) {
  if (!lang || lang === "en") return template;
  const word = (field) => (template[field] === null || template[field] === undefined ? template[field]
    : words.t(lang, `suggest.${template.template}.${field}`));
  return { ...template, title: word("title"), prefill: word("prefill"), prefillBare: word("prefillBare"), getsBack: word("getsBack") };
}

function shown(english, id, values, lang = null, words = cellI18n) {
  const template = wordsOf(english, lang, words);
  const title = fillSlots(template.title, values);
  const usesTarget = template.prefillBare !== undefined && oneLine(values.target) !== "";
  const prefill = template.prefillBare === undefined ? fillSlots(template.prefill, values)
    : usesTarget ? fillSlots(template.prefill, values) : template.prefillBare;
  if (title === null || (template.prefill !== null && prefill === null)) return null;
  return { id, kind: template.kind, title, prefill, getsBack: template.getsBack, approvalLine: template.approvalLine };
}

// blank-slate UI1 (docs/research/2026-10-16-blank-slate.md section 7, through the integrator): a card is ready to run or
// it is not shown. One with a "[blank]" left in its words (Research [company], Reply to [name] ...) leaves the empty chat
// and the Ideas list.
const BLANK = /\[[^\]\n]{1,40}\]/;
export const readyToRun = (card) => card.prefill === null || !BLANK.test(card.prefill);

// blank-slate UI4: after day 1 a new empty chat continues her own work: her last finished jobs, newest first, in her own
// words, with what each brings back and the day it ran. None on her first day, nor without a finished job (then the
// cards below). The words of a job are hers; nothing is invented (a model-written follow-up is lane next-actions).
const CONTINUE_KIND = { find: "find", cards: "find", research: "research", send: "message", question: "question" };
const TITLE_MAX = 60;
const shortTitle = (text) => { const line = oneLine(text); return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1).trimEnd()}…` : line; };
export function continueCards({ events = [], now, lang = null, words = cellI18n }) {
  const today = dayOf(now);
  const firstMessage = events.find((event) => event.type === "customer_message");
  if (!firstMessage || !Number.isFinite(Date.parse(firstMessage.at)) || dayOf(Date.parse(firstMessage.at)) >= today) return [];
  const seen = new Set();
  const out = [];
  for (const ended of events.filter((event) => event.type === "run_ended" && event.state === "done").reverse()) {
    const kind = CONTINUE_KIND[runKindOf(events, ended.runId)];
    const started = events.find((event) => event.type === "run_started" && event.runId === ended.runId);
    const request = oneLine(requestOf(events, started?.jobId));
    if (!kind || !request || BLANK.test(request) || seen.has(request.toLowerCase())) continue;
    seen.add(request.toLowerCase());
    const template = wordsOf(CARD_TEMPLATES.find((t) => t.template === kind), lang, words);
    const at = Date.parse(ended.at);
    const weekday = Number.isFinite(at) ? new Date(at).toLocaleDateString(lang && lang !== "en" ? lang : "en", { weekday: "long", timeZone: "UTC" }) : "";
    const from = weekday ? words.t(lang ?? "en", "suggest.continue.from", { day: weekday }) : "";
    out.push({ id: `card.continue.${today}.${out.length + 1}`, kind, title: shortTitle(request), prefill: request,
      getsBack: from ? `${template.getsBack} · ${from}` : template.getsBack, approvalLine: template.approvalLine });
    if (out.length === MAX_CARDS) break;
  }
  return out;
}

// The cards for the empty chat: at most 3. `profile`: { role, target, place, helpWith } (the customer's own
// answers); `tried`: kinds the customer tapped before; `settings`: { on, today: { day, ids }, hidden: { cards } };
// `runsDone`: finished runs so far (the cards turn after each); `mailAddress`: the agent's address or null.
// `ready` (onboarding-mission, blank-slate OM2): only cards that need no [blank]. ui-simplify UI1 made that the rule for
// every card (readyToRun), so `ready` is accepted and changes nothing. `events`: UI4's continue cards (continueCards).
export function emptySuggestions({ profile = {}, tried = new Set(), settings = {}, runsDone = 0, mailAddress = null, now, lang = null, words = cellI18n, ready = false, events = null }) {
  if (settings.on === false) return [];
  const going = events ? continueCards({ events, now, lang, words }) : [];
  if (going.length) return going;
  const day = dayOf(now);
  const dismissed = new Set(settings.today?.day === day ? settings.today.ids ?? [] : []);
  const hidden = new Set(settings.hidden?.cards ?? []);
  const values = { ...profile, address: mailAddress };
  const eligible = CARD_TEMPLATES.filter((t) => {
    if (hidden.has(t.kind) || dismissed.has(cardId(t.template, day))) return false;
    if (t.needs === "no_target") return oneLine(profile.target) === "";
    if (t.needs === "target") return oneLine(profile.target) !== "";
    if (t.needs === "helpWith") return oneLine(profile.helpWith) !== "";
    if (t.needs === "mail") return oneLine(mailAddress) !== "";
    return true;
  }).filter((t) => { const card = shown(t, "", values, lang, words); return card !== null && readyToRun(card); });   // UI1, before the turn
  if (eligible.length === 0) return [];
  // Turn once per day and once per finished run; kinds not tried yet first (a stable sort keeps the turn).
  const offset = ((dayNumber(day) + Math.max(0, Math.floor(runsDone))) % eligible.length + eligible.length) % eligible.length;
  const turned = [...eligible.slice(offset), ...eligible.slice(0, offset)];
  const ordered = [...turned.filter((t) => !tried.has(t.kind)), ...turned.filter((t) => tried.has(t.kind))];
  // action-first item 5 (decision 54): one action to approve leads (the first one in that order, so it turns too).
  const lead = ordered.find((t) => ACTION_TEMPLATES.includes(t.template));
  const led = lead ? [lead, ...ordered.filter((t) => t !== lead)] : ordered;
  return led.map((t) => shown(t, cardId(t.template, day), values, lang, words)).filter(Boolean).filter(readyToRun).slice(0, MAX_CARDS);
}

// What a finished run was, from the chat's events only: a send (a receipt for its job), cards (it showed a contact
// card: the cards are the next step, so no chip; drive-it-polish item 4), a find (its answer lists profile links),
// research (its answer has other links, its sources), or a question (none).
const PROFILE_LINK = /https?:\/\/[^\s)<>\]]+\/in\/[A-Za-z0-9-]+\/?/;
const ANY_LINK = /https?:\/\/[^\s)<>\]]+/;
export function runKindOf(events, runId) {
  const ended = events.findLast((event) => event.type === "run_ended" && event.runId === runId);
  if (!ended || ended.state !== "done") return null;
  const started = events.find((event) => event.type === "run_started" && event.runId === runId);
  const jobId = started?.jobId;
  const sent = jobId && events.some((event) => event.type === "receipt" && event.receipt?.jobId === jobId && event.receipt.state === "done"
    && String(event.receipt.kind ?? "").startsWith("linkedin."));
  if (sent) return "send";
  if (events.some((event) => event.type === "contact_found" && event.contact?.runId === runId)) return "cards";
  const summary = String(ended.summary ?? "");
  if (PROFILE_LINK.test(summary)) return "find";
  // QW18 (QA 2026-10-14: outreach chips after "look at a page and tell me what it says"): links alone make a page read,
  // not research. Research is what the customer asked for in their own words (the Research card says so).
  if (ANY_LINK.test(summary) && /\bresearch\b/i.test(requestOf(events, jobId))) return "research";
  return "question";
}

// The customer's own words for a job (its message is msg_<id> for job_<id>), or "".
function requestOf(events, jobId) {
  if (typeof jobId !== "string" || !jobId.startsWith("job_")) return "";
  const message = events.find((event) => event.type === "customer_message" && event.messageId === `msg_${jobId.slice(4)}`);
  return String(message?.text ?? "");
}

// The chips for one finished run: at most 2, only for a run that ended "done" (an empty list otherwise).
export function afterRunSuggestions({ events, runId, profile = {}, settings = {}, now, lang = null, words = cellI18n }) {
  if (settings.on === false || typeof runId !== "string" || runId === "") return [];
  const kind = runKindOf(events, runId);
  if (kind === null) return [];
  const day = dayOf(now);
  const hidden = new Set(settings.hidden?.chips ?? []);
  return CHIP_TEMPLATES.filter((t) => t.after === kind && !hidden.has(t.kind))
    .map((t) => shown(t, chipId(t.template, day), profile, lang, words)).filter(Boolean).slice(0, MAX_CHIPS);
}

// The first job the welcome prefills from the answers (never sent by itself): the customer's own task for
// this week first, else a find for the people they want to reach, else nothing.
export function firstPrefill(profile = {}, lang = null, words = cellI18n) {
  const english = !lang || lang === "en";
  if (oneLine(profile.helpWith)) return fillSlots(english ? "Help me with: {helpWith}" : words.t(lang, "suggest.help.prefill"), profile);
  if (oneLine(profile.target)) return fillSlots(english ? "Find 10 {target}{ in place} I could connect with" : words.t(lang, "suggest.find.prefill"), profile);
  return null;
}

// retention-mails: the example jobs of the nudge mail for a quiet customer (cell/server/retention.mjs), from the same
// templates and the same four answers as the cards: the customer's own task first, then the people they want to reach,
// then the jobs that need no answer. Each is { title, prefill }: the link in the mail only fills the box.
export const NUDGE_TEMPLATES = Object.freeze(["help", "find", "research", "message", "question"]);
export const MAX_NUDGE_EXAMPLES = 3;
export function nudgeExamples(profile = {}, lang = null, words = cellI18n) {
  return NUDGE_TEMPLATES.map((name) => CARD_TEMPLATES.find((t) => t.template === name))
    .filter((t) => (t.needs === "target" ? oneLine(profile.target) !== "" : t.needs === "helpWith" ? oneLine(profile.helpWith) !== "" : true))
    .map((t) => shown(t, t.template, profile, lang, words)).filter(Boolean).slice(0, MAX_NUDGE_EXAMPLES)
    .map(({ title, prefill }) => ({ title, prefill }));
}
