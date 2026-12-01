// Tallis learns you without being told (lane memory-learns). After a job ends, one short call to the cell's own model
// (the same client and routing as the chat summaries) reads what the customer did in it: their own chat words for the
// job and the message before it, and a contact card they edited before sending. packages/agent/src/learn.ts owns the
// messages and the checks (quoted from the customer's own words only, no secrets, at most 2); this file owns
// when it runs, the cost and the store.
//
// - Only with learning on (Settings > Your data) and something the customer did; never for a follow-up Tallis
//   suggested (its words are Tallis's) or a mail's words.
// - In the background: it never holds up a run's end. A failed call keeps nothing; nothing is retried.
// - Cost: each call goes into conversations/summary-usage.jsonl ({ at, agentId: "learn", usd, input, output }, no text),
//   so the plan meter counts it with the runs and the summaries (chat-summary.mjs readSummaryCosts).
// - What it learns is customer data: Memory (memory.mjs learned.json), never an event, a job, the broker or Jev. The
//   chat's event names the items only by id (memory_learned); the chat reads the text from GET /memory/learned.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { hasSignal, keptFacts, learnMessages, LEARN_OUTPUT_TOKENS } from "../../packages/agent/src/learn.ts";
import { SUMMARY_USAGE_FILE } from "./chat-summary.mjs";

export class LearnPass {
  // model: a ChatModel; memory: the MemoryStore; costUsd(usage, reply): the call's cost; language(): the LANGUAGE line.
  constructor({ dir, model, memory, costUsd = () => 0, language = () => undefined, log = () => {}, now = () => Date.now() }) {
    this.dir = dir;
    this.model = model;
    this.memory = memory;
    this.costUsd = costUsd;
    this.language = language;
    this.log = log;
    this.now = now;
    this.running = new Set();
  }

  // One job's pass: { jobId, words: [their messages, oldest first], edits: [{ draft, sent }] }. Answers the items added
  // ([] when nothing). Never throws.
  run(input) {
    const work = this.once(input).catch(() => {
      this.log("learn: nothing kept (call failed)");
      return [];
    });
    this.running.add(work);
    void work.finally(() => this.running.delete(work));
    return work;
  }

  async once({ jobId, words = [], edits = [] } = {}) {
    if (typeof jobId !== "string" || !jobId || !this.memory.learningOn()) return [];
    const evidence = { words: words.filter((w) => typeof w === "string"), edits: edits.filter((e) => typeof e?.draft === "string" && typeof e?.sent === "string") };
    if (!hasSignal(evidence)) return [];
    const known = this.memory.profileItems().map((item) => item.line);
    let failed = 0;
    let reply;
    try {
      reply = await this.model.complete({
        messages: learnMessages(evidence, known, this.language() ?? undefined), tools: [], maxOutputTokens: LEARN_OUTPUT_TOKENS,
        sessionId: `learn_${jobId}`.slice(0, 256),
        onFailedAttempt: (_failure, more) => { failed += 1; this.charge(null); return more; },
      });
    } catch (error) {
      if (failed === 0) this.charge(null);
      throw error;
    }
    this.charge(reply);
    const facts = keptFacts(reply.text ?? "", evidence, known);
    // The switch may have gone off while the call ran: addLearned checks it again.
    return this.memory.addLearned(facts, jobId);
  }

  async idle() { await Promise.all([...this.running]); }

  charge(reply) {
    const usage = reply?.usage ?? null;
    const usd = Math.max(0, Number(this.costUsd(usage, reply)) || 0);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(this.dir, SUMMARY_USAGE_FILE), `${JSON.stringify({
      at: new Date(this.now()).toISOString(), agentId: "learn", usd, input: usage?.input ?? null, output: usage?.output ?? null,
    })}\n`, { mode: 0o600 });
  }
}
