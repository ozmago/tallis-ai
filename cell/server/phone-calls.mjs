// Phone calls in the cell (lane phone-calls). A run's callBusiness proposes a call and hands the card here; the run
// goes on. The card waits on the tenant volume (calls/pending/<proposalId>.json) until the customer taps Call or No.
// On Call: the broker hears the answer (bound to the card's hash), then this module claims ("attempting" on disk before
// the dial), places the call once through the adapter, follows it for the live line, verifies it (phone.call@1) and
// records the receipt; the result goes into the chat as the receipt and one line. Never redialed: a call this cell did
// not see end is the broker's unknown after a restart, and the pending card is never placed again.
//
// Where things are kept: the card's brief with the pending card (until answered); the transcript in the run's folder
// (runs/<runId>/calls/<attemptId>.json), so it goes with the job's data; the live line in memory only. Text only, no
// audio, ever.
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { lineFor, placeAfterApproval } from "../../packages/phone/src/call.ts";
import { transcriptBytes } from "../../packages/broker/src/phone.ts";
export { callsRoute, isCallsRoute } from "./phone-routes.mjs";

const PROPOSAL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const ATTEMPT = /^a-[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const RUN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const LIVE_KEPT = 20;               // the newest calls the live view lists (memory only)
const LIVE_ENDED_MS = 10 * 60_000;  // an ended call leaves memory after this; its transcript is then read from its run
const LINES_KEPT = 200;

function badRequest(message) { const e = new Error(message); e.statusCode = 400; return e; }
function conflict(message) { const e = new Error(message); e.statusCode = 409; return e; }
const sha256 = (s) => createHash("sha256").update(s, "utf8").digest("hex");

function writePrivate(path, value) {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
  renameSync(tmp, path);
}
function writePrivateText(path, text) {
  mkdirSync(join(path, ".."), { recursive: true, mode: 0o700 });
  const tmp = `${path}.tmp-${process.pid}`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
}
const readJsonOr = (path, fallback) => { try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; } };

export class PhoneCalls {
  // approvalEvent: agent-host's card builder (the card shows what the broker binds); adapter: a PhoneAdapter, or null
  // (then no call is ever placed and the agent is never offered the tool).
  // lang: the customer's language (i18n-es, the cell's LanguageStore), for the desk's own lines in the chat.
  constructor({ stateRoot, agentBroker, customer, eventLog, adapter, approvalEvent, now = () => Date.now(), log = () => {}, lang = () => "en" }) {
    this.lang = () => { try { return lang() ?? "en"; } catch { return "en"; } };
    this.stateRoot = stateRoot;
    this.agentBroker = agentBroker;
    this.customer = customer;
    this.eventLog = eventLog;
    this.adapter = adapter;
    this.approvalEvent = approvalEvent;
    this.now = now;
    this.log = log;
    this.dir = join(stateRoot, "calls", "pending");
    this.live = new Map();          // attemptId -> the live view
    this.callIds = new Map();       // attemptId -> callId (End call)
    this.placing = new Map();       // proposalId -> the promise of its call (tests wait on it)
    // At start (after a restart) and then each minute: an unanswered card past its time closes as expired; a card this
    // process was placing when it stopped is never placed again (the broker made its attempt unknown).
    this.sweep({ restarted: true });
    this.sweeper = setInterval(() => { try { this.sweep(); } catch { /* the next sweep tries again */ } }, 60_000);
    this.sweeper.unref?.();
  }

  get enabled() { return this.adapter !== null && this.adapter !== undefined; }

  close() { clearInterval(this.sweeper); }

  sweep({ restarted = false } = {}) {
    // An ended call's words leave memory after a while (Codex review 7); its run's folder keeps them, with the job.
    for (const [attemptId, v] of this.live) if (v.state === "ended" && v.endedAt && this.now() - v.endedAt > LIVE_ENDED_MS) { this.live.delete(attemptId); this.callIds.delete(attemptId); }
    if (!existsSync(this.dir)) return;
    for (const name of readdirSync(this.dir)) {
      if (!name.endsWith(".json")) continue;
      const p = readJsonOr(join(this.dir, name), null);
      const proposalId = name.slice(0, -5);
      if (!p || !PROPOSAL.test(proposalId)) continue;
      if (p.state === "asking" && Date.parse(p.decision?.expiresAt) <= this.now()) {
        rmSync(join(this.dir, name), { force: true });
        this.eventLog.append({ type: "approval_closed", proposalId, answer: "expired", ...(p.runId ? { runId: p.runId } : {}) });
      } else if (restarted && p.state === "placing" && !this.placing.has(proposalId)) {
        rmSync(join(this.dir, name), { force: true });
        const w = wordsFor(this.lang());
        this.eventLog.append({ type: "agent_message", text: w.cut(p.input?.targetProof?.observed?.name ?? w.business), runId: p.runId });
      }
    }
  }

