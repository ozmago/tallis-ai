













import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { widens } from "../../packages/agent/src/instructions.ts";
import { localizeBody } from "./i18n.mjs";

export const FIRST_AGENT = "a1";
// lane chats (7m): an event with no chatId is c1 of its agent (chats.mjs owns the chats; the id lives here so the index
// below needs no import cycle).
export const FIRST_CHAT = "c1";
// Visible agents per tenant. Hidden ones do not count (a delete makes room), but at most MAX_STORED are ever kept, so
// the file cannot grow without end (the lane's own call: Jev 0.55 for counting hidden ones too). round5-fixes (Jev 0.83):
// 200, and a full list drops its oldest hidden agent first, so a new agent is never refused while fewer than 5 show.
export const MAX_AGENTS = 5;
export const MAX_STORED = 200;
export const MAX_NAME = 40;
export const AGENT_ID = /^a[1-9][0-9]{0,2}$/;
export const AGENTS_FULL_TEXT = `You already have ${MAX_AGENTS} agents. Delete one before you start another.`;
export const BAD_NAME_TEXT = `A name is 1 to ${MAX_NAME} characters of plain text.`;
export const LAST_AGENT_TEXT = "This is your only agent, so it stays.";
export const FIRST_AGENT_TEXT = "Agent 1 gets the requests you send by email, so it stays. You can rename it.";
export const AGENT_BUSY_TEXT = "This agent is working or has a request waiting. Delete it when that is done.";
export const NO_AGENT_TEXT = "There is no agent with this id.";
export const OTHER_AGENT_TEXT = "This message was already sent to another agent. Send it again as a new message.";






export const MAX_JOB = 200;
export const MAX_INSTRUCTION = 300;
export const MAX_INSTRUCTIONS = 20;
export const BAD_JOB_TEXT = `A job is up to ${MAX_JOB} characters.`;
export const BAD_INSTRUCTION_TEXT = `An instruction is up to ${MAX_INSTRUCTION} characters.`;
export const TOO_MANY_INSTRUCTIONS_TEXT = `At most ${MAX_INSTRUCTIONS} instructions. Remove one first.`;
export const WIDENING_JOB_TEXT = "Tallis always asks before it sends, buys, posts or deletes. Say what this agent is for.";
export const NOT_FOLLOWED_TEXT = "Not followed: Tallis always asks before it sends, buys, posts or deletes.";
export const NOT_OFFERED_TEXT = "This model is not offered.";
// agent-browsers part 2: an agent's own sign-ins (its own browser profile), a paid upgrade on per tenant by the
// agent-profiles flag. Never Agent 1 (the cell's own profile is its), never while its job uses the browser.
export const PROFILES_OFF_TEXT = "Separate sign-ins are not on for your plan.";
export const PROFILE_FIRST_TEXT = "Agent 1 uses your browser's own sign-ins.";
export const PROFILE_BUSY_TEXT = "This agent is using the browser. Change this when it is done.";

// One line of plain text (controls and separators become spaces, spaces folded), "" when blank; null when longer than max.
function plainLine(value, max) {
  if (typeof value !== "string") return null;
  const line = value.replace(/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim();
  return Array.from(line).length > max ? null : line;
}

// The instruction lines as saved: blank and repeated ones (letter case aside) dropped, in the customer's order.
function instructionLines(values) {
  if (!Array.isArray(values)) throw failure(400, BAD_INSTRUCTION_TEXT);
  const lines = [];
  for (const value of values) {
    const line = plainLine(value, MAX_INSTRUCTION);
    if (line === null) throw failure(400, BAD_INSTRUCTION_TEXT);
    if (line && !lines.some((kept) => kept.toLowerCase() === line.toLowerCase())) lines.push(line);
  }
  if (lines.length > MAX_INSTRUCTIONS) throw failure(409, TOO_MANY_INSTRUCTIONS_TEXT);
  return lines;
}

// model-choice lane: the model an agent runs on, kept only while it is offered (it passed our act and chat evals). A
// pick of a model no longer offered is kept in the file but not used and not shown: the agent runs the cell's own.
export const MODEL_ID = /^[a-z0-9][a-z0-9._-]{0,63}\/[a-z0-9][a-z0-9.:_-]{0,95}$/i;

// The customer's view of one agent: as before when nothing is set (contract 7r is additive).
function viewOf(agent, offered = () => false) {
  return {
    id: agent.id, name: agent.name, createdAt: agent.createdAt,
    ...(agent.job && !widens(agent.job) ? { job: agent.job } : {}),
    ...(agent.instructions?.length ? { instructions: agent.instructions.map((text) => (widens(text) ? { text, followed: false, why: NOT_FOLLOWED_TEXT } : { text, followed: true })) } : {}),
    ...(agent.modelId && offered(agent.modelId) ? { modelId: agent.modelId } : {}),
    ...(agent.ownProfile === true ? { ownProfile: true } : {}),
  };
}

// Control, format (bidi included), line and paragraph separators: never part of a name.
const NOT_PLAIN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/u;

// The name as saved (trimmed), or null when it is not 1 to 40 characters of plain text.
export function agentName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > MAX_NAME || NOT_PLAIN.test(name)) return null;
  return name;
}

