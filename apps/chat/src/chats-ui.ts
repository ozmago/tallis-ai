import { runtimeTurnOf } from "./workspace-state.ts";
import { html, nothing } from "lit";
import { icon } from "./view-common.ts";
import type { ChatEvent, ChatView } from "@tallis/contracts";
import { FIRST_AGENT, FIRST_CHAT, agentOfEvent, saveSelectedAgent, type AgentChats } from "./agents";
import { chatList, chatName, chatNameProblem, newChatButton, newChatsPanel, newTaskButton, readSelectedChat, saveSelectedChat, type ChatListActions } from "./chat-list";
import { ApiError, errorWords, type TallisBridge } from "./tallis-bridge";
import { t } from "./i18n.ts";
import { allTasksView, MAX_QUERY, readTaskRoute, type MessageTarget } from "./all-tasks.ts";
// bug-nd8-list-never-recovers: how long one task list read may take, and the retry backoff.
const LIST_DEADLINE_MS = 8_000, LIST_RETRY_FIRST_MS = 500, LIST_RETRY_MAX_MS = 30_000;
import type { Destination } from "./types";

// MANY CHATS PER AGENT (lane chats, decision 51), TASKS FIRST (lane task-first): the shell's part, kept out of shell.ts.
// Loads every agent's chats from the cell (the rail lists them all as tasks), opens New task, switches tasks (and their
// agent), renames and deletes (the cell answers a delete with { deleted }, so the bridge shows the Undo toast). When the
// agent's startFresh tool opened a new chat (a chat_started by "agent"), the screen moves to it: "start fresh" in words is
// a real action, never only a reply.
type Host = {
  bridge: TallisBridge | null;
  chats: AgentChats;
  ui: { followed: boolean; destination: string; draft: string; drawerOpen: boolean };
  phone: boolean;
  notice: string;
  agentName(agentId: string): string | null;
  setSelected(agentId: string, chatId?: string, carry?: boolean): void;
  selectDestination(destination: Destination): void;
  requestUpdate(): void;
  readonly updateComplete: Promise<unknown>;
  querySelector<E extends Element = Element>(selectors: string): E | null;
};

const failure = (error: unknown, fallback: string) => errorWords(error, fallback);   // item 6: never a raw error
// drawer-tasks: the title call takes about a second at effort none; one more list read after a run end.
const TITLE_READ_MS = 5_000;
const TITLE_LATE_MS = 30_000;
const FOUND_MS = 2_400;   // all-tasks: how long a found message stays marked

export class ChatsUi {
  panel = newChatsPanel();
  busy = false;
  // The New task call going on, if any: a send waits for it.
  opening: Promise<void> | null = null;
  private gens = new Map<string, number>();
  private reloads = new Map<string, ReturnType<typeof setTimeout>>();
  private titleRead: ReturnType<typeof setTimeout> | null = null;   // drawer-tasks: the list read after a run end
  // Chats the agent opened that the screen moves to once the list has them.
  private follow = new Map<string, string>();
  // The first list read of an agent opens the chat this device had open last time.
  private restored = new Set<string>();
  // Agents just tapped whose list is being read: an empty chat is not kept for them (agent-opens-latest).
  private arriving = new Set<string>();
  // Each move the person makes (a task, an agent): a New task that answers after one does not take the screen back.
  private moves = 0;
  // come-back (blank-slate R4): when this device last opened the chat, and when it opened it now. A routine that ran in
  // between, or while the page was hidden, is what the screen opens on.
  private openedAt = Date.now();
  private awaySince = lastOpened(this.openedAt);
  private ownMoves = 0;    // the moves this screen made itself to land on a routine
  private landedAt = -Infinity;   // the newest routine landed on (Codex review: an older one never replaces it)
  // all-tasks: the All tasks search, and a task named by its address (#task=) waiting for the cell's list.
  allQuery = "";
  route: { agentId: string; chatId: string } | null = null;

  constructor(private host: Host) {}