  // ---- the run's side (Runner deps.phone.card) -------------------------------------------------------------
  // Kept before the card shows, so an answer after a restart still finds it.
  // hours: the opening ranges the run proved on the page, checked again just before the dial (Codex review 4).
  async card({ runId, input, decision, brief, hours }) {
    if (!PROPOSAL.test(String(decision?.id)) || !RUN.test(String(runId))) throw badRequest("the call card is not valid");
    writePrivate(join(this.dir, `${decision.id}.json`), { runId, input, decision, brief, ...(Array.isArray(hours) && hours.length ? { hours } : {}), state: "asking", at: new Date(this.now()).toISOString() });
    this.eventLog.append({ ...this.approvalEvent(decision.id, { input, decision }), runId });
  }

  pending(proposalId) {
    if (!PROPOSAL.test(String(proposalId))) return null;
    return readJsonOr(join(this.dir, `${proposalId}.json`), null);
  }
  has(proposalId) { return this.pending(proposalId) !== null; }

  // ---- the customer's tap (POST /broker/answer, routed here for a call card) --------------------------------
  // An approval must carry the card's hash (approval_needed.actionSha256), as every card's does. A second tap on an
  // answered card is refused: one card, one call.
  async answer({ proposalId, answer, actionSha256 }) {
    const p = this.pending(proposalId);
    if (!p) throw conflict("there is no call card waiting with this id");
    if (p.state !== "asking") throw conflict("this call card was already answered");
    const card = this.eventLog.after(0).findLast((e) => e.type === "approval_needed" && e.proposalId === proposalId);
    const approved = answer === "approved";
    if (approved && (typeof card?.actionSha256 !== "string" || typeof actionSha256 !== "string" || !SHA256.test(actionSha256) || actionSha256 !== card.actionSha256)) {
      throw badRequest("This card does not show the call waiting for approval. Reload the page to see it.");
    }
    // Marked first: a second tap meanwhile is refused here, whatever the broker says.
    writePrivate(join(this.dir, `${proposalId}.json`), { ...p, state: approved ? "placing" : "rejected" });
    try {
      if (approved) await this.customer.answer(proposalId, "approved", actionSha256);
      else await this.customer.answer(proposalId, "rejected");
    } catch (error) {
      writePrivate(join(this.dir, `${proposalId}.json`), p);
      throw error;
    }
    this.eventLog.append({ type: "approval_closed", proposalId, answer: approved ? "approved" : "rejected", ...(p.runId ? { runId: p.runId } : {}) });
    if (!approved) { rmSync(join(this.dir, `${proposalId}.json`), { force: true }); return; }
    const work = this.place(p).catch((error) => this.log(`phone: call ${proposalId} failed: ${error?.message ?? error}`));
    this.placing.set(proposalId, work);
    work.finally(() => this.placing.delete(proposalId));
  }

