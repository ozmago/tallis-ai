import { html, nothing } from "lit";
import type { AgentView, ChatEvent } from "./types";
import { ChatState } from "./workspace-state.ts";
import { icon } from "./view-common.ts";
import { t } from "./i18n.ts";





export const FIRST_AGENT = "a1";
// i18n-es: the first agent's name as the cell makes it ("Agent 1") is shown in the chat's language while it is still the
// default; a name the customer gave stays as typed.
export const DEFAULT_FIRST_NAME = "Agent 1";
export const shownName = (agent: { id: string; name: string }) => (agent.id === FIRST_AGENT && agent.name === DEFAULT_FIRST_NAME ? t("agents.first") : agent.name);
// lane chats (7m): each agent has many chats; an event with no chatId is c1 of its agent.
export const FIRST_CHAT = "c1";
export const MAX_AGENTS = 5;
export const MAX_NAME = 40;

// Which agent's chat an event goes to: its agentId. With none: the stop and the site stops are every agent's (one stop
// for the tenant), an offer closing closes it on every card, and anything else is Agent 1's (the log from before
// agents, and Agent 1's own events, carry no agentId).
const EVERY_AGENT = new Set(["stopped", "stop_cleared", "site_stopped", "site_stop_cleared", "connection_offer_closed"]);
export function agentOfEvent(event: ChatEvent): string | null {
  const agentId = (event as { agentId?: unknown }).agentId;
  if (typeof agentId === "string" && agentId) return agentId;
  return EVERY_AGENT.has(event.type) ? null : FIRST_AGENT;
}

export function chatOfEvent(event: ChatEvent): string {
  const chatId = (event as { chatId?: unknown }).chatId;
  return typeof chatId === "string" && chatId ? chatId : FIRST_CHAT;
}
// One conversation's key: the agent's id for its c1 (as before chats), else "a2/c3".
export const convKey = (agentId: string, chatId: string) => (chatId === FIRST_CHAT ? agentId : `${agentId}/${chatId}`);
const agentOfKey = (key: string) => key.split("/")[0]!;
const chatOfKey = (key: string) => key.split("/")[1] ?? FIRST_CHAT;

// One ChatState per chat of each agent (lane chats; before it, one per agent), each built from its own events only (so
// one chat's message never closes another's work row). The browser, the pause and a sign-in are the tenant's:
// `running`, `paused` and `openHelp` look across all.
export class AgentChats {
  selected = FIRST_AGENT;
  // lane chats: the chat shown for each agent (absent: c1).
  private shownChat = new Map<string, string>();
  private states = new Map<string, ChatState>();
  // item 4b: shared by every chat's state; the shell sets it from the authenticated runtime capabilities.
  private readonly runtimeView = { nativeOnly: false };
  get nativeOnly() { return this.runtimeView.nativeOnly; }
  set nativeOnly(on: boolean) { this.runtimeView.nativeOnly = on; }
  // Every-agent events so far, replayed into an agent's chat made later (its first event, or the customer opening it).
  private shared: ChatEvent[] = [];

