// callBusiness (lane phone-calls): Tallis calls a business for the customer, to book or ask where a site or a mail
// cannot. One tool: it proves the number on a page this run read, builds the card's brief, and proposes the call;
// the broker always asks (one card, decision 48). The run does not wait: the cell places the call once the customer
// taps Call (claim, dial once, verify, receipt: packages/phone placeAfterApproval), and posts the result in the chat.
import type { CallBrief, Decision, OutwardActionInput } from "@tallis/contracts";
import type { CallArgs, OpenRange, ReadPage } from "@tallis/phone";
import type { ToolDef } from "./model.ts";

// The cell's side of a call. Absent: the tool is never offered.
export interface PhoneAccess {
  // The customer as the card names them, and what the call may share when the model asks to.
  customer(): { name?: string; phone?: string; email?: string; timeZone: string };
  // The country calling codes the cell may call (its launch scope).
  callingCodes(): readonly string[];
  // Shows the card (approval_needed) and keeps the pending call (and the hours proven on the page, checked again just
  // before the dial); the cell places it after the customer's tap.
  card(pending: { runId: string; input: OutwardActionInput; decision: Decision; brief: CallBrief; hours?: OpenRange[] }): Promise<void>;
}

const str = (description: string, maxLength = 300) => ({ type: "string", description, maxLength });
const HHMM = { type: "string", pattern: "^([01][0-9]|2[0-3]):[0-5][0-9]$" };
const DAYS = { type: "array", items: { type: "string", enum: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] }, minItems: 1, maxItems: 7 };

export const CALL_BUSINESS_TOOL_DEF: ToolDef = {
  name: "callBusiness",
  replay: "never",
  description: "Phone a business for the customer, when their booking, appointment or question cannot be done on a site or by mail. "
    + "First read the business's own page or listing (it must show the number); then call this once. The customer sees one card "
    + "and the call starts only when they tap Call: do not wait for it, finish and tell them. Never for selling, surveys or promotion.",
  parameters: {
    type: "object",
    properties: {
      businessName: str("The business's name as its page shows it", 120),
      number: str("The number as its page shows it, in full international form: + and the country code", 40),
      sourceUrl: str("The address of the page you read the number on", 2000),
      purpose: { type: "string", enum: ["booking", "appointment", "question"] },
      goal: str("One line: what the call should get done, in plain words"),
      day: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "The day the customer wants (YYYY-MM-DD)" },
      from: { ...HHMM, description: "The earliest time the customer accepts (HH:MM, the business's time)" },
      to: { ...HHMM, description: "The latest time the customer accepts (HH:MM)" },
      party: { type: "integer", minimum: 1, maximum: 50, description: "How many people, when it matters" },
      shareContact: { type: "object", properties: { phone: { type: "boolean" }, email: { type: "boolean" } }, additionalProperties: false,
        description: "Whether the business may get the customer's phone or email (only if the booking needs it)" },
      moneyLimit: { type: "object", properties: { amount: { type: "number", minimum: 0 }, currency: { type: "string", pattern: "^[A-Z]{3}$" } }, required: ["amount", "currency"], additionalProperties: false,
        description: "The most the call may accept as a deposit or price (a promise, never paid on the phone); leave out when the customer gave none" },
      never: { type: "array", items: str("Something the call must not agree to or give", 120), maxItems: 10 },
      name: str("The customer's name, as they gave it (the call names them); only when the cell does not know it", 80),
      timeZone: str("The business's time zone, an IANA name (Area/City), from its address", 64),
      language: { type: "string", pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$", description: "The business's language (BCP 47, such as es or en-GB): the call speaks it" },
      hours: { type: "array", maxItems: 21, description: "The opening hours the same page shows, if it shows them; leave out otherwise",
        items: { type: "object", properties: { days: DAYS, from: HHMM, to: HHMM }, required: ["days", "from", "to"], additionalProperties: false } },
    },
    required: ["businessName", "number", "sourceUrl", "purpose", "goal", "day", "from", "to", "language"],
    additionalProperties: false,
  },
};

// The model's arguments as CallArgs, or why not. Types only: the phone package checks the meaning.
export function callArgsOf(a: Record<string, unknown>): CallArgs | string {
  const s = (k: string) => (typeof a[k] === "string" ? (a[k] as string).trim() : "");
  for (const k of ["businessName", "number", "sourceUrl", "purpose", "goal", "day", "from", "to", "language"]) if (!s(k)) return `${k} is missing`;
  if (!["booking", "appointment", "question"].includes(s("purpose"))) return "purpose must be booking, appointment or question";
  const out: CallArgs = {
    businessName: s("businessName"), number: s("number"), sourceUrl: s("sourceUrl"), purpose: s("purpose") as CallArgs["purpose"], goal: s("goal"),
    day: s("day"), from: s("from"), to: s("to"), language: s("language"),
  };
  if (a.party !== undefined) { if (!Number.isSafeInteger(a.party)) return "party must be a whole number"; out.party = a.party as number; }
  const c = a.shareContact as Record<string, unknown> | undefined;
  if (c && typeof c === "object") out.shareContact = { phone: c.phone === true, email: c.email === true };
  const m = a.moneyLimit as Record<string, unknown> | undefined;
  if (m !== undefined) {
    if (!m || typeof m.amount !== "number" || typeof m.currency !== "string") return "moneyLimit needs an amount and a currency";
    out.moneyLimit = { amount: m.amount, currency: m.currency };
  }
  if (a.never !== undefined) { if (!Array.isArray(a.never) || a.never.some((n) => typeof n !== "string")) return "never must be a list of short lines"; out.never = (a.never as string[]).map((n) => n.trim()).filter(Boolean); }
  if (a.hours !== undefined) { if (!Array.isArray(a.hours)) return "hours must be a list"; out.hours = a.hours as OpenRange[]; }
  if (s("name")) out.name = s("name");
  if (s("timeZone")) out.timeZone = s("timeZone");
  return out;
}

// The pages this run read, as the number's proof reads them: the site browser's page, and each fetched page whose
// text the run still holds (the WEB RESULTS of its step). Newest last.
export function readPagesOf(rec: {
  snapshot?: { snapshotId: string; url: string; title?: string; text: string };
  web?: { pages: { step: number; keys: string[]; error?: string }[]; results: { step: number; tool: string; text: string }[] };
}): ReadPage[] {
  const out: ReadPage[] = [];
  for (const p of rec.web?.pages ?? []) {
    if (p.error) continue;
    const body = rec.web!.results.find((r) => r.step === p.step && r.tool === "webFetch")?.text;
    const url = p.keys.at(-1);
    if (body && url) out.push({ id: `web-s${p.step}`, url, text: body });
  }
  if (rec.snapshot) out.push({ id: rec.snapshot.snapshotId, url: rec.snapshot.url, ...(rec.snapshot.title ? { title: rec.snapshot.title } : {}), text: rec.snapshot.text });
  return out;
}