  // ---- the call -------------------------------------------------------------------------------------------
  async place(p) {
    if (!this.enabled) throw new Error("no phone adapter");
    const proposalId = p.decision.id;
    const view = {
      attemptId: null, proposalId, runId: p.runId, businessName: p.input.targetProof.observed.name, state: "calling", since: this.now(), at: this.now(),
      window: p.brief.window, party: p.brief.party ?? null, name: p.brief.name, lines: [], result: null, endReason: null, agreed: null, outcome: null,
    };
    const deps = {
      broker: this.agentBroker, adapter: this.adapter, now: this.now,
      onEvent: (callId, event, attemptId) => this.follow(view, callId, event, attemptId),
      saveTranscript: async (attemptId, report) => {
        if (!ATTEMPT.test(attemptId)) throw new Error("attempt id is not valid");
        // The same bytes the receipt's transcript hash is made of (Codex review 8).
        const body = transcriptBytes(report.transcript);
        const rel = join("runs", p.runId, "calls", `${attemptId}.json`);
        writePrivateText(join(this.stateRoot, rel), body);
        return { id: `tr-${attemptId}`, path: rel, sha256: sha256(body), bytes: Buffer.byteLength(body) };
      },
    };
    const outcome = await placeAfterApproval(p.input, p.decision, p.brief, deps, p.hours);
    // The card is spent, whatever happened: it is never placed again.
    rmSync(join(this.dir, `${proposalId}.json`), { force: true });
    if (outcome.stage !== "called") {
      const w = wordsFor(this.lang());
      this.eventLog.append({ type: "agent_message", runId: p.runId, text: outcome.code === "closed" ? w.closed(view.businessName) : w.failed });
      return outcome;
    }
    view.attemptId = outcome.receipt.attemptId;
    view.state = "ended";
    view.result = outcome.report.result;
    view.endReason = outcome.report.endReason;
    view.agreed = outcome.report.agreed ?? null;
    view.outcome = outcome.receipt.state;
    view.endedAt = this.now();
    this.remember(view);
    this.eventLog.append({ type: "receipt", receipt: outcome.receipt });
    this.eventLog.append({ type: "agent_message", text: customerLine(outcome, p.brief, view.businessName, this.lang()), runId: p.runId });
    return outcome;
  }

  follow(view, callId, event, attemptId) {
    if (!view.attemptId) { view.attemptId = attemptId; this.callIds.set(attemptId, callId); this.remember(view); }
    view.at = this.now();
    if (event.type === "line") {
      view.lines.push({ who: event.line.who, text: String(event.line.text).slice(0, 2000) });
      if (view.lines.length > LINES_KEPT) view.lines.splice(0, view.lines.length - LINES_KEPT);
      return;
    }
    const state = event.type === "answered" ? "talking" : event.type;
    if (state !== view.state) { view.state = state; view.since = this.now(); }
  }

  remember(view) {
    if (!view.attemptId) return;
    this.live.set(view.attemptId, view);
    while (this.live.size > LIVE_KEPT) this.live.delete(this.live.keys().next().value);
  }

  // GET /chat/calls: the live line and the latest calls this cell placed since it started (memory only).
  view() {
    return [...this.live.values()].reverse().map((v) => ({
      attemptId: v.attemptId, proposalId: v.proposalId, businessName: v.businessName, state: v.state, sinceMs: Math.max(0, this.now() - v.since),
      ...(v.result ? { result: v.result, endReason: v.endReason, outcome: v.outcome } : {}),
      ...(v.agreed ? { agreed: v.agreed } : {}), window: v.window, party: v.party, name: v.name, lines: v.lines,
    }));
  }

  // GET /chat/calls/<attemptId>: one call's transcript after it ended (from the run's folder), or its live view.
  transcript(attemptId) {
    if (!ATTEMPT.test(String(attemptId))) return null;
    const live = this.live.get(attemptId);
    if (live) return { attemptId, lines: live.lines };
    const runs = join(this.stateRoot, "runs");
    if (!existsSync(runs)) return null;
    for (const runId of readdirSync(runs)) {
      const lines = readJsonOr(join(runs, runId, "calls", `${attemptId}.json`), null);
      if (Array.isArray(lines)) return { attemptId, lines: lines.map((l) => ({ who: l.who, text: l.text })) };
    }
    return null;
  }

  // POST /chat/calls/<attemptId>/end: the customer's End call. The call ends "customer ended", needs you.
  async end(attemptId) {
    const callId = this.callIds.get(attemptId);
    const live = this.live.get(attemptId);
    if (!callId || !live || live.state === "ended") throw conflict("this call is not going on");
    await this.adapter.end(callId);
  }

  // POST /phone/webhook: a platform adapter's own events (a platform-free adapter has none: 404).
  async webhook(request, body) {
    if (typeof this.adapter?.webhook !== "function") return { status: 404, body: { error: "not found" } };
    return this.adapter.webhook(request, body);
  }
}




export async function cellPhoneAdapter({ config, fixture, stateRoot }) {
  if (!fixture || config?.phone !== "fixture") return null;
  const { FixtureAdapter, RuleCallModel, SCRIPTS } = await import("../../packages/phone/src/fixture/index.ts");
  mkdirSync(join(stateRoot, "calls"), { recursive: true, mode: 0o700 });
  const script = Object.hasOwn(SCRIPTS, String(config.phoneScript)) ? config.phoneScript : "booking";
  return new FixtureAdapter({ model: new RuleCallModel(), callee: () => SCRIPTS[script], ledgerPath: join(stateRoot, "calls", "placed.txt") });
}