function failure(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

const numberOf = (id) => Number(id.slice(1));
// A hidden agent can come back for 24 h (lane undo); after that it may leave the stored list (dropExpired).
const EXPIRED_HIDDEN_MS = 24 * 3600_000;

export class AgentStore {
  // `reserved()`: agent ids the cell has used anywhere (the event log, the queue). A new agent never gets one of them,
  // even when this file was lost or could not be read, so it never inherits an old conversation (review NA-05).
  // `offered(modelId)` (model-choice lane): may an agent run on this model now; absent: no model is offered.
  constructor({ path, now = () => Date.now(), warn = (line) => process.stderr.write(`${line}\n`), reserved = () => [], offered = () => false }) {
    this.path = path;
    this.offered = offered;
    this.now = now;
    this.reserved = reserved;
    this.agents = this.load(warn);
  }

  // The saved list, each entry checked; a missing or unreadable file is a tenant with only Agent 1 (said once, never
  // its content). Agent 1 always exists, even if a hand-edited file lost it.
  load(warn) {
    let saved = [];
    if (existsSync(this.path)) {
      try {
        const parsed = JSON.parse(readFileSync(this.path, "utf8"));
        saved = Array.isArray(parsed?.agents) ? parsed.agents : [];
      } catch {
        warn("agents: the saved agents could not be read; Agent 1 only until the next change");
      }
    }
    const seen = new Set();
    const agents = [];
    for (const entry of saved) {
      const name = agentName(entry?.name);
      if (typeof entry?.id !== "string" || !AGENT_ID.test(entry.id) || seen.has(entry.id) || name === null) continue;
      seen.add(entry.id);
      // 7r: a hand-edited job or line that is not plain text is dropped, never the agent.
      const job = plainLine(entry.job, MAX_JOB);
      let instructions = [];
      try { instructions = instructionLines(Array.isArray(entry.instructions) ? entry.instructions.filter((line) => plainLine(line, MAX_INSTRUCTION) !== null).slice(0, MAX_INSTRUCTIONS) : []); } catch { instructions = []; }
      agents.push({ id: entry.id, name, createdAt: typeof entry.createdAt === "string" ? entry.createdAt : new Date(this.now()).toISOString(),
        ...(typeof entry.hiddenAt === "string" ? { hiddenAt: entry.hiddenAt } : {}), ...(job ? { job } : {}), ...(instructions.length ? { instructions } : {}),
        ...(typeof entry.modelId === "string" && MODEL_ID.test(entry.modelId) ? { modelId: entry.modelId } : {}),
        ...(entry.ownProfile === true && entry.id !== FIRST_AGENT ? { ownProfile: true } : {}) });
    }
    if (!seen.has(FIRST_AGENT)) agents.unshift({ id: FIRST_AGENT, name: "Agent 1", createdAt: new Date(this.now()).toISOString() });
    return agents.sort((left, right) => numberOf(left.id) - numberOf(right.id)).slice(0, MAX_STORED);
  }

  save(agents) {
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const temporary = `${this.path}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(temporary, `${JSON.stringify({ agents })}\n`, { mode: 0o600 });
    const descriptor = openSync(temporary, "r");
    try { fsyncSync(descriptor); } finally { closeSync(descriptor); }
    renameSync(temporary, this.path);
    // The rename itself is durable only once the folder is synced (review NA-05).
    const folder = openSync(dirname(this.path), "r");
    try { fsyncSync(folder); } finally { closeSync(folder); }
    this.agents = agents;
  }

  // The agents the customer sees, oldest first: { id, name, createdAt }.
  list() {
    return this.agents.filter((agent) => !agent.hiddenAt).map((agent) => viewOf(agent, this.isOffered));
  }

  // A visible agent, or null (an unknown id, or a hidden one).
  get(id) {
    const agent = this.agents.find((candidate) => candidate.id === id && !candidate.hiddenAt);
    return agent ? viewOf(agent, this.isOffered) : null;
  }

  // model-choice lane: the offered check, never throwing (a failed check is "not offered": the cell's own model runs).
  get isOffered() {
    return (modelId) => { try { return this.offered(modelId) === true; } catch { return false; } };
  }

  // model-choice lane: the model any agent runs on (a hidden one's run may still be going), or null for the cell's own:
  // no pick, or a pick no longer offered.
  modelOf(id) {
    const modelId = this.agents.find((candidate) => candidate.id === id)?.modelId;
    return modelId && this.isOffered(modelId) ? modelId : null;
  }

  // 7r: the job and the followed lines of any agent (a hidden one's run may still be going), for the runner's block at
  // each turn; null when it has neither.
  instructionsOf(id) {
    const agent = this.agents.find((candidate) => candidate.id === id);
    if (!agent) return null;
    const instructions = (agent.instructions ?? []).filter((line) => !widens(line));
    const job = agent.job && !widens(agent.job) ? agent.job : "";
    if (!job && !instructions.length) return null;
    return { job, instructions };
  }

  // 7r: the name, job and instructions in one change; every field is checked before anything is saved.
  // agent-browsers part 2: `ownProfile` true or false (the host sets this.profiles: { allowed(), busy(id), changed(id, on) }).
  configure(id, { name, job, instructions, modelId, ownProfile } = {}) {
    if (this.get(id) === null) throw failure(404, NO_AGENT_TEXT);
    const changes = {};
    const was = this.wantsOwnProfile(id);
    if (ownProfile !== undefined) {
      if (typeof ownProfile !== "boolean") throw failure(400, "ownProfile is true or false.");
      if (ownProfile && this.profiles?.allowed?.() !== true) throw failure(403, PROFILES_OFF_TEXT);
      if (id === FIRST_AGENT) throw failure(400, PROFILE_FIRST_TEXT);
      if (this.wantsOwnProfile(id) !== ownProfile && this.profiles?.busy?.(id) === true) throw failure(409, PROFILE_BUSY_TEXT);
      changes.ownProfile = ownProfile;
    }
    if (name !== undefined) {
      changes.name = agentName(name);
      if (changes.name === null) throw failure(400, BAD_NAME_TEXT);
    }
    if (job !== undefined) {
      changes.job = plainLine(job, MAX_JOB);
      if (changes.job === null) throw failure(400, BAD_JOB_TEXT);
      // Codex review R1: the job is read by the model too, so a widening one is refused (a line can stay, marked).
      if (widens(changes.job)) throw failure(400, WIDENING_JOB_TEXT);
    }
    if (instructions !== undefined) changes.instructions = instructionLines(instructions);
    // model-choice lane: null or "" is the cell's own model; anything else must be offered now.
    if (modelId !== undefined) {
      if (modelId === null || modelId === "") changes.modelId = "";
      else if (typeof modelId === "string" && MODEL_ID.test(modelId) && this.isOffered(modelId)) changes.modelId = modelId;
      else throw failure(400, NOT_OFFERED_TEXT);
    }
    this.save(this.agents.map((agent) => {
      if (agent.id !== id) return agent;
      const { job: _job, instructions: _lines, modelId: _model, ownProfile: _profile, ...rest } = agent;
      const next = { ...agent, ...changes };
      return { ...rest, name: next.name, ...(next.job ? { job: next.job } : {}), ...(next.instructions?.length ? { instructions: next.instructions } : {}),
        ...(next.modelId ? { modelId: next.modelId } : {}), ...(next.ownProfile === true ? { ownProfile: true } : {}) };
    }));
    // Codex review (part 2): only a real change closes the agent's tab of the other profile.
    if (changes.ownProfile !== undefined && changes.ownProfile !== was) { try { this.profiles?.changed?.(id, changes.ownProfile); } catch { /* the next tab follows the setting */ } }
    return this.get(id);
  }

  // agent-browsers part 2: does this agent use its own sign-ins now (set, and the tenant's flag on)? Agent 1 never.
  ownProfile(id) {
    return this.wantsOwnProfile(id) && this.profiles?.allowed?.() === true;
  }

  // The setting as stored, whatever the flag says (Codex review: an agent set to its own sign-ins never falls back to the
  // customer's when the flag goes off; the host refuses its tab instead).
  wantsOwnProfile(id) {
    const agent = this.agents.find((candidate) => candidate.id === id);
    return agent?.ownProfile === true && id !== FIRST_AGENT;
  }

  // 7r: "Keep as instruction" on a chat message: one line added at the end (the same words again add nothing).
  addInstruction(id, text) {
    const agent = this.agents.find((candidate) => candidate.id === id && !candidate.hiddenAt);
    if (!agent) throw failure(404, NO_AGENT_TEXT);
    const line = plainLine(text, MAX_INSTRUCTION);
    if (!line) throw failure(400, BAD_INSTRUCTION_TEXT);
    return this.configure(id, { instructions: [...(agent.instructions ?? []), line] });
  }

  // Any agent's name, hidden ones too (a queued line may name the agent that holds the browser).
  nameOf(id) {
    return this.agents.find((candidate) => candidate.id === id)?.name ?? null;
  }

  // New agent: the next id after every one ever made (an id is never given twice), named after its number.
  create() {
    if (this.list().length < MAX_AGENTS && this.agents.length >= MAX_STORED) this.dropExpired();
    if (this.list().length < MAX_AGENTS && this.agents.length >= MAX_STORED) this.dropOldestHidden();
    if (this.list().length >= MAX_AGENTS || this.agents.length >= MAX_STORED) throw failure(409, AGENTS_FULL_TEXT);
    const used = [...this.agents.map((agent) => agent.id), ...this.reserved()].filter((id) => typeof id === "string" && AGENT_ID.test(id));
    const number = Math.max(...used.map(numberOf)) + 1;
    if (number > 999) throw failure(409, AGENTS_FULL_TEXT);
    const agent = { id: `a${number}`, name: `Agent ${number}`, createdAt: new Date(this.now()).toISOString() };
    this.save([...this.agents, agent]);
    return { id: agent.id, name: agent.name, createdAt: agent.createdAt };
  }

  // Live-test round 5 (2026-10-12): hidden agents were never dropped, so 50 stored ones refused every new agent while
  // 3 showed. A hidden agent whose 24 h Undo (lane undo, undo.mjs KEEP_MS) has passed can no longer come back, so it
  // leaves the file. The highest-numbered agent always stays, so the next id is still after every one ever made.
  dropExpired() {
    const cutoff = this.now() - EXPIRED_HIDDEN_MS;
    const top = Math.max(...this.agents.map((agent) => numberOf(agent.id)));
    const kept = this.agents.filter((agent) => !agent.hiddenAt || Date.parse(agent.hiddenAt) > cutoff || numberOf(agent.id) === top);
    if (kept.length < this.agents.length) this.save(kept);
  }

  // round5-fixes item 5: still full after dropExpired (every hidden agent inside its Undo): the agent hidden longest ago
  // leaves (its Undo with it). Never the highest-numbered one, so the next id is still after every one ever made.
  dropOldestHidden() {
    const top = Math.max(...this.agents.map((agent) => numberOf(agent.id)));
    const oldest = this.agents.filter((agent) => agent.hiddenAt && numberOf(agent.id) !== top)
      .sort((left, right) => (Date.parse(left.hiddenAt) || 0) - (Date.parse(right.hiddenAt) || 0) || numberOf(left.id) - numberOf(right.id))[0];
    if (oldest) this.save(this.agents.filter((agent) => agent.id !== oldest.id));
  }

  rename(id, value) {
    const name = agentName(value);
    if (name === null) throw failure(400, BAD_NAME_TEXT);
    if (this.get(id) === null) throw failure(404, NO_AGENT_TEXT);
    this.save(this.agents.map((agent) => (agent.id === id ? { ...agent, name } : agent)));
    return this.get(id);
  }

  // Delete hides the agent; its messages stay in the event log. Never Agent 1 (instruction mails go to it), never the
  // last one, and never one with work going (a run, a request waiting, a card or a sign-in open): that work would go
  // on where nobody sees it (Jev 0.82).
  hide(id, { busy = () => false } = {}) {
    if (this.get(id) === null) throw failure(404, NO_AGENT_TEXT);
    if (id === FIRST_AGENT) throw failure(409, FIRST_AGENT_TEXT);
    if (this.list().length <= 1) throw failure(409, LAST_AGENT_TEXT);
    if (busy(id)) throw failure(409, AGENT_BUSY_TEXT);
    const shown = this.get(id);
    this.save(this.agents.map((agent) => (agent.id === id ? { ...agent, hiddenAt: new Date(this.now()).toISOString() } : agent)));
    // agent-browsers: the agent's own browser tab closes (set by the agent host).
    try { this.onHide?.(id); } catch { /* the tab closes with the next restart */ }
    return shown;
  }

  // Undo of a delete (lane undo, 7l): the agent shows again with its name and conversation. 409 when 5 are shown.
  unhide(id) {
    const agent = this.agents.find((candidate) => candidate.id === id);
    if (!agent) throw failure(409, "This agent can no longer come back.");
    if (!agent.hiddenAt) return this.get(id);
    if (this.list().length >= MAX_AGENTS) throw failure(409, AGENTS_FULL_TEXT);
    this.save(this.agents.map((candidate) => {
      if (candidate.id !== id) return candidate;
      const { hiddenAt: _hidden, ...shown } = candidate;
      return shown;
    }));
    return this.get(id);
  }
}

export const agentsPath = (stateRoot) => join(stateRoot, "conversations", "agents.json");

// The stop latch and the site stops are the tenant's: they never carry an agent (a stop stops every agent).
export const TENANT_WIDE = new Set(["stopped", "stop_cleared", "site_stopped", "site_stop_cleared"]);

// ---- which agent an event belongs to ---------------------------------------------------------------
// The agent of each job, run, card and sign-in request, learned from the log itself: a customer_message names its
// agent (absent: a1) and its job has the same digest as its message id (sendChat); run_started ties a run to its job.
// The cell then writes the agentId on every later event of that work, whoever appends it (the runner's step notes,
// a file made, an offer card, a receipt), so the chat can show each agent only its own conversation.
export class AgentIndex {
  constructor() {
    this.jobs = new Map();
    this.runs = new Map();
    this.proposals = new Map();
    this.helps = new Map();
    // lane chats (7m): the chat of each job, run, card and sign-in request (absent: c1), learned the same way.
    this.jobChats = new Map();
    this.runChats = new Map();
    this.proposalChats = new Map();
    this.helpChats = new Map();
    // Every agent id the log has named.
    this.agentIds = new Set();
  }

  // A job's agent is set once and never changed (review NA-01).
  noteJob(jobId, agentId, chatId = FIRST_CHAT) {
    if (typeof jobId === "string" && jobId && !this.jobs.has(jobId)) { this.jobs.set(jobId, agentId); this.jobChats.set(jobId, chatId); }
  }

  // A job whose admission failed before its message was recorded (lane chats, Codex review F2): a retry of the same
  // message may go to another chat (or agent) and must be bound there.
  forgetJob(jobId) { this.jobs.delete(jobId); this.jobChats.delete(jobId); }

  jobAgent(jobId) { return this.jobs.get(jobId) ?? FIRST_AGENT; }
  runAgent(runId) { return this.runs.get(runId) ?? FIRST_AGENT; }
  jobChat(jobId) { return this.jobChats.get(jobId) ?? FIRST_CHAT; }
  runChat(runId) { return this.runChats.get(runId) ?? FIRST_CHAT; }

  // After an event is in the log.
  observe(event) {
    const agent = typeof event?.agentId === "string" ? event.agentId : FIRST_AGENT;
    const chat = typeof event?.chatId === "string" ? event.chatId : FIRST_CHAT;
    this.agentIds.add(agent);
    switch (event?.type) {
      case "customer_message":
        if (typeof event.messageId === "string" && event.messageId.startsWith("msg_") && !this.jobs.has(`job_${event.messageId.slice(4)}`)) {
          this.jobs.set(`job_${event.messageId.slice(4)}`, agent);
          this.jobChats.set(`job_${event.messageId.slice(4)}`, chat);
        }
        return;
      case "run_started":
        this.runs.set(event.runId, typeof event.agentId === "string" ? event.agentId : this.jobAgent(event.jobId));
        this.runChats.set(event.runId, typeof event.chatId === "string" ? event.chatId : this.jobChat(event.jobId));
        return;
      case "approval_needed": this.proposals.set(event.proposalId, agent); this.proposalChats.set(event.proposalId, chat); return;
      case "help_needed": this.helps.set(event.helpId, agent); this.helpChats.set(event.helpId, chat); return;
      default: return;
    }
  }

  // The chat an event about to be appended belongs to (lane chats), or null when it names none (then it is c1).
  chatOf(event) {
    if (typeof event?.chatId === "string") return event.chatId;
    switch (event?.type) {
      case "run_started": return this.jobChats.get(event.jobId) ?? null;
      case "approval_closed": return this.proposalChats.get(event.proposalId) ?? null;
      case "help_closed": return this.helpChats.get(event.helpId) ?? null;
      case "receipt": return this.jobChats.get(event.receipt?.jobId) ?? null;
      case "agent_message":
        if (event.queue?.jobId) return this.jobChats.get(event.queue.jobId) ?? null;
        break;
      default: break;
    }
    if (typeof event?.runId === "string" && this.runChats.has(event.runId)) return this.runChats.get(event.runId);
    if (typeof event?.jobId === "string" && this.jobChats.has(event.jobId)) return this.jobChats.get(event.jobId);
    return null;
  }

  // The agent an event about to be appended belongs to, or null when it names none (then it stays as it is).
  agentOf(event) {
    if (typeof event?.agentId === "string") return event.agentId;
    switch (event?.type) {
      case "run_started": return this.jobs.get(event.jobId) ?? null;
      case "approval_closed": return this.proposals.get(event.proposalId) ?? null;
      case "help_closed": return this.helps.get(event.helpId) ?? null;
      case "receipt": return this.jobs.get(event.receipt?.jobId) ?? null;
      case "agent_message":
        if (event.queue?.jobId) return this.jobs.get(event.queue.jobId) ?? null;
        break;
      default: break;
    }
    if (typeof event?.runId === "string" && this.runs.has(event.runId)) return this.runs.get(event.runId);
    if (typeof event?.jobId === "string" && this.jobs.has(event.jobId)) return this.jobs.get(event.jobId);
    return null;
  }

  // The event as it goes into the log: with its agentId when that is not a1, and its chatId when that is not c1 (lane
  // chats). A tenant-wide event carries neither.
  stamp(event) {
    const wide = TENANT_WIDE.has(event?.type);
    const agent = wide ? null : this.agentOf(event);
    const chat = wide ? null : this.chatOf(event);
    const { agentId: _agent, chatId: _chat, ...rest } = event ?? {};
    const out = { ...rest, ...(agent !== null && agent !== FIRST_AGENT ? { agentId: agent } : {}), ...(chat !== null && chat !== FIRST_CHAT ? { chatId: chat } : {}) };
    // Unchanged events stay the same object, written byte for byte as before.
    if (out.agentId === event?.agentId && out.chatId === event?.chatId) return event;
    return out;
  }
}

// Every append to this log goes through the index (once per log, whoever appends: the host, mail, the shop, the
// file tools). Returns the index.
export function indexAgents(eventLog) {
  if (eventLog.agentIndex) return eventLog.agentIndex;
  const index = new AgentIndex();
  for (const event of eventLog.after(0)) index.observe(event);
  const append = eventLog.append.bind(eventLog);
  eventLog.append = (event) => {
    const stored = append(index.stamp(event));
    index.observe(stored);
    return stored;
  };
  eventLog.agentIndex = index;
  return index;
}

// ---- the customer routes ----------------------------------------------------------------------------
// Under /chat/ so the front door's existing /chat/* rule passes them (Jev 0.98 over a new /agents family):
//   GET    /chat/agents         -> { agents: { id, name, createdAt }[] }
//   agent-browsers part 2: and profiles: true when the tenant may give an agent its own sign-ins (PATCH { ownProfile }).
//   POST   /chat/agents         -> 201 { id, name, createdAt } | 409 at 5
//   PATCH  /chat/agents/:id     { name?, job?, instructions?, modelId? } -> the agent's view | 400 a bad field | 404 | 409 over 20 lines (7r)
//                               modelId (model-choice lane): an offered model's id, or null for the cell's own
//   POST   /chat/agents/:id/instructions { text } -> 201 the agent's view | 400 | 404 | 409 (7r)
//   DELETE /chat/agents/:id     -> 204 (hidden; its messages stay) | 404 | 409 the last one, or one with work going
export function isAgentsRoute(pathname) {
  return pathname === "/chat/agents" || pathname.startsWith("/chat/agents/");
}

function send(response, status, value) {
  if (status === 204) {
    response.writeHead(204, { "cache-control": "no-store" });
    response.end();
    return;
  }
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(localizeBody(response, value)));
}

// `agents`: the AgentStore; `busy(id)`: does that agent have work going; `readJson(request)`: the body.
export async function agentsRoute(request, response, url, { agents, busy = () => false, readJson, del = null, runtime = "tallis", capabilities = {} }) {
  try {
    if (url.pathname === "/chat/agents") {
      if (request.method === "GET") return send(response, 200, { agents: agents.list(), runtime, capabilities, ...(agents.profiles?.allowed?.() === true ? { profiles: true } : {}) });
      if (request.method === "POST") return send(response, 201, agents.create());
      return send(response, 405, { error: "method not allowed" });
    }
    const rest = url.pathname.slice("/chat/agents/".length);
    // 7r: POST /chat/agents/:id/instructions { text } -> 201 the agent's view ("Keep as instruction" on a chat message).
    if (rest.endsWith("/instructions")) {
      const id = rest.slice(0, -"/instructions".length);
      if (!AGENT_ID.test(id)) return send(response, 404, { error: NO_AGENT_TEXT });
      if (request.method !== "POST") return send(response, 405, { error: "method not allowed" });
      const body = await readJson(request);
      return send(response, 201, agents.addInstruction(id, body?.text));
    }
    const id = rest;
    if (!AGENT_ID.test(id)) return send(response, 404, { error: NO_AGENT_TEXT });
    if (request.method === "PATCH") {
      const body = await readJson(request);
      // 7r: job and instructions too (model-choice: and the model); a body with only a name is the rename it always was.
      if (body?.job === undefined && body?.instructions === undefined && body?.modelId === undefined && body?.ownProfile === undefined) return send(response, 200, agents.rename(id, body?.name));
      return send(response, 200, agents.configure(id, { name: body.name, job: body.job, instructions: body.instructions, modelId: body.modelId, ownProfile: body.ownProfile }));
    }
    if (request.method === "DELETE") {
      // lane undo (7l): 200 with { deleted } when the cell keeps an Undo; 204 as before when it does not.
      if (del?.agent) return send(response, 200, { deleted: del.agent(id, { busy }) });
      agents.hide(id, { busy });
      return send(response, 204, null);
    }
    return send(response, 405, { error: "method not allowed" });
  } catch (error) {
    const status = Number.isInteger(error?.statusCode) ? error.statusCode : Number.isInteger(error?.status) ? error.status : 500;
    return send(response, status, { error: status === 500 ? "internal server error" : error.message });
  }
}
