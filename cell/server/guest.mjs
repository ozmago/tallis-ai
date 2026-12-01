// guest-job lane (decision 59, design docs/research/2026-10-13-free-before-card.md section 6): a demo computer runs a
// stranger's job before any card. Read-only research only: Tallis searches, reads public pages, compares and answers
// with links. Each job is a research run (no targets, the research slot: no site browser), with:
//   - its own broker in guest mode (packages/broker): every outward kind is refused, no plan, no claim, so no card;
//   - web search and page reads only; a page that refuses the plain read is read in the cell's browser in a context of
//     its own, made for that read and closed after it (publicRead): no cookies, storage or files reach another read or
//     job, and the cell's own browser profile is never used;
//   - a help desk that never hands the screen over (no take-over on a demo computer; nothing waits for a person);
//   - no Memory, files, tables, mail, schedules, follow-ups, connected apps, chat history or rented address (none passed);
//   - its own state folder, removed when the job ends: the job's text and pages are not stored after it ends;
//   - a budget: GUEST_LIMIT_PATCH (about 25 page loads, 3 minutes, $0.03 of AI).
// The answer and its status lines stay in memory until a minute after the page first reads the ended job (at most
// KEEP_MS), then they are dropped. A job's folder left by a crash is removed when the desk opens, before any job.
// The caps per device and per address, the kill switch and the sign-up link live in the control plane
// (apps/signin src/guest.ts); this desk only refuses a job when its slots are full.
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { stepText } from "./agent-host.mjs";

export const GUEST_SLOTS = 3;
export const GUEST_ASK_MAX = 500;
export const KEEP_MS = 10 * 60_000;
export const READ_GRACE_MS = 60_000;              // an ended job's answer, after the page first read it (a lost reply)
export const GUEST_TENANT = "guest-demo";
// The model's limits for a guest job (design section 6: about 25 page loads, 3 minutes, $0.03 of AI). A browser read
// counts as the fetch it stands in for, so searches and fetches together are the page loads.
export const GUEST_LIMIT_PATCH = Object.freeze({
  maxTurns: 30, maxModelTokens: 300_000, maxModelCostUsd: 0.03, maxAdvisorCostUsd: 0.005, maxActiveMinutes: 3,
  maxToolCalls: 40, maxOutwardProposals: 2, maxWebSearches: 5, maxWebFetches: 20, maxSiteReads: 0,
});
// One general rule set for the model (decision 50: a prompt rule before fixed code; the fixed parts above are the
// safety ones). Worded as how the work is done, as the customer's instructions are.
export const GUEST_RULES = Object.freeze([
  "This is a demo computer for someone trying Tallis. Only read public pages: search, read, compare, and answer with the links you used.",
  "Never sign in, never fill in a sign-in, password or payment form, and never send, post, buy, book or delete anything.",
  "Never collect personal data about private people (home addresses, phone numbers, emails), and never copy whole sites or long lists page by page.",
  "If the job needs a sign-in or a change on a site, stop there: say in one line what you would do next on the person's own Tallis.",
]);

const JOB_ID = /^g_[0-9a-f]{24}$/;
const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;
const NOT_FINISHED = "Tallis could not finish this one. Try again in a minute.";
const TIME_LIMIT = "Tallis stopped at the demo's time limit. Your own Tallis can take longer jobs.";
const ACTED_LINE = / Tallis already acted in this job: check what was done above before you ask again\./g;

// The links an answer names, in order, each once (at most 10).
export function answerLinks(text) {
  const seen = [];
  for (const raw of String(text ?? "").match(URL_RE) ?? []) {
    const url = raw.replace(/[.,;:!?]+$/, "");
    if (!seen.includes(url)) seen.push(url);
    if (seen.length === 10) break;
  }
  return seen;
}

// A help desk that never hands the screen over: a request expires at once.
export function guestHelp() {
  let n = 0;
  return { open: async () => ({ helpId: `help-${++n}` }), waitHandBack: async () => "expired" };
}

