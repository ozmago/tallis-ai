// done-means-done lane: what the server's health check needs to know about this cell's outward actions, in its /health:
// counts, kinds and attempt ids only, never a target, a text, a hash or a page. The customer's words: "It told me it was
// done, and it wasn't." Computed here, in the cell, as beta-watch's runs block is (run-watch.mjs; Jev 0.98 for this over
// the server reading /data/broker): the receipts come through the broker's customer socket, the proofs from <stateRoot>/
// proofs (packages/browser proof.ts).
//
// One row per attempt, its latest receipt (an unknown later settled by a recheck is one row).
//   done          rows that ended done
//   pictured      ...with a proof picture (the share the lane measures)
//   byCustomer    ...that the customer marked done themselves: no proof expected, never a false done (my call; Jev 0.28)
//   noProof       ...that Tallis called done (verifier, recheck, startup) with no proof kept at all: a false done until
//                 shown otherwise; flagged "no_proof" (a minute's grace for the proof's write). A proof with the page's
//                 address and no picture is a proof (contract 7t): done, not pictured, not flagged.
//   secondClaims  a later attempt of the same send after one that went out or may have (done or unknown); flagged
//                 "second_claim" (a double send, or a retry of an unknown). The same send (Jev 0.74, Codex review 5):
//                 an invitation, with or without a note, to the same target; a message with the same text to the same
//                 target; an upload of the same file to the same target. web.other is left out: two changes on one page
//                 are normal and its receipt does not hold the form; a row without its text or file hash is never grouped.
//                 Claims are ordered by their first receipt (a receipt holds no claim time; one of the two is named).
// week holds the rows that ended in the last 7 days, total every row since the measure began (the lane's first 50
// actions); flags the week's, newest first. The measure begins on 2026-10-15, the first whole day with proofs on every
// cell (CHANGELOG 2026-10-14), by an attempt's first receipt (Codex review 4): an older attempt has no proof because
// proofs did not exist yet, not because it was a false done.
import { lstatSync, readFileSync } from "node:fs";

import { proofPaths, readProof } from "../../packages/browser/src/proof.ts";

export const ACTION_DAYS = 7;
export const MEASURE_SINCE = "2026-10-15T00:00:00Z";
const DAY_MS = 86_400_000;
const PROOF_GRACE_MS = 60_000;
const MAX_LISTED = 200;
const TIMEOUT_MS = 5_000;
// The broker's attempt id: "a-" and the proposal id "p-<uuid>" (packages/broker store.ts attemptIdFor). Any other id is
// not listed or read (Codex review 1: an id is never a carrier for text).
export const ATTEMPT_ID = /^a-p-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KINDS = ["linkedin.connect", "linkedin.connect_note", "linkedin.message", "web.other", "web.upload"];
const SHA = /^[0-9a-f]{64}$/;
// Proof files are read only when plain and small (Codex review 2: never a FIFO, a link or a huge file under /health).
const MAX_JSON = 64 * 1024;
const MAX_PNG = 8 * 1024 * 1024;

const zero = () => ({ done: 0, pictured: 0, byCustomer: 0, noProof: 0, secondClaims: 0 });

function plainFile(path, max) {
  try { const st = lstatSync(path); return st.isFile() && st.size <= max ? st : null; } catch { return null; }
}

// The same send's key, or null when this row is never grouped.
function sendKey(r) {
  const target = typeof r.target === "string" ? r.target : null;
  if (!target) return null;
  if (r.kind === "linkedin.connect" || r.kind === "linkedin.connect_note") return JSON.stringify(["invite", target]);
  if (r.kind === "linkedin.message") return SHA.test(r.textSha256 ?? "") ? JSON.stringify(["message", target, r.textSha256]) : null;
  if (r.kind === "web.upload") return SHA.test(r.fileSha256 ?? "") ? JSON.stringify(["upload", target, r.fileSha256]) : null;
  return null;
}

export class ActionWatch {
  // receipts: () => Promise<Receipt[]> (the customer broker client's receipts()).
  constructor({ stateRoot, receipts, timeoutMs = TIMEOUT_MS }) {
    this.stateRoot = stateRoot;
    this.receipts = receipts;
    this.timeoutMs = timeoutMs;
    this.proofs = new Map();       // attemptId -> { sig, found }: read again when either file changed (Codex review 6)
  }

