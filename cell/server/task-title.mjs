// drawer-tasks (review 2026-10-18 item 1, integrator OK 2026-10-18, contract 7m named "generated"): a task's short
// objective title. "I open the menu and cannot tell which task needs me": a first message cut at 40 characters
// ("connect with https://www.linkedin.com/i…") does not say what the task is. After a task's first run ends done, one
// short call writes a 2 to 6 word title in the request's own language; it is kept in chats.json (`title`), written once,
// never over a name the customer typed (Rename stays), and a failed or odd answer keeps the first-message name.
//
// - What it sends: only the task's own first message and that run's final summary (each cut to MAX_PART characters).
// - Once: the attempt is kept in chats.json before the call; a failed, odd, slow (TITLE_DEADLINE_MS) or lost call keeps
//   the first-message name for good. The kept answer passes a format filter (not a truth check).
// - How: the line client (the research model without reasoning, the same key, route and data policy as every call).
// - Cost: appended to conversations/summary-usage.jsonl like the summaries (the plan meter counts it); no text.
// - Never throws; never holds up a run's end.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { SUMMARY_USAGE_FILE } from "./chat-summary.mjs";

export const TITLE_OUTPUT_TOKENS = 60;
export const MAX_PART = 1_500;
// Our own bound on the background call (the client's attempts may take minutes): past it the answer is dropped.
export const TITLE_DEADLINE_MS = 30_000;
// What a failure says in the log: a fixed word, never provider text (Codex review).
const FAILURE_WORDS = new Set(["ModelError", "TimeoutError", "AbortError", "TypeError", "Error"]);
// drawer-2 (review second pass, item 1): tasks from before titles, or whose runs never ended done, get theirs in the
// background: at most BACKFILL_PER_HOUR attempts an hour per cell (every attempt counts, live ones too), BACKFILL_PER_TICK
// each BACKFILL_EVERY_MS. A cost cap: about 1,000 tokens a call.
export const BACKFILL_PER_HOUR = 20;
export const BACKFILL_PER_TICK = 2;
export const BACKFILL_EVERY_MS = 5 * 60_000;
// A task with no ended run is left alone until it has been quiet this long (its run may still bring a summary).
export const BACKFILL_QUIET_MS = 10 * 60_000;
const MAX_WORDS = 6;
const MAX_CHARS = 40;

export const TITLE_SYSTEM = `You name a task in a person's task list. Read their request and the result, then answer with one short title of 2 to 6 words that says what the task is for.
- Write it in the same language as the request.
- Name the goal, not the steps: "Bakeries near the station", not "Search the web for bakeries".
- No quotes, no ending punctuation, no emoji, no links, no email addresses, no numbers that are not part of the goal.
- Answer with the title only.`;

const cut = (text) => { const s = String(text ?? "").trim(); return s.length > MAX_PART ? `${s.slice(0, MAX_PART)}…` : s; };

// The two messages: the request and the run's final summary, nothing else of the chat.
export function titleMessages(firstMessage, summary) {
  return [
    { role: "system", content: TITLE_SYSTEM },
    { role: "user", content: `REQUEST:\n${cut(firstMessage)}\n\nRESULT:\n${cut(summary) || "(none)"}\n\nTitle:` },
  ];
}