  chatOf(agentId: string) { return this.shownChat.get(agentId) ?? FIRST_CHAT; }
  get selectedChat() { return this.chatOf(this.selected); }
  setChat(agentId: string, chatId: string) { this.shownChat.set(agentId, chatId); }
  get currentKey() { return convKey(this.selected, this.selectedChat); }
  state(agentId: string, chatId = this.chatOf(agentId)) {
    const key = convKey(agentId, chatId);
    let state = this.states.get(key);
    if (!state) {
      state = new ChatState(this.runtimeView);
      for (const event of this.shared) state.apply(event);
      this.states.set(key, state);
    }
    return state;
  }
  get current() { return this.state(this.selected); }
  all() { return [...this.states.values()]; }
  agentIds() { return [...new Set([...this.states.keys()].map(agentOfKey))]; }
  // One agent's chats' states (for its row in the list: its latest request, whether it works or waits).
  private ofAgent(agentId: string) { return this.chatsOfAgent(agentId).map(([, state]) => state); }
  private chatsOfAgent(agentId: string) { return [...this.states.entries()].filter(([key]) => agentOfKey(key) === agentId).map(([key, state]) => [chatOfKey(key), state] as const); }
  // lane chats: one chat's state, if it has one yet.
  chatState(agentId: string, chatId: string) { return this.states.get(convKey(agentId, chatId)) ?? null; }
  // Notices (review NA-04): the cards and sign-ins still open, by the seq that opened them, and how far each agent's
  // chat was looked at. The chat acknowledges no further than the first open one in a chat not looked at since.
  private open = new Map<string, { seq: number; agentId: string }>();
  private viewed = new Map<string, number>();
  view(agentId: string, seq: number) { const key = convKey(agentId, this.chatOf(agentId)); if (seq > (this.viewed.get(key) ?? 0)) this.viewed.set(key, seq); }
  seenUpTo(lastSeq: number) {
    let cap = lastSeq;
    for (const item of this.open.values()) if (item.seq > (this.viewed.get(item.agentId) ?? 0)) cap = Math.min(cap, item.seq - 1);
    return cap;
  }
  // desktop-workspace: the task whose run or sign-in last had the browser (one browser for every task); null before any.
  served: { agentId: string; chatId: string } | null = null;
  apply(event: ChatEvent) {
    const agentId = agentOfEvent(event);
    const chatId = chatOfEvent(event);
    if (agentId !== null && (event.type === "run_started" || event.type === "help_needed")) this.served = { agentId, chatId };
    // Notices are per chat (lane chats): `agentId` here is the chat's key.
    const where = agentId === null ? FIRST_AGENT : convKey(agentId, chatId);
    if (event.type === "approval_needed" || event.type === "help_needed") {
      const key = event.type === "approval_needed" ? `card:${event.proposalId}` : `help:${event.helpId}`;
      if (!this.open.has(key)) this.open.set(key, { seq: event.seq, agentId: where });
    }
    // one-tap-job: an open plan card is a card waiting for the customer too.
    if (event.type === "plan_needed" && typeof event.plan?.planId === "string" && !this.open.has(`plan:${event.plan.planId}`)) this.open.set(`plan:${event.plan.planId}`, { seq: event.seq, agentId: where });
    if (event.type === "plan_closed") this.open.delete(`plan:${event.planId}`);
    if (event.type === "approval_closed") this.open.delete(`card:${event.proposalId}`);
    if (event.type === "help_closed") this.open.delete(`help:${event.helpId}`);
    if (agentId !== null) { this.state(agentId, chatId).apply(event); return; }
    this.shared.push(event);
    for (const state of this.states.values()) state.apply(event);
  }
  get running() { return this.all().some((state) => state.running); }
  get waiting() { return this.all().some((state) => state.waiting); }
  get paused() { return this.all().find((state) => state.paused !== null)?.paused ?? null; }
  openHelp() {
    if (this.runtimeView.nativeOnly) return undefined;
    for (const state of this.all()) {
      const help = state.rows.find((row) => row.kind === "help" && !row.closed && !row.handedBack);
      if (help?.kind === "help") return help;
    }
    return undefined;
  }
  openCard() { return !this.runtimeView.nativeOnly && this.all().some((state) => state.rows.some((row) => (row.kind === "approval" || row.kind === "plan") && row.answer === null)); }




  latest(agentId: string): { text: string; at: string | null; chatId: string } | null {
    let best: { text: string; at: string | null; chatId: string } | null = null;
    for (const [chatId, state] of this.chatsOfAgent(agentId)) {
      const found = latestIn(state);
      if (found && (!best || (found.at ?? "") > (best.at ?? ""))) best = { ...found, chatId };
    }
    return best;
  }
  // agent-opens-latest: does this chat show a turn yet (a request, a reply, work, a card)?
  hasTurns(agentId: string, chatId: string) {
    return this.chatState(agentId, chatId)?.rows.some((row) => TURNS.has(row.kind)) ?? false;
  }
  // For the list: does this agent wait for the customer (a card, a sign-in), or work? (Any of its chats.)
  activity(agentId: string): "waiting" | "working" | null {
    const each = this.ofAgent(agentId).map(activityOf);
    return each.includes("waiting") ? "waiting" : each.includes("working") ? "working" : null;
  }
  // lane chats: the same for one chat (its row under the agent).
  chatActivity(agentId: string, chatId: string) { const state = this.chatState(agentId, chatId); return state ? activityOf(state) : null; }
}