  // { pictured } when a proof is kept for this attempt, else null.
  proofOf(attemptId) {
    const paths = proofPaths(this.stateRoot, attemptId);
    const json = plainFile(paths.json, MAX_JSON);
    if (!json) { this.proofs.delete(attemptId); return null; }
    let png = null;
    try { png = lstatSync(paths.png); } catch { png = null; }
    if (png && !(png.isFile() && png.size <= MAX_PNG)) png = "bad";
    const sig = `${json.mtimeMs}/${json.size}/${png === "bad" ? "bad" : png ? `${png.mtimeMs}/${png.size}` : "none"}`;
    const known = this.proofs.get(attemptId);
    if (known?.sig === sig) return known.found;
    let found = null;
    if (png === "bad") {
      // Never read a picture that is not a small plain file: the record alone (its address) is a proof, not pictured.
      try {
        const r = JSON.parse(readFileSync(paths.json, "utf8"));
        found = r?.attemptId === attemptId && typeof r.url === "string" ? { pictured: false } : null;
      } catch { found = null; }
    } else {
      try { const view = readProof(this.stateRoot, attemptId); found = view ? { pictured: Boolean(view.image) } : null; } catch { found = null; }
    }
    this.proofs.set(attemptId, { sig, found });
    return found;
  }

  // The actions block, or null when the broker did not answer (never stops /health).
  async summary(now = Date.now()) {
    let list;
    try {
      let timer;
      const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timeout")), this.timeoutMs); });
      try { list = await Promise.race([Promise.resolve().then(() => this.receipts()), late]); } finally { clearTimeout(timer); }
    } catch { return null; }
    if (!Array.isArray(list)) return null;

    // The latest receipt per attempt, and its first (the attempt's start: its order among claims and the measure).
    const rows = new Map();
    for (const r of list) {
      if (!ATTEMPT_ID.test(r?.attemptId ?? "") || typeof r.state !== "string") continue;
      const at = Date.parse(r.at ?? "");
      if (!Number.isFinite(at) || at > now) continue;
      const row = rows.get(r.attemptId);
      if (!row) rows.set(r.attemptId, { first: at, last: at, r });
      else {
        row.first = Math.min(row.first, at);
        if (at >= row.last) { row.last = at; row.r = r; }
      }
    }
    const begin = Date.parse(MEASURE_SINCE);
    for (const [id, row] of rows) if (row.first < begin) rows.delete(id);

    const since = now - ACTION_DAYS * DAY_MS;
    const week = zero();
    const total = zero();
    const flags = [];
    const count = (row, key) => { total[key] += 1; if (row.last >= since) week[key] += 1; };
    const flag = (row, name) => {
      if (row.last < since) return;
      flags.push({ attemptId: row.r.attemptId, flag: name, kind: KINDS.includes(row.r.kind) ? row.r.kind : "other", at: row.last });
    };

    for (const row of rows.values()) {
      if (row.r.state !== "done") continue;
      count(row, "done");
      if (row.r.settledBy === "customer") { count(row, "byCustomer"); continue; }
      const proof = this.proofOf(row.r.attemptId);
      if (proof?.pictured) count(row, "pictured");
      if (!proof && now - row.last > PROOF_GRACE_MS) { count(row, "noProof"); flag(row, "no_proof"); }
    }

    // The same send claimed again after a claim that went out or may have.
    const sends = new Map();
    for (const row of rows.values()) {
      if (row.r.state !== "done" && row.r.state !== "unknown") continue;
      const key = sendKey(row.r);
      if (key === null) continue;
      const same = sends.get(key) ?? [];
      same.push(row);
      sends.set(key, same);
    }
    for (const same of sends.values()) {
      same.sort((a, b) => a.first - b.first || a.r.attemptId.localeCompare(b.r.attemptId));
      for (const row of same.slice(1)) { count(row, "secondClaims"); flag(row, "second_claim"); }
    }

    flags.sort((a, b) => b.at - a.at || a.attemptId.localeCompare(b.attemptId));
    return {
      days: ACTION_DAYS, since: MEASURE_SINCE.slice(0, 10), week, total,
      flags: flags.slice(0, MAX_LISTED).map(({ attemptId, flag: name, kind }) => ({ attemptId, flag: name, kind })),
    };
  }
}