  // come-back: day 2 opens on finished work. A routine's run that ended while the person was away takes the screen to its
  // chat (the newest one wins), unless the person already moved since this page opened.
  private landOnRoutine(event: ChatEvent, agentId: string) {
    const e = event as { state?: unknown; at?: unknown; chatId?: unknown };
    if (e.state !== "ran") return;
    const at = Date.parse(String(e.at));
    const hidden = typeof document !== "undefined" && document.visibilityState === "hidden";
    if (!hidden && !(at > this.awaySince && at < this.openedAt)) return;
    if (!(at > this.landedAt)) return;
    this.landedAt = at;
    if (!hidden && this.moves > this.ownMoves) return;
    const chatId = typeof e.chatId === "string" && e.chatId ? e.chatId : FIRST_CHAT;
    if (this.host.chats.selected !== agentId) { this.select(agentId, chatId); this.ownMoves = this.moves; return; }
    if (this.restored.has(agentId)) this.show(agentId, chatId);
    else this.follow.set(agentId, chatId);
  }

  // The cell's list for one agent. A cell from before chats (404) keeps one chat per agent and no list.
  // bug-nd8-list-never-recovers (ND8, real iPhone): a read is given up after LIST_DEADLINE_MS, and a failed or given-up
  // read is tried again with backoff (0.5 s doubling to 30 s) while it is still the agent's latest; a newer read or a
  // new session ends the retries. Until the list comes, the bar's and the rail's New task stay (nd8-b1).
  private retries = new Map<string, { timer: ReturnType<typeof setTimeout>; attempt: number }>();
  async load(agentId: string, attempt = 0) {
    const bridge = this.host.bridge;
    if (!bridge || this.panel.phase === "none") return;
    const gen = (this.gens.get(agentId) ?? 0) + 1;
    this.gens.set(agentId, gen);
    const pending = this.retries.get(agentId);
    if (pending) { clearTimeout(pending.timer); this.retries.delete(agentId); }
    const abort = new AbortController();
    const deadline = setTimeout(() => abort.abort(), LIST_DEADLINE_MS);
    try {
      const list = await bridge.chats(agentId, abort.signal);
      if (gen !== this.gens.get(agentId) || bridge !== this.host.bridge) return;
      this.panel.byAgent.set(agentId, list);
      this.panel.phase = "ready";
      this.settle(agentId, list);
      this.openRoute();
    } catch (error) {
      if (gen !== this.gens.get(agentId) || bridge !== this.host.bridge) return;
      if (error instanceof ApiError && error.status === 404 && this.panel.phase === "unknown") { this.panel.phase = "none"; return; }
      if (error instanceof ApiError && error.status === 401) return;   // the session ended: the sign-in takes over
      const wait = Math.min(LIST_RETRY_FIRST_MS * 2 ** attempt, LIST_RETRY_MAX_MS);
      this.retries.set(agentId, { attempt, timer: setTimeout(() => {
        this.retries.delete(agentId);
        if (gen === this.gens.get(agentId) && bridge === this.host.bridge) void this.load(agentId, attempt + 1);
      }, wait) });
    } finally { clearTimeout(deadline); this.host.requestUpdate(); }
  }

  // Every listed agent's tasks (the rail lists them together); an agent no longer listed drops out.
  loadAll(agentIds: readonly string[]) {
    // An agent no longer listed: its list read still on the way is void (Codex review: it put the tasks back).
    // Codex review (nd8-b2): also an agent whose first read failed (no list yet, a retry pending or a read in flight).
    for (const agentId of new Set([...this.panel.byAgent.keys(), ...this.retries.keys(), ...this.gens.keys()])) if (!agentIds.includes(agentId)) {
      this.panel.byAgent.delete(agentId); this.gens.set(agentId, (this.gens.get(agentId) ?? 0) + 1);
      const pending = this.retries.get(agentId);
      if (pending) { clearTimeout(pending.timer); this.retries.delete(agentId); }
    }
    // all-tasks: an address naming an agent this cell does not list opens nothing.
    if (this.route && !agentIds.includes(this.route.agentId)) this.routeMissed();
    for (const agentId of agentIds) void this.load(agentId);
  }