const TURNS = new Set(["customer", "agent", "mail", "queued", "work", "approval", "plan", "help", "receipt"]);
function latestIn(state: ChatState): { text: string; at: string | null } | null {
  const rows = state.rows;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.kind === "customer" && row.text.trim()) return { text: row.text, at: row.at };
  }
  return null;
}
function activityOf(state: ChatState): "waiting" | "working" | null {
  if (state.liveRows().some((row) => (row.kind === "approval" && !row.answer) || (row.kind === "help" && !row.closed && !row.handedBack))) return "waiting";
  return state.running ? "working" : null;
}

// The list in the rail, its small menu (right-click, or a long press on a touch screen) and the inline rename.
export type AgentPanel = {
  list: AgentView[];
  // "unknown" until GET /chat/agents answers; "none": a cell from before agents (404), so the list is not shown.
  phase: "unknown" | "ready" | "none";
  menu: { agentId: string } | null;
  renaming: string | null;
  // first-run: where the name box is, in the rail's row or at the top of the chat (one box at a time).
  renameIn: "rail" | "header";
  renameText: string;
  busy: string | null;
  error: string;
};
export const newAgentPanel = (): AgentPanel => ({ list: [], phase: "unknown", menu: null, renaming: null, renameIn: "rail", renameText: "", busy: null, error: "" });

// The same check the cell makes (1 to 40 characters of plain text, trimmed), so most mistakes never leave the page.
const NOT_PLAIN = /[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/u;
export function nameProblem(text: string) {
  const name = text.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > MAX_NAME || NOT_PLAIN.test(name)) return t("agents.nameProblem", MAX_NAME);
  return null;
}

export type AgentActions = {
  onSelect(agentId: string): void;
  onMenu(agentId: string | null): void;
  onStartRename(agentId: string): void;
  onRenameText(text: string): void;
  onSaveRename(): void;
  onCancelRename(): void;
  onDelete(agentId: string): void;
  onNew(): void;
  onInstructions(agentId: string): void;   // 7r: the agent's Instructions screen
};

// A long press opens the menu on a touch screen (the browser's own long-press menu is kept away).
const LONG_PRESS_MS = 550;
let press: { timer: ReturnType<typeof setTimeout>; x: number; y: number; fired: boolean } | null = null;
function pressStart(event: PointerEvent, open: () => void) {
  if (event.pointerType === "mouse") return;
  if (press) clearTimeout(press.timer);
  const started = { x: event.clientX, y: event.clientY, fired: false, timer: setTimeout(() => { started.fired = true; open(); }, LONG_PRESS_MS) };
  press = started;
}
function pressMove(event: PointerEvent) {
  if (press && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) { clearTimeout(press.timer); press = null; }
}
function pressEnd() { if (press && !press.fired) clearTimeout(press.timer); }
// The click that ends a long press only opened the menu: it does not select.
function pressedLong() { const fired = press?.fired === true; if (press) press = null; return fired; }

function menu(agent: AgentView, panel: AgentPanel, actions: AgentActions) {
  const open = panel.menu;
  if (!open || open.agentId !== agent.id) return nothing;
  const busy = panel.busy !== null;
  return html`<div class="agent-menu" role="menu" aria-label=${t("agents.menuLabel", shownName(agent))} data-agent-menu=${agent.id}
    @keydown=${(event: KeyboardEvent) => { if (event.key === "Escape") actions.onMenu(null); }}>
    ${html`<button type="button" role="menuitem" data-agent-rename @click=${() => actions.onStartRename(agent.id)}>${t("agents.rename")}</button>
        <button type="button" role="menuitem" data-agent-instructions @click=${() => actions.onInstructions(agent.id)}>${t("agents.instructions")}</button>
        ${agent.id === FIRST_AGENT
          ? html`<p class="agent-menu-note" data-agent-first-note>${t("agents.firstNote")}</p>`
          : html`<button type="button" role="menuitem" data-agent-delete ?disabled=${busy} @click=${() => actions.onDelete(agent.id)}>${panel.busy === agent.id ? t("agents.deleting") : t("agents.delete")}</button>`}`}
  </div>`;
}