export class GuestDesk {
  // dir: where each job's own folder is made (and removed). model / researchModel / web / catalog: as the cell's runner
  // (web is required: without search the model would get the people-search skill). publicRead: the cell's reader of
  // refused pages (cellPublicRead over publicReader, with no rented address), or null.
  constructor({ dir, model, researchModel = null, web, publicRead = null, catalog, slots = GUEST_SLOTS, keepMs = KEEP_MS, readGraceMs = READ_GRACE_MS,
    fixtureSites = false, now = Date.now, log = () => {}, packages }) {
    if (!web) throw new Error("a guest desk needs the web tools (the cell's search key)");
    Object.assign(this, { dir, model, researchModel, web, publicRead, catalog, slots, keepMs, readGraceMs, fixtureSites, now, log, packages });
    this.jobs = new Map();          // jobId -> view (running or ended, until dropped)
    this.running = new Map();       // jobId -> promise of its end
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(dir)) if (name.startsWith("job-")) rmSync(join(dir, name), { recursive: true, force: true });
  }

  busy() { return this.running.size >= this.slots; }

  // { ok: true, jobId } or { ok: false, code: "invalid" | "busy" }. The run goes on after the answer.
  start(ask) {
    const text = typeof ask === "string" ? ask.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim() : "";
    if (!text || text.length > GUEST_ASK_MAX) return { ok: false, code: "invalid" };
    if (this.busy()) return { ok: false, code: "busy" };
    const jobId = `g_${randomBytes(12).toString("hex")}`;
    const view = { state: "running", steps: [], answer: "", links: [] };
    this.jobs.set(jobId, view);
    const done = this.run(jobId, text, view).catch((error) => {
      // The kind only: an error's message can quote the job or a page.
      this.log(`guest job ${jobId} failed (${error?.name ?? "error"})`);
      Object.assign(view, { state: "not_done", answer: view.answer || NOT_FINISHED });
    }).finally(() => {
      this.running.delete(jobId);
      const timer = setTimeout(() => this.jobs.delete(jobId), this.keepMs);
      timer.unref?.();
    });
    this.running.set(jobId, done);
    return { ok: true, jobId };
  }

  // What the page shows: the status lines so far (the last 8), then the answer and its links. Null for an unknown or
  // dropped job.
  view(jobId) {
    if (!JOB_ID.test(String(jobId))) return null;
    const view = this.jobs.get(jobId);
    if (!view) return null;
    // "Not kept after the answer": an ended job is dropped a minute after its first read (a reply lost on the way can be
    // asked again), or after KEEP_MS when nobody read it.
    if (view.state !== "running" && !view.dropAt) {
      view.dropAt = true;
      const timer = setTimeout(() => this.jobs.delete(jobId), this.readGraceMs);
      timer.unref?.();
    }
    return { state: view.state, steps: view.steps.slice(-8), answer: view.answer, links: view.links };
  }

  // Waits for a job's end (tests, and a cell's stop).
  async settled(jobId) { await this.running.get(jobId); }
  async close() { await Promise.allSettled([...this.running.values()]); this.jobs.clear(); }

  async run(jobId, text, view) {
    const { BrokerHost, absentPolicy } = this.packages.broker;
    const { Runner, DEFAULT_LIMITS } = this.packages.agent;
    const root = mkdtempSync(join(this.dir, "job-"));
    let watchdog = null;
    let deadline = null;
    let runId = null;
    try {
      // Its own broker, in guest mode, with nothing granted.
      const secretsDir = join(root, "secrets");
      mkdirSync(secretsDir, { mode: 0o700 });
      const ref = (name) => {
        const path = join(secretsDir, `${GUEST_TENANT}-${name}-1.secret`);
        writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600 });
        return { name, path, tenantId: GUEST_TENANT, generation: 1 };
      };
      const agentRef = ref("broker_agent_credential");
      const customerRef = ref("customer_session_key");
      const brokerHost = BrokerHost.open({ stateDir: join(root, "broker"), guest: true, fixtureSites: this.fixtureSites,
        modelAutonomy: (id) => this.catalog.autonomy(id) });
      brokerHost.provisionTenant(GUEST_TENANT, [agentRef, customerRef], { ...absentPolicy(), generation: 1 });
      const job = { id: jobId, text, targets: [], createdAt: new Date(this.now()).toISOString(), source: "customer" };
      await brokerHost.customer(customerRef).registerJob(job);

      const runner = new Runner({
        stateRoot: join(root, "run"), broker: brokerHost.agent(agentRef), model: this.model,
        ...(this.researchModel ? { researchModel: this.researchModel } : {}),
        web: this.web, ...(this.publicRead ? { publicRead: this.publicRead } : {}), catalog: this.catalog, help: guestHelp(),
        agentInstructions: () => ({ job: null, instructions: GUEST_RULES }),
        onStep: (id, tool, args) => { runId = id; view.steps.push(stepText(tool, args)); if (view.steps.length > 50) view.steps.shift(); },
        // The research slot never opens the site browser; a guest job has none to give.
        openTools: async () => { throw new Error("a demo job has no site browser"); },
      });
      const limits = { ...DEFAULT_LIMITS, ...GUEST_LIMIT_PATCH };
      // The run's own clock stops it at maxActiveMinutes; this one also covers a turn that hangs.
      watchdog = setTimeout(() => { if (runId) runner.requestStop(runId); }, (limits.maxActiveMinutes * 60 + 15) * 1000);
      watchdog.unref?.();
      // A hard deadline for the page (Codex review): a first turn that hangs gives no run id to stop; the guest gets an
      // end anyway. The slot stays taken until the run itself ends, and its folder goes then.
      deadline = setTimeout(() => {
        if (view.state === "running") Object.assign(view, { state: "not_done", answer: TIME_LIMIT });
      }, (limits.maxActiveMinutes * 60 + 30) * 1000);
      deadline.unref?.();
      const outcome = await runner.start(job, limits, { browser: false });
      const result = outcome.kind === "terminal" ? outcome.result : null;
      // The runner's "already acted" line follows any outward proposal; on a demo computer every one was refused.
      const answer = (result?.summary ?? "").replace(ACTED_LINE, "").trim() || NOT_FINISHED;
      if (view.state !== "running") return;                  // the deadline answered already
      Object.assign(view, { state: result?.state === "done" ? "done" : "not_done", answer, links: answerLinks(answer) });
      // Kinds only: never the job's text or pages.
      if (view.state !== "done") this.log(`guest job ${jobId} ended ${result?.state ?? `${outcome.kind} ${outcome.suspension?.wait}`}${result?.stop ? ` stop=${result.stop.kind}${result.stop.limit ? `:${result.stop.limit}` : ""}` : ""}`);
    } finally {
      clearTimeout(watchdog);
      clearTimeout(deadline);
      rmSync(root, { recursive: true, force: true });
    }
  }
}

// The desk with the repository's own packages (the cell's guest role; tests pass their own parts).
export async function openGuestDesk(options) {
  const [agent, broker] = await Promise.all([
    import("../../packages/agent/src/index.ts"),
    import("../../packages/broker/src/index.ts"),
  ]);
  return new GuestDesk({ ...options, packages: { agent, broker } });
}