  // Which chat of the agent shows after a list read: one the agent just opened, else the saved one (first read only),
  // else the one shown if it is still listed, else the newest. On a first read or an agent tap, an empty chat gives way
  // to the one the agent's row shows.
  private settle(agentId: string, list: ChatView[]) {
    const has = (chatId: string) => list.some((chat) => chat.id === chatId);
    const shown = this.host.chats.chatOf(agentId);
    let want = shown;
    const arriving = this.arriving.delete(agentId) || !this.restored.has(agentId);
    const followed = this.follow.get(agentId);
    if (followed && has(followed)) { want = followed; this.follow.delete(agentId); }
    else {
      if (!this.restored.has(agentId)) { const saved = readSelectedChat(agentId); if (has(saved)) want = saved; }
      if (!has(want)) want = list[0]?.id ?? FIRST_CHAT;
      if (arriving) want = this.landing(agentId, want, list) ?? want;
    }
    this.restored.add(agentId);
    if (want !== shown) this.show(agentId, want);
  }



  private empty(agentId: string, chatId: string, list: ChatView[]) {
    const listed = list.find((chat) => chat.id === chatId);
    return (listed?.empty ?? true) && !this.host.chats.hasTurns(agentId, chatId);
  }
  // Where an agent opens when `shown` is empty: the chat that holds the request its row shows, else its newest chat with
  // turns. Null: `shown` stays (it has turns, the person chose it; or the agent has nothing else).
  private landing(agentId: string, shown: string, list: ChatView[]) {
    if (!this.empty(agentId, shown, list)) return null;
    const latest = this.host.chats.latest(agentId);
    if (latest && list.some((chat) => chat.id === latest.chatId)) return latest.chatId;
    return list.find((chat) => !this.empty(agentId, chat.id, list))?.id ?? null;
  }
  // A tap on an agent (the Agents page), before the shell switches to it.
  arrive(agentId: string) {
    this.moves += 1;
    const list = this.panel.byAgent.get(agentId);
    const to = list ? this.landing(agentId, this.host.chats.chatOf(agentId), list) : null;
    if (this.host.chats.selected === agentId) { if (to) this.select(agentId, to); return; }
    if (to) { this.host.chats.setChat(agentId, to); saveSelectedChat(agentId, to); }
    this.arriving.add(agentId);
  }

  private show(agentId: string, chatId: string, carry = false) {
    if (this.host.chats.selected === agentId) this.host.setSelected(agentId, chatId, carry);
    else this.host.chats.setChat(agentId, chatId);
    saveSelectedChat(agentId, chatId);
    this.host.ui.followed = true;
  }

  private reloadSoon(agentId: string) {
    if (this.reloads.has(agentId)) return;
    this.reloads.set(agentId, setTimeout(() => { this.reloads.delete(agentId); void this.load(agentId); }, 150));
  }

  // Every chat event: a chat started here or elsewhere is listed; one the agent opened is shown; a first message names
  // its chat and moves it to the top, so the list is read again. Every agent's, since the rail lists all tasks.
  onEvent(event: ChatEvent) {
    if (this.panel.phase === "none") return;
    const agentId = agentOfEvent(event);
    if (agentId === null) return;
    if (event.type === "chat_started") {
      if (event.by === "agent") this.follow.set(agentId, event.chatId);
      this.reloadSoon(agentId);
      return;
    }
    if (event.type === "routine") { this.landOnRoutine(event, agentId); return; }
    // A message or a run's end changes the task's name or its place in the list (newest activity first, across agents).
    if (event.type === "customer_message") this.reloadSoon(agentId);
    if (event.type === "run_ended" || runtimeTurnOf(event)) for (const listed of this.panel.byAgent.keys()) this.reloadSoon(listed);   // its event may carry no agentId
    // drawer-tasks: a task's generated title is written just after its first run ends: read the list once more then.
    if (event.type === "run_ended") {
      if (this.titleRead) clearTimeout(this.titleRead);
      const read = () => { for (const listed of this.panel.byAgent.keys()) this.reloadSoon(listed); };
      // Once soon, once after the cell's deadline for a slow call (30 s).
      this.titleRead = setTimeout(() => { read(); this.titleRead = setTimeout(() => { this.titleRead = null; read(); }, TITLE_LATE_MS); }, TITLE_READ_MS);
    }
  }

