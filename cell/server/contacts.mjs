









import { createHash, randomBytes } from "node:crypto";

import { composerHashInput } from "../../packages/browser/src/snapshot.ts";

export const MAX_CONTACTS_PER_RUN = 5;
export const CONTACT_TEXT_MAX = 1000;
const CONTACT_ID = /^contact_[a-f0-9]{24}$/;
const NAME_MAX = 100;
const DATE_MAX = 40;
export const CONTACT_APPROVAL_MS = 30 * 60 * 1000;
// The text's hash as the browser hashes the composer's text (tools.ts composerText), so the cell compares like for like.
export const contactTextSha256 = (text) => createHash("sha256").update(composerHashInput(String(text ?? ""))).digest("hex");
const squash = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

// Rule 3 (send-once): the customer's own chat words give the exact text when the draft is, word for word (spaces
// squashed), a quoted part of them ("...", “...”, '...') or all that follows the message's first ": ". Never a part of a
// sentence the model picked out. Null: not exact.
export function exactInWords(words, draft) {
  const want = squash(draft);
  if (Array.from(want).length < 2 || !/\s/.test(want)) return null;
  const text = String(words ?? "");
  const spans = [...text.matchAll(/"([^"]+)"|“([^”]+)”|'([^']+)'/g)].map((m) => m[1] ?? m[2] ?? m[3]);
  const colon = text.indexOf(": ");
  if (colon >= 0) spans.push(text.slice(colon + 2));
  return spans.some((span) => squash(span) === want) ? want : null;
}