// The desk's own words in the chat, in the customer's language (i18n-es: the cell keeps it; English for any other).
const WORDS = {
  en: {
    cut: (b) => `The call to ${b} was cut off when Tallis restarted. It is never called again by itself. Tell me if it is booked.`,
    closed: (b) => `Not called: ${b} is closed now. Nothing was dialed; ask me again when they are open.`,
    failed: "The call was not made: it could not start. Nothing was dialed.",
    booked: (day, time, party, name, b) => `Booked: ${day} ${time}${party ? `, ${party} people` : ""}, name ${name}. ${b} confirmed it on the call.`,
    unsure: (b, dropped) => `Call to ${b}: not sure it went through (${dropped ? "the line dropped" : "it did not end clearly"}). Tallis will not call again by itself. Tell me if it is booked.`,
    notBooked: (b, next) => `Call to ${b}: not booked. ${next}`,
    next: {
      not_available: "Nothing free in your window. Want another time?", limit: "They asked for something outside your card. Check it and tell me.",
      customer_ended: "You ended the call.", needs_you: "They need you for this one.", do_not_call: "They asked not to be called again, so Tallis never will.",
      wants_person: "They want to talk to a person.", later: "They asked to call back later.", no_answer: "Nobody answered. Want me to try again later?",
      voicemail: "A voicemail answered; no message left. Want me to try again later?", booked: "It could not be confirmed.",
    },
    business: "the business", locale: "en-GB",
  },
  es: {
    cut: (b) => `La llamada a ${b} se cortó al reiniciarse Tallis. No se vuelve a llamar sola. Dime si quedó reservado.`,
    closed: (b) => `No se llamó: ${b} está cerrado ahora. No se marcó nada; pídemelo otra vez cuando abran.`,
    failed: "No se hizo la llamada: no pudo empezar. No se marcó nada.",
    booked: (day, time, party, name, b) => `Reservado: ${day} ${time}${party ? `, ${party} personas` : ""}, a nombre de ${name}. ${b} lo confirmó en la llamada.`,
    unsure: (b, dropped) => `Llamada a ${b}: no está claro si salió bien (${dropped ? "se cortó la línea" : "no terminó con claridad"}). Tallis no volverá a llamar sola. Dime si quedó reservado.`,
    notBooked: (b, next) => `Llamada a ${b}: sin reserva. ${next}`,
    next: {
      not_available: "No hay nada libre en tu horario. ¿Pruebo otra hora?", limit: "Pidieron algo fuera de tu tarjeta. Revísalo y dímelo.",
      customer_ended: "Colgaste la llamada.", needs_you: "Para esto te necesitan a ti.", do_not_call: "Pidieron que no volvamos a llamar, así que Tallis no lo hará.",
      wants_person: "Quieren hablar con una persona.", later: "Pidieron volver a llamar más tarde.", no_answer: "Nadie contestó. ¿Lo intento más tarde?",
      voicemail: "Contestó un buzón de voz; no dejé mensaje. ¿Lo intento más tarde?", booked: "No se pudo confirmar.",
    },
    business: "el negocio", locale: "es-ES",
  },
};
export const wordsFor = (lang) => WORDS[lang] ?? WORDS.en;

// The line the customer reads in the chat after a call: what happened, in one line, with one next step.
export function customerLine(outcome, brief, businessName, lang = "en") {
  const w = wordsFor(lang);
  const r = outcome.report;
  const day = new Date(`${brief.window.day}T12:00:00Z`).toLocaleDateString(w.locale, { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  if (outcome.receipt.state === "done" && r.agreed) return w.booked(day, r.agreed.time, r.agreed.party, brief.name, businessName);
  if (outcome.receipt.state === "unknown") return w.unsure(businessName, r.endReason === "dropped");
  const key = r.result === "needs_you" ? (r.endReason === "limit" || r.endReason === "customer_ended" ? r.endReason : "needs_you")
    : r.result === "wants_person" && r.endReason === "do_not_call" ? "do_not_call" : r.result;
  return w.notBooked(businessName, w.next[key] ?? "");
}

export { lineFor };
