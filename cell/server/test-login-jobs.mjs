// Lane trust-small item 2: a test login's work never acts on a site. A test login (agent-drivable, scope "agent-test")
// may chat, so its requests start jobs; each such job is marked here before it is registered or queued, and the agent's
// broker the cell hands every part of the run (the runner, app calls, phone calls, rechecks) refuses each outward action
// of a marked job before the broker sees it: no proposal, so no card, no claim and nothing sent, whatever the customer's
// Preview setting is. Reading, browsing and the chat work as for the customer.
//
// The marks live with the cell's sign-in data (/data/login/agent-test/<jobId>.json), one file per job written whole
// (a temp file, fsync, rename) and never removed: a mark outlives its job, queued, paused or resumed after a restart
// (Codex TS-01; a test login starts few jobs). Each ask looks on disk, so nothing cached can be lost. A job that cannot
// be marked does not start; a mark that cannot be looked up counts as marked (Codex TS-02).
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, renameSync, writeSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";

export const TEST_LOGIN_PREVIEW_TEXT = "This was asked from a test sign-in, so Tallis did not do it. Nothing was sent.";
const JOB = /^job_[A-Za-z0-9_-]{1,64}$/;

export class TestLoginJobs {
  constructor({ dataDir = "/data", now = () => Date.now() } = {}) {
    this.dir = join(dataDir, "login", "agent-test");
    this.now = now;
  }

  fileOf(jobId) { return join(this.dir, `${jobId}.json`); }

  // Marked on disk first: a job that cannot be marked does not start (the error reaches the chat's send).
  mark(jobId) {
    if (typeof jobId !== "string" || !JOB.test(jobId)) throw new Error("a test login's job needs a job id");
    const file = this.fileOf(jobId);
    // Only a mark seen on disk is a mark here; a lookup that fails stops the job (Codex review 2, TS-01).
    try {
      lstatSync(file);
      return;
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
    }
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const temporary = `${file}.tmp-${randomBytes(6).toString("hex")}`;
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeSync(fd, `${JSON.stringify({ jobId, at: new Date(this.now()).toISOString() })}\n`);
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(temporary, file);
    const dirFd = openSync(this.dir, "r");
    try { fsyncSync(dirFd); } finally { closeSync(dirFd); }
  }

  // Anything but "no such file" counts as marked: the outward action is refused rather than risked.
  has(jobId) {
    if (typeof jobId !== "string" || !JOB.test(jobId)) return false;
    try {
      lstatSync(this.fileOf(jobId));
      return true;
    } catch (error) {
      return error?.code !== "ENOENT";
    }
  }
}

// The agent's broker as every part of a run sees it: the same broker, except that an outward action of a test login's
// job is refused here (never proposed). The refusal is the broker's own shape, so a run says it plainly and goes on.
export function testLoginBroker(agentBroker, isTestJob) {
  const refuse = () => ({
    id: `p-test-${randomBytes(12).toString("hex")}`,
    verdict: "refuse",
    reason: TEST_LOGIN_PREVIEW_TEXT,
    refusal: { code: "not_allowlisted" },
    policyGeneration: 0,
    expiresAt: new Date().toISOString(),
  });
  // A copy, not a Proxy: the broker client is a frozen object, and a Proxy may not change a frozen property (the cell
  // server failed to start). Methods keep the broker as `this`.
  const wrapped = {};
  for (const [key, value] of Object.entries(agentBroker)) wrapped[key] = typeof value === "function" ? value.bind(agentBroker) : value;
  for (let proto = Object.getPrototypeOf(agentBroker); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      if (key !== "constructor" && !(key in wrapped) && typeof agentBroker[key] === "function") wrapped[key] = agentBroker[key].bind(agentBroker);
    }
  }
  wrapped.propose = async (action) => (isTestJob(action?.jobId) ? refuse() : agentBroker.propose(action));
  return Object.freeze(wrapped);
}
