// A change on the customer's connected calendar or files (google-connect lane), or a mail sent from their account
// (gmail-send lane: its receipt is the send's message id and the headers sent), card first (decision 48). The agent
// only proposes (packages/agent/src/account/change.ts builds the exact request); this file keeps it, shows its card,
// and makes it once on the customer's Approve. Jev A 1.0: card then cell, with this ledger until the broker has a kind
// for it (the integrator's question Q1). The trust rules, as the broker keeps them for page actions:
//   - nothing runs without the customer's Approve on this very card (the card's hash must match the request kept);
//   - the tenant's stop latch is read before the call; only an explicit "not stopped" lets it run (review F4);
//   - the card is bound to the account connected when it was made: after a reconnect it never runs (review F1);
//   - the claim is a file made with O_EXCL, so two answers (two processes) never both make the call (review F3);
//   - "attempting" is written durably BEFORE the one call; at start every "attempting" becomes "unknown";
//   - the call is never retried; an outcome is decided only by reading the account back (the proof), and an unknown
//     stays unknown (the card says to check it; Tallis never sends it again);
//   - one answer per card: a second tap, or another device, gets the same result.
// Kept in /data/account/changes/<changeId>.json (mode 600): the request (event or file words, never a token).
import { closeSync, existsSync, openSync, readdirSync, readFileSync, writeFileSync, fsyncSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { readJsonFile, writePrivate } from "./site-connect.mjs";
import { executeChange, requestSha256, verifyChange } from "../../packages/agent/src/account/change.ts";

const ID = /^chg_[0-9a-f]{24}$/;
const TTL_MS = 24 * 3600_000;
const MAX_OPEN = 20;

// Which grant a card was made with (the refresh token's hash, never the token).
const grantFp = (grant) => createHash("sha256").update(String(grant.refreshToken)).digest("hex").slice(0, 16);
export const mayMail = (grant) => (grant?.scopes ?? []).some((s) => String(s).endsWith("/gmail.send"));
// The card's last words, per service: a mail is "sent", anything else "changed".
const nothing = (rec) => (rec.service === "mail" ? "Nothing was sent." : "Nothing was changed.");

// Allocation ids and credential rotation cannot turn an uncertain effect into a new action.
function effectHash(request) {
  const { changeId: _allocation, ...body } = request;
  const normalized = body.kind === "mail.send" ? { ...body, to: body.to.map(p => p.toLowerCase()).sort(), text: body.text.replace(/\r\n?/g, "\n") } : body;
  return requestSha256(normalized);
}

export class AccountChangeError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

export class AccountChanges {
  constructor({ dataDir = "/data", connect, status = async () => ({ stopped: true }), eventLog = null, now = () => Date.now(), agentOf = () => ({}), authority = null } = {}) {
    this.dir = join(dataDir, "account", "changes");
    this.connect = connect;          // AccountConnect: apis() for the grant kept now
    this.status = status;            // the broker's status (the stop latch)
    this.eventLog = eventLog;
    this.now = now;
    this.authority = authority;
    this.agentOf = agentOf;          // (runId) => { agentId, chatId } for the card's chat
    this.answering = new Map();
    this.recover();
  }

  path(id) { return join(this.dir, `${id}.json`); }
  read(id) { return ID.test(String(id)) ? readJsonFile(this.path(id), null) : null; }
  write(rec) { writePrivate(this.path(rec.changeId), `${JSON.stringify(rec)}\n`); }

  // A process that died between "attempting" and its outcome: unknown, never retried (the card says to check).
  recover() {
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      const rec = readJsonFile(join(this.dir, name), null);
      // A claim made before "attempting" was written (a crash between them) counts as an attempt too.
      const claimed = rec?.state === "open" && existsSync(join(this.dir, `${rec.changeId}.claim`));
      if (rec?.state !== "attempting" && !claimed) continue;
      rec.state = "unknown";
      rec.why = "Tallis stopped while it made this change";
      rec.settledAt = new Date(this.now()).toISOString();
      this.write(rec);
      this.close(rec);
    }
  }

  openCount() {
    if (!existsSync(this.dir)) return 0;
    return readdirSync(this.dir).filter(n => { const r = readJsonFile(join(this.dir, n), null); return r && ["open", "scope"].includes(r.state) && Date.parse(r.expiresAt) > this.now(); }).length;
  }

  scopeStep(rec) {
    const mail = rec.request.kind === "mail.send";
    const recipients = mail ? rec.request.to.map(person => ({ person: person.toLowerCase(), targetUrl: `mailto:${encodeURIComponent(person.toLowerCase())}` })) : undefined;
    const actionSha256 = requestSha256({ requestSha256: rec.requestSha256, operation: rec.op, action: rec.action, service: rec.service, accountFingerprint: rec.grantFp, jobId: rec.jobId, runId: rec.runId });
    return { id: `acstep_${requestSha256({ changeId: rec.changeId, jobId: rec.jobId, runId: rec.runId })}`, kind: mail ? "message" : "change",
      site: mail ? "mailto:" : "mcp://account", targetUrl: mail ? `mailto:${encodeURIComponent(rec.request.to.map(p => p.toLowerCase()).join(','))}` : `mcp://account/${rec.service}`,
      actionSha256, account: rec.account, ...(recipients ? { recipients } : {}) };
  }

  // packages/agent AccountChangeSink.propose: keeps the change and shows its card. The run goes on at once.
  async propose({ runId, jobId, change }) {
    // The server clock and durable card/claim establish no-effect expiry, never tool arguments.
    if (existsSync(this.dir)) for (const name of readdirSync(this.dir)) {
      const old = readJsonFile(join(this.dir, name), null);
      if (!old || !["open", "expired", "rejected"].includes(old.state)) continue;
      if (old.state === "open" && Date.parse(old.expiresAt) <= this.now() && this.claimNoEffect(old, "expired")) {
        old.state = "expired"; old.why = `The card expired. ${nothing(old)}`; old.settledAt = new Date(this.now()).toISOString();
        this.write(old); this.close(old);
      }
      await this.releaseHold(old);
    }
    if (!change || !ID.test(String(change.changeId)) || requestSha256(change.request) !== change.requestSha256) return { refused: "the change could not be checked" };
    const grant = this.connect?.grant?.();
    if (!grant) return { refused: "the account is not connected now" };
    // gmail-send: only with the send permission granted; the card names the address it sends from.
    if (change.service === "mail" && !mayMail(grant)) return { refused: "the account did not allow sending mail; the customer can connect again and allow it" };
    if (!this.authority?.check || !this.authority?.live || !this.authority.live(runId, jobId)) return { refused: "this task's authority could not be checked; leave this step out and continue" };
    const shape = { "mail.send": ["mail", "send_mail", "create"], "event.insert": ["calendar", "create_event", "create"], "event.patch": ["calendar", "move_event", "update"], "event.delete": ["calendar", "delete_event", "delete"], "doc.create": ["files", "create_doc", "create"], "file.trash": ["files", "trash_file", "delete"] }[change.request.kind];
    if (!shape || shape[0] !== change.service || shape[1] !== change.action || shape[2] !== change.op || change.request.changeId !== change.changeId) return { refused: "the requested operation could not be checked; leave this step out" };
    const { changeId: _allocation, ...semanticRequest } = change.request;
    const effect = effectHash(change.request);
    const semantic = requestSha256({ runId, jobId, request: semanticRequest, accountFingerprint: grantFp(grant) });
    const records = existsSync(this.dir) ? readdirSync(this.dir).filter(n => ID.test(n.replace(/\.json$/, ''))).map(n => readJsonFile(join(this.dir, n), null)).filter(Boolean) : [];
    // Unshown requests only need to survive while their originating job can use a late answer.
    // Retain their record, but never let ended jobs consume the visible/open-card limit forever.
    for (const r of records) if (r.state === "scope" && (Date.parse(r.expiresAt) <= this.now() || !this.authority.live(r.runId, r.jobId))) {
      r.state = "scope_expired"; this.write(r);
    }
    const uncertain = records.some(r => {
      if (!["attempting", "unknown"].includes(r.state)) return false;
      return effectHash(r.request) === effect;
    });
    if (uncertain) return { refused: "an earlier attempt may have happened; check its card or your account, and never send it again" };
    const pending = records.find(r => r.semantic === semantic && ["scope", "open"].includes(r.state) && Date.parse(r.expiresAt) > this.now());
    if (pending?.state === "open") return { proposalId: pending.changeId };
    if (!pending && this.openCount() >= MAX_OPEN) return { refused: "too many change cards wait for the customer" };
    if (pending) change = { ...pending, changeId: pending.changeId };
    if (change.service === "mail" && grant.email && !change.lines.includes(`From ${grant.email}`)) change = { ...change, lines: [...change.lines, `From ${grant.email}`] };
    const rec = {
      semantic, effect, account: grant.email ?? "connected account", grantFp: grantFp(grant),
      changeId: change.changeId, runId, jobId, state: "scope", action: change.action, service: change.service, op: change.op,
      title: String(change.title).slice(0, 200), lines: change.lines.map((l) => String(l).slice(0, 300)).slice(0, 6),
      ...(typeof change.body === "string" ? { body: change.body.slice(0, 50_000) } : {}),
      request: change.request, requestSha256: change.requestSha256, timeZone: change.timeZone,
      createdAt: new Date(this.now()).toISOString(), expiresAt: new Date(this.now() + TTL_MS).toISOString(),
    };
    const step = this.scopeStep(rec);
    this.write(rec); // exact pending request survives a late Yes/retry; no action card exists yet
    let scope;
    try { scope = await this.authority.check(jobId, step); } catch { return { refused: "this task's authority could not be checked; leave this step out and continue" }; }
    if (scope.status !== "allowed") {
      if (scope.questionId) {
        const askId = `pask_${createHash("sha256").update(scope.questionId).digest("hex").slice(0, 32)}`;
        this.authority.ask?.({ runId, jobId, askId, authorityQuestionId: scope.questionId, words: scope.question?.words ?? "Use the connected account", site: scope.question?.site ?? step.site });
      }
      return { refused: "this step was left out; the task can continue without it", authority: { result: scope, step } };
    }
    if (!this.authority.live(runId, jobId)) return { refused: "this task ended; ask again if you want the step" };
    const latest = this.read(rec.changeId);
    if (latest?.state === "open") return { proposalId: latest.changeId };
    Object.assign(rec, { state: "open", authorityStep: step });
    this.write(rec);
    this.eventLog?.append({ type: "account_change_proposed", change: this.card(rec), ...this.agentOf(runId) });
    return { proposalId: rec.changeId };
  }

  // What the chat shows: the words, never the request itself.
  card(rec) {
    return {
      changeId: rec.changeId, runId: rec.runId, action: rec.action, service: rec.service, op: rec.op, title: rec.title, lines: rec.lines, ...(rec.body ? { body: rec.body } : {}),
      cardSha256: rec.requestSha256, expiresAt: rec.expiresAt,
    };
  }
  result(rec) {
    return { changeId: rec.changeId, state: rec.state, ...(rec.proof ? { proof: rec.proof } : {}), ...(rec.receipt ? { receipt: rec.receipt } : {}), ...(rec.why ? { why: rec.why } : {}) };
  }
  close(rec) {
    this.eventLog?.append({ type: "account_change_closed", ...this.result(rec), ...this.agentOf(rec.runId) });
  }

  // POST /account/changes/<id>/answer { answer: "approved" | "rejected", cardSha256 }.
  async answer(id, body = {}) {
    const running = this.answering.get(id);
    if (running) return running;
    const pending = this.answerOnce(id, body).finally(() => this.answering.delete(id));
    this.answering.set(id, pending);
    return pending;
  }

  claimNoEffect(rec, state) {
    let fd;
    try {
      fd = openSync(join(this.dir, `${rec.changeId}.claim`), "wx", 0o600);
      writeFileSync(fd, `no-effect:${state}`); fsyncSync(fd);
      return true;
    } catch { return false; }
    finally { if (fd !== undefined) closeSync(fd); }
  }

  async releaseHold(rec) {
    // Only durable customer rejection / no-effect expiry, never an agent claim or unknown effect.
    if (!["rejected", "expired"].includes(rec.state) || !rec.authorityStep) return;
    try { if (readFileSync(join(this.dir, `${rec.changeId}.claim`), 'utf8') !== `no-effect:${rec.state}`) return; } catch { return; }
    await this.authority?.release?.(rec.jobId, rec.authorityStep.id, rec.authorityStep.actionSha256, rec.state);
  }

  async answerOnce(id, body) {
    const rec = this.read(id);
    if (!rec) throw new AccountChangeError(404, "There is no such card.");
    if (rec.state !== "open") { await this.releaseHold(rec); return this.result(rec); }       // answered before: the same answer again
    const settle = async (state, extra = {}) => {
      if (rec.state !== "attempting" && !this.claimNoEffect(rec, state)) return this.result(this.read(id) ?? rec);
      Object.assign(rec, { state, settledAt: new Date(this.now()).toISOString(), ...extra });
      this.write(rec);
      this.close(rec);
      await this.releaseHold(rec);
      return this.result(rec);
    };
    const none = nothing(rec);
    if (Date.parse(rec.expiresAt) <= this.now()) return settle("expired", { why: `The card expired. ${none}` });
    if (body.answer === "rejected") return settle("rejected", { why: `Not approved. ${none}` });
    if (body.answer !== "approved") throw new AccountChangeError(400, "Answer approved or rejected.");
    // Only this card's request: the hash the chat showed must be the one kept (a card from an older request never runs).
    if (body.cardSha256 !== rec.requestSha256 || requestSha256(rec.request) !== rec.requestSha256) throw new AccountChangeError(409, `This card changed. ${none}`);
    const status = await this.status().catch(() => null);
    if (status?.stopped !== false) return settle("not_done", { why: `Tallis is stopped. ${none}` });
    const grant = this.connect.grant();
    const apis = this.connect.apis();
    if (!grant || !apis) return settle("not_done", { why: `Your account is not connected. ${none}` });
    if (grantFp(grant) !== rec.grantFp) return settle("not_done", { why: `Your account was connected again since this card. ${none}` });
    if (rec.service === "mail" && !mayMail(grant)) return settle("not_done", { why: `Sending mail is not allowed now. ${none}` });
    // An action-card tap never grants scope. The durable accepted envelope must still match;
    // rechecking its spent token returns skip with no question only for an existing reservation.
    if (!this.authority?.check || !rec.authorityStep || JSON.stringify(this.scopeStep(rec)) !== JSON.stringify(rec.authorityStep)) return settle("not_done", { why: `This task's permission could not be checked. ${none}` });
    let scope;
    try { scope = await this.authority.check(rec.jobId, rec.authorityStep); } catch { scope = null; }
    if (scope?.status !== "skip" || scope.questionId) return settle("not_done", { why: `This task's permission could not be checked. ${none}` });
    const finalStatus = await this.status().catch(() => null);
    if (finalStatus?.stopped !== false) return settle("not_done", { why: `Tallis is stopped. ${none}` });
    // The broker call may yield: refresh the durable card/account after it, before the claim.
    const current = this.read(id);
    if (!current || current.state !== "open") return current ? this.result(current) : { changeId: id, state: "not_done" };
    if (Date.parse(current.expiresAt) <= this.now()) return settle("expired", { why: `The card expired. ${none}` });
    const currentGrant = this.connect.grant();
    if (!currentGrant || grantFp(currentGrant) !== rec.grantFp || (currentGrant.email ?? "connected account") !== rec.account
      || current.requestSha256 !== rec.requestSha256 || requestSha256(current.request) !== rec.requestSha256
      || JSON.stringify(this.scopeStep(current)) !== JSON.stringify(rec.authorityStep)) return settle("not_done", { why: `This task's account or request changed. ${none}` });
    const uncertainNow = readdirSync(this.dir).filter(n => ID.test(n.replace(/\.json$/, ''))).map(n => readJsonFile(join(this.dir, n), null)).some(r => {
      if (!r || r.changeId === rec.changeId || !["attempting", "unknown"].includes(r.state)) return false;
      return effectHash(r.request) === rec.effect;
    });
    if (uncertainNow) return settle("not_done", { why: `An earlier attempt may have happened. Check your account; do not repeat it. ${none}` });
    // The claim: one file made with O_EXCL, whoever answers. A second answer finds it and makes no call.
    try { closeSync(openSync(join(this.dir, `${rec.changeId}.claim`), "wx", 0o600)); }
    catch { return this.result(this.read(id) ?? rec); }
    // Durable before the call: a crash from here on leaves "unknown", never a second call.
    rec.state = "attempting";
    rec.claimedAt = new Date(this.now()).toISOString();
    this.write(rec);
    let itemId = null;
    let sent;
    let callError = null;
    try { ({ itemId, sent } = await executeChange(apis, rec.request)); } catch (error) { callError = error; }
    const outcome = await verifyChange(apis, rec.timeZone, rec.request, itemId, sent);
    // A mail: only a 400 or 403 says it was not sent. A 429 can come after the message was taken (a sending limit), so
    // it stays unknown (review).
    const refused = rec.service === "mail" ? [400, 403] : [400, 403, 404, 409, 410, 412];
    const refusedCall = callError && refused.includes(Number(callError?.status ?? callError?.response?.status));
    if (outcome.state === "done") return settle("done", { itemId: outcome.itemId ?? itemId, proof: outcome.proof, ...(outcome.receipt ? { receipt: outcome.receipt } : {}) });
    // The account says it did not happen: not done. A refused call (412: the event changed since the card) says why.
    // A call that failed without a clear refusal (a lost reply, a 5xx) may still land: a read that does not show it yet
    // is not proof that it did not happen, so it stays unknown. A mail is never read back: only a refusal is not done.
    if (outcome.state === "not_done" && (!callError || refusedCall)) {
      const why = Number(callError?.status ?? callError?.response?.status) === 412 ? `It changed since the card was made. ${none}` : `Not done: ${outcome.why}. ${none}`;
      return settle("not_done", { why });
    }
    if (rec.service === "mail") return settle("unknown", { why: "Tallis could not tell if it was sent. Check your Sent folder; Tallis will not send it again." });
    return settle("unknown", { why: refusedCall ? "Your account refused it, and Tallis could not read it back. Check it there." : "Tallis could not tell if it happened. Check it in your account; Tallis will not try again." });
  }
}

// ------------------------------------------------------------------ routes (server.mjs)
export const isAccountChangeRoute = (pathname) => /^\/account\/changes\/[^/]+\/answer$/.test(pathname);

export async function accountChangeRoute(request, response, url, changes, readJson, send) {
  if (changes === null) return send(response, 404, { error: "not set up in this cell" });
  if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
  const id = url.pathname.split("/")[3];
  try {
    const body = await readJson(request, 1024);
    return send(response, 200, await changes.answer(id, body ?? {}));
  } catch (error) {
    if (error instanceof AccountChangeError) return send(response, error.status, { error: error.message });
    if (Number.isInteger(error?.statusCode)) throw error;
    return send(response, 500, { error: "Tallis could not finish this step. Try again." });
  }
}