  // A task of any agent: the screen moves to its agent too.
  select(agentId: string, chatId: string, carry = false) {
    this.moves += 1;
    this.route = null;   // all-tasks: the person's own tap wins over an address still waiting
    this.header = null;
    this.panel.menu = null;
    // A chat the person picked (or New task) stays, even if the first list read answers after it (Codex review).
    this.arriving.delete(agentId); this.restored.add(agentId);
    if (this.host.chats.selected !== agentId) { this.host.setSelected(agentId, chatId, carry); saveSelectedAgent(agentId); }
    this.show(agentId, chatId, carry);
    this.host.selectDestination("chats");
  }

  // New task: a fresh chat, on the default agent unless a saved agent is picked ("Use an agent"). Memory, files, sites
  // and sign-ins are the cell's, so they carry over; the chat's history starts empty.
  newChat(agentId = FIRST_AGENT) {
    if (this.opening) return this.opening;
    this.opening = this.openNew(agentId).finally(() => { this.opening = null; });
    return this.opening;
  }

  private async openNew(agentId: string) {
    const bridge = this.host.bridge;
    if (!bridge || this.busy) return;
    this.busy = true; this.panel.error = ""; this.host.requestUpdate();
    const draft = this.host.ui.draft;
    const moves = this.moves;
    try {
      const chat = await bridge.newChat(agentId);
      // R2-5: a list read that left before this answer would not hold the new chat and would take the screen back: void.
      this.gens.set(agentId, (this.gens.get(agentId) ?? 0) + 1);
      const list = this.panel.byAgent.get(agentId) ?? [];
      this.panel.byAgent.set(agentId, [chat, ...list.filter((other) => other.id !== chat.id)]);
      // zero-flakes: the voided read may have held the name the last chat's first message gave it (on a slow line the old
      // chat stayed "New chat" in the menu); read again, after this answer, so the list holds both.
      this.reloadSoon(agentId);
      // Words typed while it opened go along to the new task; an old draft stays with its old chat. The customer may have
      // moved to another task meanwhile (Codex review F3): the screen stays where they went.
      // The person moved meanwhile: the new task is listed, the screen stays where they went (Codex review).
      if (this.moves !== moves) return;
      this.select(agentId, chat.id, this.host.ui.draft !== draft);
      void this.host.updateComplete.then(() => this.host.querySelector<HTMLTextAreaElement>("textarea[data-composer]")?.focus());
    } catch (error) {
      this.panel.error = failure(error, t("chats.newFailed"));
      // phone-qa: on a phone the list (and its error) sits in the closed menu; the + was tapped on the screen, so it says so there.
      if (this.host.phone && !this.host.ui.drawerOpen) this.host.notice = this.panel.error;
    } finally { this.busy = false; this.host.requestUpdate(); }
  }

  private find(key: string) {
    const [agentId, chatId] = key.split("/");
    const chat = this.panel.byAgent.get(agentId ?? "")?.find((c) => c.id === chatId) ?? null;
    return chat ? { agentId: chat.agentId, chat } : null;
  }

  private async startRename(key: string) {
    const found = this.find(key);
    if (!found || this.panel.busy) return;
    Object.assign(this.panel, { menu: null, renaming: key, renameText: chatName(found.chat), error: "" });
    this.host.requestUpdate();
    await this.host.updateComplete;
    const input = this.host.querySelector<HTMLInputElement>("[data-chatlist-rename-input]");
    if (input) { input.focus(); input.select(); }
  }

