

















import { appendFileSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { cleanSummary, foldBatch, summaryMessages, SUMMARY_WINDOW, unsummarized } from "../../packages/agent/src/chat-summary.ts";

// lane chats (7m): one summary per chat. The key is the agent's id for c1 (its file from before the lane stays) or
// a2-c3 for another chat (chats.mjs convKey); a key is never anything else, so it is never a path.
const AGENT_ID = /^a[1-9][0-9]{0,2}(?:-c[1-9][0-9]{0,3})?$/;
const FILE = /^summary-(a[1-9][0-9]{0,2}(?:-c[1-9][0-9]{0,3})?)\.json$/;
export const MAX_BATCHES = 10;
export const SUMMARY_USAGE_FILE = "summary-usage.jsonl";

function writeJsonDurable(path, value) {
  const temporary = `${path}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  const descriptor = openSync(temporary, "r");
  try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
  renameSync(temporary, path);
}

function validSummary(raw) {
  if (!raw || typeof raw.text !== "string" || !raw.text.trim() || !Number.isInteger(raw.throughSeq) || raw.throughSeq < 0) return null;
  return {
    text: raw.text, throughSeq: raw.throughSeq,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
    model: typeof raw.model === "string" ? raw.model : "",
    turns: Number.isInteger(raw.turns) && raw.turns >= 0 ? raw.turns : 0,
  };
}

// The summary calls' costs, for the plan meter: [{ at (ms), usd }]. A bad line is skipped.
export function readSummaryCosts(stateRoot) {
  let text;
  try { text = readFileSync(join(stateRoot, "conversations", SUMMARY_USAGE_FILE), "utf8"); } catch { return []; }
  return text.split("\n").flatMap((line) => {
    try {
      const entry = JSON.parse(line);
      const at = Date.parse(entry.at);
      return Number.isFinite(at) && Number.isFinite(entry.usd) && entry.usd >= 0 ? [{ at, usd: entry.usd }] : [];
    } catch { return []; }
  });
}

export class ChatSummaries {
  // model: a ChatModel ({ id, complete }); costUsd(usage, reply): the call's cost; turnsFor(agentId): that agent's turns
  // (chatTurnsFor over the log, every one, oldest first, with seq).
  // timeZone (time-and-ranking lane): the customer's zone (config.json "timeZone"); the call says the date in it.
  constructor({ dir, model, costUsd, turnsFor, log = () => {}, now = () => Date.now(), timeZone }) {
    this.dir = dir;
    this.model = model;
    this.costUsd = costUsd;
    this.turnsFor = turnsFor;
    this.log = log;
    this.now = now;
    this.timeZone = typeof timeZone === "string" ? timeZone : undefined;
    this.running = new Map();            // agentId -> the update going on
    this.again = new Set();              // agents whose run ended while their update was going on
    this.removed = new Map();            // agentId -> generation: an update that started before a removal is not saved
  }

  path(agentId) { return join(this.dir, `summary-${agentId}.json`); }

  read(agentId) {
    if (!AGENT_ID.test(String(agentId))) return null;
    try { return validSummary(JSON.parse(readFileSync(this.path(agentId), "utf8"))); } catch { return null; }
  }

  remove(agentId) {
    if (!AGENT_ID.test(String(agentId))) return;
    this.removed.set(agentId, (this.removed.get(agentId) ?? 0) + 1);
    rmSync(this.path(agentId), { force: true });
  }

  // After a run ends: remove the summaries of hidden agents, then fold this agent's older turns if enough built up.
  // Returns the update's promise (tests wait on it); never throws.
  schedule(agentId, { visible = null } = {}) {
    if (visible) this.visible = visible;
    try {
      if (visible && existsSync(this.dir)) {
        const shown = new Set(visible());
        for (const name of readdirSync(this.dir)) {
          const id = FILE.exec(name)?.[1];
          if (id && !shown.has(id)) this.remove(id);
        }
      }
    } catch (error) { this.log(`chat summary: sweep failed (${error?.code ?? "error"})`); }
    if (!AGENT_ID.test(String(agentId))) return Promise.resolve();
    const going = this.running.get(agentId);
    if (going) { this.again.add(agentId); return going; }
    const work = (async () => {
      try {
        do { this.again.delete(agentId); await this.update(agentId); } while (this.again.has(agentId));
      } catch (error) {
        this.log(`chat summary: ${agentId} not updated (${error?.name ?? "error"}${error?.failure ? ` ${error.failure}` : ""})`);
      } finally { this.running.delete(agentId); }
    })();
    this.running.set(agentId, work);
    return work;
  }

  // Waits for every update going on (tests, shutdown).
  async idle() { await Promise.all([...this.running.values()]); }

  async update(agentId) {
    const generation = this.removed.get(agentId) ?? 0;
    for (let batchNo = 0; batchNo < MAX_BATCHES; batchNo += 1) {
      const summary = this.read(agentId);
      const batch = foldBatch(unsummarized(this.turnsFor(agentId), summary));
      if (!batch.length) return;
      // Every provider attempt may be billed: a failed one is charged at its most, like the runner's (review CC05).
      let failed = 0;
      let reply;
      try {
        reply = await this.model.complete({
          messages: summaryMessages(summary?.text ?? null, batch, undefined, { now: this.now(), timeZone: this.timeZone }), tools: [], maxOutputTokens: SUMMARY_WINDOW.maxOutputTokens,
          sessionId: `summary_${agentId}`,
          onFailedAttempt: (_failure, more) => { failed += 1; this.charge(agentId, null); return more; },
        });
      } catch (error) {
        if (failed === 0) this.charge(agentId, null);
        throw error;
      }
      this.charge(agentId, reply);
      const text = cleanSummary(reply.text ?? "");
      if (!text) throw Object.assign(new Error("empty summary"), { name: "EmptySummary" });
      // Removed, or hidden while the call ran (review CC06): nothing is written.
      if ((this.removed.get(agentId) ?? 0) !== generation || !this.isVisible(agentId)) return;
      mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      writeJsonDurable(this.path(agentId), {
        text, throughSeq: batch.at(-1).seq, updatedAt: new Date(this.now()).toISOString(), model: this.model.id,
        turns: (summary?.turns ?? 0) + batch.length,
      });
    }
  }

  isVisible(agentId) {
    try { return !this.visible || this.visible().includes(agentId); } catch { return false; }
  }

  // The call's cost into the usage file (no text). A call that reports no usage is charged at its most.
  charge(agentId, reply) {
    const usage = reply?.usage ?? null;
    const usd = Math.max(0, Number(this.costUsd(usage, reply)) || 0);
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    appendFileSync(join(this.dir, SUMMARY_USAGE_FILE), `${JSON.stringify({
      at: new Date(this.now()).toISOString(), agentId, usd, input: usage?.input ?? null, output: usage?.output ?? null,
    })}\n`, { mode: 0o600 });
  }
}