// The latest request as one quiet line under the agent's name: its first line, spaces folded, cut at a word near 48
// characters with an ellipsis. The full text shows on hover.
export const JOB_LINE_MAX = 48;
export function jobLine(text: string): string {
  const first = (text.split(/\r?\n/).find((line) => line.trim()) ?? "").replace(/\s+/g, " ").trim();
  if (first.length <= JOB_LINE_MAX) return first;
  const cut = first.slice(0, JOB_LINE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space >= JOB_LINE_MAX / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:!?-]+$/, "")}\u2026`;
}

function row(agent: AgentView, initial: string, panel: AgentPanel, chats: AgentChats, selected: boolean, actions: AgentActions) {
  if (panel.renaming === agent.id && panel.renameIn === "rail") {
    // Enter saves, Escape cancels; leaving the box cancels too (Jev 0.67), unless a save is under way.
    return html`<div class="recent-row agent-row renaming" data-agent-row=${agent.id}>
      <input class="agent-rename" data-agent-rename-input aria-label=${t("agents.renameLabel", shownName(agent))} maxlength="60" spellcheck="false" autocomplete="off"
        .value=${panel.renameText} ?disabled=${panel.busy === agent.id}
        @input=${(event: Event) => actions.onRenameText((event.currentTarget as HTMLInputElement).value)}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Enter") { event.preventDefault(); actions.onSaveRename(); }
          if (event.key === "Escape") { event.preventDefault(); actions.onCancelRename(); }
        }}
        @blur=${() => { if (panel.busy !== agent.id) actions.onCancelRename(); }}>
    </div>`;
  }
  const activity = chats.activity(agent.id);
  const latest = chats.latest(agent.id);
  const job = latest ? jobLine(latest.text) : "";
  return html`<div class="recent-row agent-row" data-agent-row=${agent.id}>
    <button type="button" class=${selected ? "selected" : ""} data-agent=${agent.id} aria-current=${selected ? "page" : nothing} title=${job ? `${shownName(agent)}: ${latest!.text.slice(0, 300)}` : shownName(agent)}
      aria-haspopup="menu" aria-expanded=${panel.menu?.agentId === agent.id ? "true" : "false"}
      @click=${() => { if (!pressedLong()) actions.onSelect(agent.id); }}
      @dblclick=${() => actions.onStartRename(agent.id)}
      @contextmenu=${(event: MouseEvent) => { event.preventDefault(); if (press) { clearTimeout(press.timer); press.fired = true; } actions.onMenu(agent.id); }}
      @pointerdown=${(event: PointerEvent) => pressStart(event, () => actions.onMenu(agent.id))}
      @pointermove=${pressMove} @pointerup=${pressEnd} @pointercancel=${pressEnd}
      @keydown=${(event: KeyboardEvent) => { if (event.key === "F2") { event.preventDefault(); actions.onStartRename(agent.id); } }}>
      <span class="agent-initial" aria-hidden="true" data-agent-initial>${initial}</span><span class="agent-text"><span class="agent-name">${shownName(agent)}</span>${job ? html`<span class="agent-job" data-agent-job>${job}</span>` : nothing}</span>
      ${activity ? html`<span class="mini-status ${activity}" data-agent-activity=${activity} title=${activity === "waiting" ? t("agents.waiting") : t("agents.working")}></span>` : nothing}
    </button>
    ${menu(agent, panel, actions)}
  </div>`;
}



function firstOnly(chatsShown: boolean, actions: AgentActions) {
  return html`<div class="recent-row agent-row" data-agent-row=${FIRST_AGENT}>
    <button type="button" class=${chatsShown ? "selected" : ""} data-agent=${FIRST_AGENT} aria-current=${chatsShown ? "page" : nothing} title=${t("agents.first")}
      @click=${() => actions.onSelect(FIRST_AGENT)}>
      <span class="agent-initial" aria-hidden="true">${Array.from(t("agents.first"))[0]?.toUpperCase() ?? "A"}</span><span class="agent-name">${t("agents.first")}</span>
    </button>
  </div>`;
}

// polish-small item 3 (2026-10-15): the narrow rail (collapsed, or 900-1179 px) shows each agent as a short badge, and
// "Agent 1" and "Agent 2" both showed "A". A badge is the name's first letter while no other agent shares it; a shared
// letter adds the name's number or its next word's first letter (A1, A2; SB), and a clash after that adds the row's
// place (Jev 0.92: labels from the names over icons). At most 3 characters.
export function railInitials(names: string[]): string[] {
  const letters = (text: string) => Array.from(text).filter((char) => /[\p{L}\p{N}]/u.test(char));
  const first = (name: string) => (letters(name)[0] ?? "A").toUpperCase();
  const longer = (name: string) => {
    const words = name.trim().split(/\s+/).filter((word) => letters(word).length > 0);
    const last = words.length > 1 ? letters(words[words.length - 1]!).join("") : "";
    if (/^\p{N}+$/u.test(last)) return first(name) + last.slice(0, 2);
    if (words.length > 1) return first(name) + letters(words[1]!)[0]!.toUpperCase();
    return first(name) + (letters(name)[1] ?? "").toLowerCase();
  };
  const count = (labels: string[]) => labels.reduce((map, label) => map.set(label, (map.get(label) ?? 0) + 1), new Map<string, number>());
  const one = names.map(first);
  const ones = count(one);
  const two = names.map((name, index) => (ones.get(one[index]!)! > 1 ? longer(name) : one[index]!));
  const twos = count(two);
  const taken = new Set(two.filter((label) => twos.get(label) === 1));
  return two.map((label, index) => {
    if (twos.get(label) === 1) return label;
    let place = index + 1;
    while (taken.has(`${one[index]}${place}`)) place += 1;
    taken.add(`${one[index]}${place}`);
    return `${one[index]}${place}`;
  });
}

export function agentList(panel: AgentPanel, chats: AgentChats, chatsShown: boolean, actions: AgentActions) {
  const ready = panel.phase === "ready";
  const initials = railInitials(panel.list.map(shownName));
  const full = panel.list.length >= MAX_AGENTS;
  return html`<section class="recent agents" aria-label=${t("agents.title")} data-agents data-testid="agent-list">
    <span class="rail-label">${t("agents.title")}</span>
    ${ready ? panel.list.map((agent, index) => row(agent, initials[index]!, panel, chats, chatsShown && chats.selected === agent.id, actions)) : firstOnly(chatsShown, actions)}
    <button type="button" class="new-agent" data-new-agent ?disabled=${!ready || panel.busy !== null || full} title=${full ? t("agents.max", MAX_AGENTS) : t("agents.new")}
      @click=${() => actions.onNew()}>${icon("plus", 16)}<span>${panel.busy === "new" ? t("agents.starting") : t("agents.new")}</span></button>
    ${panel.error ? html`<p class="agents-error" role="alert" data-agents-error>${panel.error}</p>` : nothing}
  </section>
  ${panel.menu ? html`<button type="button" class="agent-menu-scrim" aria-label=${t("agents.closeMenu")} tabindex="-1" @click=${() => actions.onMenu(null)}></button>` : nothing}`;
}

// The agent picked on this device last time (a convenience only; the list is the cell's).
const SELECTED_KEY = "tallis.agent";
export function readSelectedAgent() { try { return window.localStorage.getItem(SELECTED_KEY) ?? FIRST_AGENT; } catch { return FIRST_AGENT; } }
export function saveSelectedAgent(agentId: string) { try { window.localStorage.setItem(SELECTED_KEY, agentId); } catch { /* not kept */ } }
