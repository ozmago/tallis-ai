// agent-process lane: what the agent loop's own process may ask of the cell server, by name, and how (agent-channel.mjs).
// "sync": the run's code calls it synchronously today (the agent's main thread waits for the answer); "async": it returns
// a promise; "note": one way, no answer. Nothing else of the cell answers: never the customer's broker client, the event
// log, the chats or a route. These are exactly the Runner's dependencies on the cell (agent-runner.mjs cellRunnerDeps)
// and the few its own parts need (AGENT_CALLS), so the agent process can do nothing it could not do before; what it can
// no longer do is reach the rest of the cell server's memory (customer_session_key, the customer's routes).
import { ChannelClosed } from "./agent-channel.mjs";

// The agent process's socket, in its own folder whose group is the cell server's (cell/entrypoint.sh).
export const AGENT_SOCKET = "/run/tallis-agent/agent.sock";

export const SERVICE_CALLS = Object.freeze({
  "phone.customer": "sync", "phone.callingCodes": "sync", "phone.card": "async",
  language: "sync",
  onStep: "note", onPage: "note", onWebRead: "note",
  moveToBrowser: "async",
  "contacts.profileUrl": "sync", "contacts.propose": "sync",
  ask: "sync", privateAsk: "sync", "handToApp.post": "sync", "handToApp.join": "sync", "reviewOnly.post": "sync",
  "site.hasStore": "sync", "site.hasContent": "sync", "site.connected": "sync", "site.def": "sync", "site.read": "async",
  "account.connected": "sync", "account.def": "sync", "account.canChange": "sync", "account.canSend": "sync",
  "account.send": "async", "account.change": "async", "account.read": "async",
  "connectors.connected": "sync", "connectors.tools": "async", "connectors.readTools": "sync", "connectors.call": "async",
  "connectors.propose": "async", "connectors.onCheck": "note",
  "siteOffer.services": "sync", "siteOffer.offer": "sync", "siteOffer.describe": "sync",
  routinesForJob: "sync", customerProfile: "sync", agentInstructions: "sync", pickedModelFor: "sync", customerMemory: "sync",
  "preferences.remember": "sync",
  freshChat: "async",
  "files.list": "sync", "files.get": "sync", "files.readText": "sync", "files.readImage": "sync", "files.save": "async", "files.edit": "async",
  "brain.search": "sync", "brain.read": "sync", "brain.remember": "sync",
  "oldChats.search": "sync", "oldChats.read": "sync",
  "tables.list": "sync", "tables.read": "sync", "tables.rows": "sync", "tables.add": "sync", "tables.update": "sync", "tables.propose": "sync",
  "relationships.observe": "sync", "relationships.get": "sync", "relationships.list": "sync",
  chatTurns: "sync",
  "help.open": "async", "help.waitHandBack": "async",
});

// What the agent process's own parts ask of the cell: the tab a job works in (the cell keeps the browser places), a
// stored file for an approved upload, the rented address's policy (the cell keeps its allowance), the customer's own
// model key (kept in the cell; null: the cell's key through the key proxy), whether a job is a test login's, and a PDF's
// text (the cell's file reader).
export const AGENT_CALLS = Object.freeze({
  "agent.tabForJob": "async",
  "agent.uploadCheck": "sync", "agent.uploadRead": "sync",
  "agent.rentedAllow": "sync", "agent.rentedCount": "sync", "agent.rentedRoom": "sync", "agent.rentedClaim": "sync", "agent.rentedNote": "note",
  "agent.ownModelKey": "sync",
  "agent.testLogin": "sync",
  "agent.extract": "async",
  "agent.tabMoved": "note",
});

const groupOf = (name) => (name.includes(".") ? name.slice(0, name.indexOf(".")) : null);
const memberOf = (name) => name.slice(name.indexOf(".") + 1);

// The cell server's side: the handler table for the services it has (a missing service or method answers no_such_call),
// and the hello that tells the agent process which there are.
export function serviceHandlers(services, agentCalls = {}) {
  const handlers = {};
  for (const name of Object.keys(SERVICE_CALLS)) {
    const group = groupOf(name);
    if (group === null) {
      if (typeof services[name] === "function") handlers[name] = (...args) => services[name](...args);
      continue;
    }
    const target = services[group];
    const member = memberOf(name);
    if (target && typeof target[member] === "function") handlers[name] = (...args) => target[member](...args);
  }
  for (const name of Object.keys(AGENT_CALLS)) {
    if (typeof agentCalls[name] === "function") handlers[name] = agentCalls[name];
  }
  return handlers;
}

export function serviceHello(handlers, data = {}) {
  return { calls: Object.keys(handlers).filter((name) => Object.hasOwn(SERVICE_CALLS, name) || Object.hasOwn(AGENT_CALLS, name)).sort(), ...data };
}

// The agent process's side: the services object cellRunnerDeps takes, each member calling the cell server by its kind.
// `hello.calls`: the names the cell has; a group none of whose names it has is null (the run does not offer its tools).
export function remoteServices(channel, hello) {
  const has = new Set(Array.isArray(hello?.calls) ? hello.calls : []);
  const kindOf = (name) => SERVICE_CALLS[name] ?? AGENT_CALLS[name];
  const callOf = (name) => {
    const kind = kindOf(name);
    if (kind === "sync") return (...args) => channel.callSync(name, ...args);
    if (kind === "note") return (...args) => { channel.note(name, ...args); };
    return (...args) => channel.call(name, ...args);
  };
  const services = {};
  for (const name of Object.keys(SERVICE_CALLS)) {
    if (!has.has(name)) continue;
    const group = groupOf(name);
    if (group === null) { services[name] = callOf(name); continue; }
    services[group] ??= {};
    services[group][memberOf(name)] = callOf(name);
  }
  // Every group the Runner reads is present or null (cellRunnerDeps leaves a null one out).
  for (const group of new Set(Object.keys(SERVICE_CALLS).map(groupOf).filter(Boolean))) services[group] ??= null;
  for (const name of ["language", "customerProfile", "customerMemory", "chatTurns"]) services[name] ??= null;
  // A note never answers; the ones the Runner calls whatever the cell has are harmless without a cell.
  for (const name of ["onStep", "onPage", "onWebRead"]) services[name] ??= () => {};
  services.language ??= () => null;
  services.agentInstructions ??= () => null;
  services.pickedModelFor ??= () => null;
  services.ask ??= () => false;
  services.privateAsk ??= () => false;
  services.handToApp ??= { post: () => false, join: () => false };
  services.reviewOnly ??= { post: () => false };
  services.moveToBrowser ??= () => Promise.resolve(false);
  services.freshChat ??= () => Promise.resolve(null);
  if (!services.help) throw new Error("the cell server has no help desk for the agent");
  const agent = {};
  for (const name of Object.keys(AGENT_CALLS)) agent[memberOf(name)] = has.has(name) ? callOf(name) : null;
  return { services, agent };
}

export { ChannelClosed };
