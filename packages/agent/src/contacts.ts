// proposeContact (drive-it lane, slice 3): a run that found a person the customer named, and is on that person's own
// profile page, asks the cell to show a card: the person, the last message and a draft the customer can edit. The card
// is the customer's choice: nothing is sent and nothing becomes a target until they tap Use (then the chat sends the
// draft as their own message, and the usual act run and approval card follow). The name and the profile link come from
// the page's own identity, never from the model's words; the model gives only the draft and the last message's date.
import type { Job } from "@tallis/contracts";
import type { ToolDef } from "./model.ts";

export const MAX_CONTACTS_PER_RUN = 5;
export const CONTACT_DRAFT_MAX = 1000;
export const CONTACT_DATE_MAX = 40;
const CONTACT_NAME_MAX = 100;

export interface ContactProposal {
  runId: string;
  jobId: string;
  name: string;
  profileUrl: string;
  lastMessage?: { date: string; from: "customer" | "contact"; at?: string };
  draft: string;
}

// drive-it-polish item 7 (live 2026-10-09): a card said "Last message Friday 8:27 AM" (the site's word for a day in the
// last week) beside another's "2 October 2026", and "Friday" stops being true a day later. The day the page text names,
// as YYYY-MM-DD in the customer's zone, read when the run saw it: a time alone or "Today" is today, "Yesterday" the day
// before, a weekday one to six days back, a date with or without its year (without: this year, or last year when that
// day is still ahead). Anything else (numbers only, "2w", a weekday that is today) is not sure: undefined.
const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const MONTH = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MO = "(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?";
const TIME = "\\d{1,2}[:.]\\d{2}(?:\\s*[ap]\\.?m\\.?)?";
export function messageDay(text: string, now: number, timeZone?: string): string | undefined {
  const t = text.toLowerCase().replace(/\s+/g, " ").trim();
  let zone = timeZone;
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); } catch { zone = "UTC"; }
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: zone ?? "UTC", year: "numeric", month: "numeric", day: "numeric" })
    .formatToParts(new Date(now)).map((x) => [x.type, Number(x.value)]));
  const today = Date.UTC(p.year!, p.month! - 1, p.day!);
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const DAY = 86_400_000;
  if (new RegExp(`^(?:today,? ?)?(?:${TIME})?$`).test(t) && t !== "") return iso(today);
  if (new RegExp(`^yesterday(?:,? ${TIME})?$`).test(t)) return iso(today - DAY);
  const wd = new RegExp(`^(sun|mon|tue|wed|thu|fri|sat)[a-z]*\\.?(?:,? ${TIME})?$`).exec(t);
  if (wd) {
    const back = (new Date(today).getUTCDay() - WEEK.indexOf(wd[1]!) + 7) % 7;
    return back === 0 ? undefined : iso(today - back * DAY);
  }
  const m = new RegExp(`^(?:(?:sun|mon|tue|wed|thu|fri|sat)[a-z]*\\.?,? )?(?:${MO} (\\d{1,2})(?:st|nd|rd|th)?|(\\d{1,2})(?:st|nd|rd|th)? ${MO})(?:,? (\\d{4}))?(?:,? (?:at )?${TIME})?$`).exec(t);
  if (!m) return undefined;
  const month = MONTH.indexOf((m[1] ?? m[4])!), day = Number(m[2] ?? m[3]);
  const year = m[5] ? Number(m[5]) : p.year!;
  const at = Date.UTC(year, month, day);
  if (new Date(at).getUTCDate() !== day) return undefined;                       // 31 Feb and the like
  if (m[5]) return at > today ? undefined : iso(at);
  return iso(at > today ? Date.UTC(year - 1, month, day) : at);
}
// The cell's side: the canonical profile link of a page's address (null: not a profile link the chat acts on, such as
// a member id), and the card (it appends contact_found and answers whether it did).
export interface ContactSink {
  profileUrl(raw: string): string | null;
  propose(c: ContactProposal): boolean;
}

// The site's canonical profile form, the chat's profile link rule (apps/chat profileLink): a lowercase slug, nothing
// after it. A member id (ACoA...) or any other form is not one.
const PROFILE = /^https:\/\/www\.linkedin\.com\/in\/([a-z0-9][a-z0-9-]{1,99})\/?$/;
export function contactProfileUrl(raw: string): string | null {
  const slug = PROFILE.exec(raw)?.[1];
  return slug ? `https://www.linkedin.com/in/${slug}/` : null;
}

export const CONTACT_TOOL_DEF: ToolDef = {
  name: "proposeContact",
  replay: "safe",                  // one card per run and profile: a replay adds nothing
  description:
    "Show the customer a card for the person on the page open now: the conversation with that one person, or their own profile page. " +
    "Their name and link are read from the page; you give the draft and the last message's date and sender. Use it once per person the customer asked you to reach, on their conversation right after you read the last messages. " +
    "It sends nothing and does not wait: the customer edits the draft and taps Use to get a card to approve. Returns whether the card was shown.",
  parameters: {
    type: "object",
    properties: {
      draft: { type: "string", description: `The message you suggest, in the customer's voice, under 75 words: it answers the last conversation, makes one clear ask and reads well aloud.` },
      lastMessageDate: { type: "string", description: "The date of the last message between them, as the page shows it (optional)." },
      lastMessageFrom: { type: "string", enum: ["customer", "contact"], description: "Who sent the last message (optional)." },
    },
    required: ["draft"],
    additionalProperties: false,
  },
};
export { CONTACT_NAME_MAX };

// drive-it slice 5b: a contact card's Use gives the job a trusted exactMessage (set only by the cell's Use route, kept by
// the broker). The run may then send only linkedin.message with exactly that text to the job's one profile.
export function exactMessageOf(job: Job): string | null {
  const e = job.exactMessage;
  if (!e || typeof e.text !== "string" || !e.text.trim()) return null;
  const only = job.targets.length === 1 ? job.targets[0] : undefined;
  return only?.kind === "profile_url" && only.canonicalUrl === e.canonicalUrl ? e.text : null;
}
export function exactMessageNote(text: string): string {
  return `The customer fixed this job's message on a contact card. Send exactly this text to the person in TARGETS only, with linkedin.message (the text as a JSON string): ${JSON.stringify(text)}. Change, shorten, translate or add nothing, and send nothing else.`;
}