  private async saveRename() {
    const panel = this.panel; const bridge = this.host.bridge; const key = panel.renaming;
    const found = key ? this.find(key) : null;
    if (!bridge || !key || !found || panel.busy) return;
    const problem = chatNameProblem(panel.renameText);
    if (problem) { panel.error = problem; this.host.requestUpdate(); return; }
    const { agentId, chat } = found;
    panel.busy = key; panel.error = ""; this.host.requestUpdate();
    try {
      const saved = await bridge.renameChat(agentId, chat.id, panel.renameText.trim());
      panel.byAgent.set(agentId, (panel.byAgent.get(agentId) ?? []).map((other) => (other.id === saved.id ? saved : other)));
      panel.renaming = null; panel.renameText = "";
    } catch (error) {
      panel.error = failure(error, t("chats.renameFailed"));
    } finally { panel.busy = null; this.host.requestUpdate(); }
  }

  private cancelRename() {
    if (!this.panel.renaming) return;
    Object.assign(this.panel, { renaming: null, renameText: "", error: "" });
    this.host.requestUpdate();
  }

  // Delete hides the chat at once; the toast offers Undo (the bridge shows it from the cell's { deleted }).
  private async deleteChat(key: string) {
    const panel = this.panel; const bridge = this.host.bridge; const found = this.find(key);
    if (!bridge || !found || panel.busy) return;
    const { agentId, chat } = found;
    panel.busy = key; panel.error = ""; this.host.requestUpdate();
    try {
      await bridge.deleteChat(agentId, chat.id);
      const list = (panel.byAgent.get(agentId) ?? []).filter((other) => other.id !== chat.id);
      panel.byAgent.set(agentId, list); panel.menu = null;
      if (this.host.chats.chatOf(agentId) === chat.id) this.show(agentId, list[0]?.id ?? FIRST_CHAT);
    } catch (error) {
      panel.error = failure(error, t("chats.deleteFailed")); panel.menu = null;
    } finally { panel.busy = null; this.host.requestUpdate(); }
  }

  // task-first: pin or archive a task (or undo either). Opening an archived task brings it back to the list.
  private async mark(key: string, marks: { pinned?: boolean; archived?: boolean }) {
    const panel = this.panel; const bridge = this.host.bridge; const found = this.find(key);
    if (!bridge || !found || panel.busy) return;
    const { agentId, chat } = found;
    panel.busy = key; panel.error = ""; panel.menu = null; this.host.requestUpdate();
    try {
      const saved = await bridge.markChat(agentId, chat.id, marks);
      panel.byAgent.set(agentId, (panel.byAgent.get(agentId) ?? []).map((other) => (other.id === saved.id ? saved : other)));
    } catch (error) {
      panel.error = failure(error, t("tasks.markFailed"));
    } finally { panel.busy = null; this.host.requestUpdate(); }
  }

  private actions(): ChatListActions {
    return {
      onSelect: (agentId, chatId) => {
        this.select(agentId, chatId);
        const chat = this.panel.byAgent.get(agentId)?.find((c) => c.id === chatId);
        if (chat?.archived) void this.mark(`${agentId}/${chatId}`, { archived: false });
      },
      onMenu: (key) => {
        this.panel.menu = key; this.panel.error = ""; this.host.requestUpdate();
        if (key) void this.host.updateComplete.then(() => this.host.querySelector<HTMLButtonElement>(`[data-chat-menu="${CSS.escape(key)}"] button`)?.focus());
      },
      onStartRename: (key) => { void this.startRename(key); },
      onRenameText: (text) => { this.panel.renameText = text; if (this.panel.error) this.panel.error = ""; this.host.requestUpdate(); },
      onSaveRename: () => { void this.saveRename(); },
      onCancelRename: () => this.cancelRename(),
      onDelete: (key) => { void this.deleteChat(key); },
      onMark: (key, marks) => { void this.mark(key, marks); },
      onArchivedOpen: (open) => { this.panel.archivedOpen = open; this.host.requestUpdate(); },
      onSeeAll: () => this.host.selectDestination("tasks"),
    };
  }

  // ---- all-tasks: every task, searched on this screen ----------------------------------------------------------
  allView() {
    return allTasksView(this.panel, this.host.chats, this.allQuery, {
      onQuery: (text) => { this.allQuery = text.slice(0, MAX_QUERY); this.host.requestUpdate(); },
      onOpen: (agentId, chatId, target) => { void this.openAt(agentId, chatId, target); },
    });
  }