// The model's answer when it may become the title, else null (fixed code: the rules hold here, not only in the prompt).
const NOT_PLAIN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/u;
const EMOJI = /\p{Extended_Pictographic}/u;
export function keptTitle(reply) {
  // One line only: an answer of several lines is not a title (Codex review).
  const lines = String(reply ?? "").trim().split(/\r?\n/).filter((l) => l.trim());
  if (lines.length !== 1) return null;
  let line = lines[0];
  line = line.replace(/^(title|t[ií]tulo)\s*:\s*/i, "").replace(/^["'“”‘’«»*_`]+|["'“”‘’«»*_`]+$/gu, "").replace(/[.!?;:,。]+$/u, "").replace(/\s+/g, " ").trim();
  // A format filter, not a truth check: no links or bare domains, no addresses, no list marks, no brackets.
  if (!line || NOT_PLAIN.test(line) || EMOJI.test(line) || /https?:|www\.|@|\[|\]|[\p{L}\d]\.[\p{L}]{2,}/iu.test(line) || /^(\d+[.)]|[-•])\s/u.test(line)) return null;
  const words = line.split(" ").length;
  if (words < 2 || words > MAX_WORDS || Array.from(line).length > MAX_CHARS) return null;
  return line;
}

// `model`: a ChatModel; `chats`: the cell's ChatStore (setTitle); `costUsd(usage, reply)`: the call's cost.
export class TaskTitles {
  constructor({ dir, model, chats, costUsd = () => 0, log = () => {}, now = () => Date.now(), deadlineMs = TITLE_DEADLINE_MS }) {
    this.deadlineMs = deadlineMs;
    this.dir = dir;
    this.model = model;
    this.chats = chats;
    this.costUsd = costUsd;
    this.log = log;
    this.now = now;
    this.running = new Map();   // "a1/c2" -> the call going on (one per task)
  }

  // A task without a typed name or a title yet, after a run that ended done. Returns the work (tests wait on it).
  after({ agentId, chatId, firstMessage, summary }) {
    const key = `${agentId}/${chatId}`;
    try {
      const chat = this.chats.get(agentId, chatId);
      if (!chat || chat.named === "customer" || chat.named === "generated" || this.running.has(key)) return null;
      if (typeof firstMessage !== "string" || !firstMessage.trim()) return null;
      // One attempt per task, kept before the call: never a second one with a later run's words.
      if (!this.chats.markTitleTried(agentId, chatId)) return null;
    } catch { return null; }
    const work = this.once({ agentId, chatId, firstMessage, summary }).catch((error) => {
      this.say(`task title: kept the first-message name (${FAILURE_WORDS.has(error?.name) ? error.name : "error"})`);
      return null;
    }).finally(() => this.running.delete(key));
    this.running.set(key, work);
    return work;
  }

  async once({ agentId, chatId, firstMessage, summary }) {
    let failed = 0;
    let reply;
    let timer;
    try {
      const call = this.model.complete({
        messages: titleMessages(firstMessage, summary), tools: [], maxOutputTokens: TITLE_OUTPUT_TOKENS,
        sessionId: `title_${agentId}_${chatId}`,
        onFailedAttempt: (_failure, more) => { failed += 1; this.charge(agentId, null); return more; },
      });
      const late = new Promise((_resolve, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("title call too slow"), { name: "TimeoutError" })), this.deadlineMs); });
      reply = await Promise.race([call, late]);
    } catch (error) {
      if (failed === 0) this.charge(agentId, null);
      throw error;
    } finally { clearTimeout(timer); }
    this.charge(agentId, reply);
    const title = keptTitle(reply?.text ?? "");
    if (!title) { this.say("task title: kept the first-message name (answer not kept)"); return null; }
    // The customer may have renamed the task while the call ran: setTitle never writes over a typed name.
    return this.chats.setTitle(agentId, chatId, title) ? title : null;
  }

  // drawer-2: how many more attempts this hour allows (never below 0).
  room() {
    try { return Math.max(0, Math.min(BACKFILL_PER_TICK, BACKFILL_PER_HOUR - this.chats.titleTriesSince(this.now() - 3_600_000))); } catch { return 0; }
  }

  say(line) { try { this.log(line); } catch { /* a log line, never the run */ } }

  async idle() { await Promise.all([...this.running.values()]); }

  charge(agentId, reply) {
    try {
      const usage = reply?.usage ?? null;
      const usd = Math.max(0, Number(this.costUsd(usage, reply)) || 0);
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      appendFileSync(join(this.dir, SUMMARY_USAGE_FILE), `${JSON.stringify({
        at: new Date(this.now()).toISOString(), agentId: `title-${agentId}`, usd, input: usage?.input ?? null, output: usage?.output ?? null,
      })}\n`, { mode: 0o600 });
    } catch { /* a cost line, never the title */ }
  }
}