// Codex review F3: ...and only for the person the customer named: the card's first name is a whole word in their words
// outside the exact text. (A card for someone else with the same text keeps its card.)
export function namesPerson(words, draft, name) {
  const first = squash(name).split(" ")[0]?.toLocaleLowerCase() ?? "";
  if (Array.from(first).length < 2) return false;
  const rest = squash(words).split(squash(draft)).join(" ").toLocaleLowerCase();
  return rest.split(/[^\p{L}\p{N}'’-]+/u).includes(first);
}

// drive-it-polish item 7: the day a card's last message names (YYYY-MM-DD, a real calendar day), or nothing.
const isDay = (at) => typeof at === "string" && /^\d{4}-\d{2}-\d{2}$/.test(at) && new Date(`${at}T00:00:00Z`).toISOString().startsWith(at);

export class ContactError extends Error {
  constructor(status, message) {
    super(message);
    this.statusCode = status;
  }
}

export class ContactCards {
  // profileUrl(raw): the canonical profile link of an address, or null. targetsOf(text): the chat's targets of a text.
  // send(input): the chat's own sendChat. agentOf(runId): the event fields of the run's agent (named agents).
  // ownWords(runId): the customer's own chat words that started that run (never a mail's), or null (rule 3).
  // onOutcome(signal, runId) (outcome-signals lane): the customer's Use sent the draft as written ("card_used") or changed
  // ("card_used_edited"), for the run that wrote it. A count; the cell's own start (rule 3) is not a customer's Use.
  constructor({ eventLog = null, profileUrl, targetsOf, send = null, agentOf = () => ({}), ownWords = () => null, now = () => Date.now(),
    id = () => `contact_${randomBytes(12).toString("hex")}`, onOutcome = null }) {
    this.eventLog = eventLog;
    this.onOutcome = onOutcome;
    this.profileUrl = profileUrl;
    this.targetsOf = targetsOf;
    this.send = send;
    this.agentOf = agentOf;
    this.ownWords = ownWords;
    this.now = now;
    this.id = id;
    // Cards whose Use is being admitted now: Not this person waits for it (review f3, one decision per card).
    this.using = new Map();
  }

  events() { return this.eventLog?.after(0) ?? []; }
  card(contactId) {
    return this.events().find((event) => event.type === "contact_found" && event.contact?.contactId === contactId) ?? null;
  }
  closed(contactId) {
    return this.events().find((event) => event.type === "contact_closed" && event.contactId === contactId) ?? null;
  }

  // The runner's ContactSink. A card only for a canonical profile link, once per run and person, at most 5 per run.
  propose({ runId, jobId, name, profileUrl, lastMessage, draft }) {
    if (!this.eventLog || typeof runId !== "string" || typeof jobId !== "string") return false;
    const url = typeof profileUrl === "string" ? this.profileUrl(profileUrl) : null;
    if (url === null || url !== profileUrl) return false;
    const text = typeof draft === "string" ? draft.trim() : "";
    const person = typeof name === "string" ? name.replace(/\s+/g, " ").trim().slice(0, NAME_MAX) : "";
    if (!text || text.length > CONTACT_TEXT_MAX || !person) return false;
    const mine = this.events().filter((event) => event.type === "contact_found" && event.contact?.runId === runId);
    if (mine.length >= MAX_CONTACTS_PER_RUN || mine.some((event) => event.contact.profileUrl === url)) return false;
    const last = lastMessage && typeof lastMessage.date === "string" && ["customer", "contact"].includes(lastMessage.from)
      ? { lastMessage: { date: lastMessage.date.replace(/\s+/g, " ").trim().slice(0, DATE_MAX), from: lastMessage.from,
        ...(isDay(lastMessage.at) ? { at: lastMessage.at } : {}) } } : {};
    const contact = { contactId: this.id(), runId, name: person, profileUrl: url, ...last, draft: text };
    this.eventLog.append({ type: "contact_found", contact, ...this.agentOf(runId) });
    // Rule 3: the customer's chat message already gave this exact text: no card to tap, the job starts now and its normal
    // approval card is the one approval (no contact_approval: nothing is approved here).
    let words = null;
    try { words = this.ownWords(runId); } catch { words = null; }
    if (typeof words === "string" && exactInWords(words, text) !== null && namesPerson(words, text, person)) {
      void this.use(contact.contactId, text, { auto: true }).catch(() => undefined);
    }
    return true;
  }

  // The runner's ContactSink: only what the agent may do (no Use, no approval). [send-once rule 4]
  sink() {
    return { profileUrl: (raw) => this.profileUrl(raw), propose: (c) => this.propose(c) };
  }

  // The card's Send, recorded for its job (send-once rule 1): good once, until it is used or 30 minutes pass.
  approvalFor(jobId) {
    return this.events().findLast((event) => event.type === "contact_approval" && event.jobId === jobId) ?? null;
  }
  approvalUsed(contactId) {
    return this.events().some((event) => event.type === "contact_approval_used" && event.contactId === contactId);
  }

  // The customer's Use: their text (as edited) goes as their own message to that one person. A second tap gives the same
  // job (the chat's dedupe by message id). A text that names another profile is refused: the card is for one person.
  // `approve` (send-once): the customer's Send on the customer route; their tap approves this exact message for its job.
  // `auto`: rule 3, the cell's own start of a card whose text the customer's message already gave (never an approval).
  async use(contactId, text, { approve = false, auto = false } = {}) {
    const running = this.using.get(contactId);
    if (running) return running;
    const pending = this.useOnce(contactId, text, { approve: approve === true && !auto, auto: auto === true }).finally(() => this.using.delete(contactId));
    this.using.set(contactId, pending);
    return pending;
  }

  async useOnce(contactId, text, { approve = false, auto = false } = {}) {
    const card = this.found(contactId);
    const closed = this.closed(contactId);
    if (closed?.answer === "dismissed") throw new ContactError(409, "This card was closed. Ask Tallis again to get a new one.");
    if (closed?.answer === "used" && typeof closed.jobId === "string") return { jobId: closed.jobId };
    const words = typeof text === "string" ? text.trim() : "";
    if (!words || words.length > CONTACT_TEXT_MAX) throw new ContactError(400, `The message must be 1 to ${CONTACT_TEXT_MAX} characters.`);
    if (this.targetsOf(words).some((target) => target.kind === "profile_url")) {
      throw new ContactError(400, "The message names another person's profile. Remove that link, then tap Use again.");
    }
    if (!this.send) throw new ContactError(503, "Tallis is not ready. Try again in a moment.");
    const agent = this.agentOf(card.contact.runId);
    // drive-it 5b: the job carries the exact message as a trusted field (Job.exactMessage); its text stays readable.
    // The exact message is kept as the customer sent it (review f2); only the readable job text is trimmed.
    if (text.length > CONTACT_TEXT_MAX) throw new ContactError(400, `The message must be 1 to ${CONTACT_TEXT_MAX} characters.`);
    const response = await this.send({ text: `Message ${card.contact.profileUrl}: ${words}`, clientMessageId: `contact-${contactId}`, request: true,
      exactMessage: { canonicalUrl: card.contact.profileUrl, text }, ...agent });
    if (typeof response?.jobId !== "string") throw new ContactError(409, "This message could not start a request. Try again.");
    if (!this.closed(contactId)) {
      // The approval goes in before the card closes, so the job's ask always finds it (the run reads the page first).
      if (approve) {
        const at = this.now();
        this.eventLog.append({ type: "contact_approval", contactId, jobId: response.jobId, profileUrl: card.contact.profileUrl, name: card.contact.name,
          textSha256: contactTextSha256(text), at: new Date(at).toISOString(), expiresAt: new Date(at + CONTACT_APPROVAL_MS).toISOString(), ...agent });
      }
      this.eventLog.append({ type: "contact_closed", contactId, answer: "used", jobId: response.jobId, ...(approve ? { approved: true } : {}), ...(auto ? { auto: true } : {}), ...agent });
      if (!auto) try { this.onOutcome?.(squash(text) === squash(card.contact.draft) ? "card_used" : "card_used_edited", card.contact.runId); } catch { /* a count */ }
    }
    return { jobId: response.jobId };
  }

  // "Not this person": the card closes; nothing else happens.
  async dismiss(contactId) {
    const card = this.found(contactId);
    // A Use in progress decides first; then the card is already closed as used, and Not this person changes nothing.
    const running = this.using.get(contactId);
    if (running) await running.catch(() => undefined);
    if (this.closed(contactId)) {
      if (this.closed(contactId).answer === "used") throw new ContactError(409, "This card was already used: your request to message this person is in the chat.");
      return;
    }
    this.eventLog.append({ type: "contact_closed", contactId, answer: "dismissed", ...this.agentOf(card.contact.runId) });
  }

  found(contactId) {
    if (typeof contactId !== "string" || !CONTACT_ID.test(contactId)) throw new ContactError(404, "There is no such card.");
    const card = this.card(contactId);
    if (!card) throw new ContactError(404, "There is no such card.");
    return card;
  }
}