  // A task opened from All tasks or its address: at the found message when there is one (centred and marked a moment),
  // else as a tap in Recent opens it.
  async openAt(agentId: string, chatId: string, target: MessageTarget | null) {
    this.actions().onSelect(agentId, chatId);
    if (!target) return;
    const moves = this.moves;
    this.host.ui.followed = false;
    this.host.requestUpdate();
    await this.host.updateComplete;
    // The person moved on meanwhile (Codex review): their newer screen keeps its own place.
    if (this.moves !== moves || this.host.chats.selected !== agentId || this.host.chats.selectedChat !== chatId) return;
    const selector = "messageId" in target ? `.transcript [data-message="${CSS.escape(target.messageId)}"]` : `.transcript [data-agent-at="${CSS.escape(target.agentAt)}"]`;
    const row = this.host.querySelector<HTMLElement>(selector);
    if (!row) { this.host.ui.followed = true; this.host.requestUpdate(); return; }
    // Only the transcript scrolls (fresh verifier: scrollIntoView also moved the fixed panes around it, the title went
    // off the top for good).
    // The screen just switched and its layout settles over the next frames (on a phone the transcript did not overflow
    // yet): it is centred again until it stays in view, for a second at most.
    const centre = () => {
      let scroller = row.parentElement;
      while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      if (!scroller) return true;
      const box = scroller.getBoundingClientRect(), at = row.getBoundingClientRect();
      if (at.top >= box.top && at.bottom <= box.bottom && at.top < box.bottom) return true;
      scroller.scrollTop += at.top - box.top - (box.height - at.height) / 2;
      return false;
    };
    row.classList.add("found");
    for (let frame = 0, until = Date.now() + 1_000; Date.now() < until; frame += 1) {
      if (this.moves !== moves || !row.isConnected) return;
      const settled = centre();
      if (settled && frame > 2) break;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    row.tabIndex = -1; row.focus({ preventScroll: true });
    setTimeout(() => row.classList.remove("found"), FOUND_MS);
  }

  // #task=<agent>/<chat>: kept until the cell lists that agent's tasks; a task it does not list opens nothing and says so.
  takeRoute(hash: string) {
    const route = readTaskRoute(hash);
    this.route = route;   // a newer address (or none) replaces one still waiting (Codex review)
    if (!route) return false;
    this.openRoute();
    return true;
  }
  private openRoute() {
    const route = this.route;
    if (!route) return;
    const list = this.panel.byAgent.get(route.agentId);
    if (!list) return;
    this.route = null;
    const chat = list.find((one) => one.id === route.chatId);
    if (!chat) this.routeMissed();
    else if (!this.blank(chat)) void this.openAt(route.agentId, route.chatId, null);   // a blank task gives way (agent-opens-latest)
  }
  private routeMissed() { this.route = null; this.host.notice = t("allTasks.notHere"); this.host.requestUpdate(); }
  // A New task nobody wrote in or named: not in Recent, and no address of its own.
  private blank(chat: ChatView) { return chat.empty && chat.named !== "customer" && !this.host.chats.hasTurns(chat.agentId, chat.id); }
  // The shown task's address part (for the address bar), or null before the cell listed it or while it is blank.
  shownKey() { const chat = this.current(); return chat && !this.blank(chat) ? `${chat.agentId}/${chat.id}` : null; }

  list() {
    return chatList(this.panel, this.host.chats, (agentId) => this.host.agentName(agentId), this.host.ui.destination === "chats", this.actions(), this.host.ui.destination === "tasks");
  }

  // New task in the rail: shown unless the cell is from before chats.
  railButton() {
    return this.panel.phase === "none" ? nothing : newTaskButton(this.busy, () => { void this.newChat(); }, !this.host.ui.draft.trim());
  }

  // all-tasks: the icon rail (900 to 1199 px, or collapsed) has no room for Recent and its See all: All tasks is an icon there.
  allButton() {
    if (this.panel.phase !== "ready") return nothing;
    const shown = this.host.ui.destination === "tasks";
    return html`<button type="button" class="icon-button rail-all-tasks" data-rail-all-tasks aria-label=${t("allTasks.title")} title=${t("allTasks.title")} aria-current=${shown ? "page" : nothing} @click=${() => this.host.selectDestination("tasks")}>${icon("search", 18)}</button>`;
  }

  // New task in the phone header.
  // ND8 (real iPhone, 402 px): the bar's New task never waits for the task list either, like the rail's: a list read that
  // failed or never answered left the phone with no way to start a new task. Only a cell from before chats has none.
  button() {
    return this.panel.phase === "none" ? nothing : newChatButton(this.busy, () => { void this.newChat(); }, !this.host.ui.draft.trim());
  }

  // ---- the header (task-first): the task's name, renamed in place ----------------------------------------------
  header: { text: string; busy: boolean; error: string } | null = null;

  // The task shown, its name for the header, or null (a cell from before chats: the header names the agent).
  title() { const chat = this.current(); return chat ? chatName(chat) : null; }
  // Another task's name, as the cell listed it (null: not listed).
  titleOf(agentId: string, chatId: string) { const chat = this.panel.byAgent.get(agentId)?.find((other) => other.id === chatId); return chat ? chatName(chat) : null; }

  async startHeaderRename() {
    const chat = this.current();
    if (!chat || this.header?.busy) return;
    this.header = { text: chatName(chat), busy: false, error: "" };
    this.host.requestUpdate();
    await this.host.updateComplete;
    const input = this.host.querySelector<HTMLInputElement>("[data-chat-rename-input]");
    if (input) { input.focus(); input.select(); }
  }

  headerActions() {
    return {
      onRenameText: (text: string) => { if (this.header) { this.header.text = text; this.header.error = ""; this.host.requestUpdate(); } },
      onSaveRename: () => { void this.saveHeaderRename(); },
      // A save disables the box, and a disabled box blurs: that blur is not a cancel.
      onCancelRename: () => { if (this.header && !this.header.busy) this.endHeaderRename(); },
    };
  }

  private endHeaderRename() {
    this.header = null; this.host.requestUpdate();
    void this.host.updateComplete.then(() => this.host.querySelector<HTMLButtonElement>(this.host.phone ? "[data-header-agent]" : "[data-title-menu]")?.focus());
  }

  private async saveHeaderRename() {
    const header = this.header; const bridge = this.host.bridge; const chat = this.current();
    if (!header || header.busy || !bridge || !chat) return;
    const problem = chatNameProblem(header.text);
    if (problem) { header.error = problem; this.host.requestUpdate(); return; }
    if (header.text.trim() === chatName(chat)) { this.endHeaderRename(); return; }
    header.busy = true; header.error = ""; this.host.requestUpdate();
    try {
      const saved = await bridge.renameChat(chat.agentId, chat.id, header.text.trim());
      this.panel.byAgent.set(chat.agentId, (this.panel.byAgent.get(chat.agentId) ?? []).map((other) => (other.id === saved.id ? saved : other)));
      if (this.header === header) this.endHeaderRename();
    } catch (error) {
      header.busy = false; header.error = failure(error, t("chats.renameFailed")); this.host.requestUpdate();
    }
  }

  // The task shown, as the cell listed it (the header's title).
  current(): ChatView | null {
    const chats = this.host.chats;
    return this.panel.byAgent.get(chats.selected)?.find((chat) => chat.id === chats.selectedChat) ?? null;
  }
}


// come-back: when this device last opened the chat (then now). Browser storage is a convenience: none, nothing lands.
const OPENED_KEY = "tallis.chat.opened";
function lastOpened(now: number): number {
  let before = Infinity;
  try { const v = Number(window.localStorage.getItem(OPENED_KEY)); if (v > 0) before = v; window.localStorage.setItem(OPENED_KEY, String(now)); } catch { /* not kept */ }
  return before;
}
