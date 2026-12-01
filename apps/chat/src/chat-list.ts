import { html, nothing } from "lit";
import type { ChatView } from "@tallis/contracts";
import { FIRST_CHAT, type AgentChats } from "./agents.ts";
import type { ChatRow } from "./types";
import { icon } from "./view-common.ts";
import { t } from "./i18n.ts";
import { lastLine } from "./all-tasks.ts";
import { actionResult } from "./action-result.ts";
import { SIGN_IN_REASON } from "./help-state.ts";






export const MAX_CHAT_NAME = 40;

// One task's key: its agent and its chat (chat ids repeat across agents).
export const taskKey = (agentId: string, chatId: string) => `${agentId}/${chatId}`;
const keyOf = (chat: ChatView) => taskKey(chat.agentId, chat.id);

export type ChatsPanel = {
  // Each agent's chats as the cell last listed them, newest first.
  byAgent: Map<string, ChatView[]>;
  // "unknown" until the first list answers; "none": a cell from before chats (404): no list, every message to c1.
  phase: "unknown" | "ready" | "none";
  // Task keys (taskKey) of the open menu, the row being renamed, the call going on.
  menu: string | null;
  renaming: string | null;
  renameText: string;
  busy: string | null;
  error: string;
  // The Archived fold under the list is open.
  archivedOpen: boolean;
};
export const newChatsPanel = (): ChatsPanel => ({ byAgent: new Map(), phase: "unknown", menu: null, renaming: null, renameText: "", busy: null, error: "", archivedOpen: false });
const pinnedOf = (chat: ChatView) => chat.pinned === true;
const archivedOf = (chat: ChatView) => chat.archived === true;

// R2-2: a chat with no name yet goes out with the cell's English placeholder; it shows in the customer's language.
export const chatName = (chat: ChatView) => (chat.named === "none" ? t("chats.new") : chat.name);

const NOT_PLAIN =/[\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2028\u2029]/u;
export function chatNameProblem(text: string) {
  const name = text.trim();
  const length = Array.from(name).length;
  if (length < 1 || length > MAX_CHAT_NAME || NOT_PLAIN.test(name)) return t("chats.nameProblem", MAX_CHAT_NAME);
  return null;
}

export type ChatListActions = {
  onSelect(agentId: string, chatId: string): void;
  onMenu(key: string | null): void;
  onStartRename(key: string): void;
  onRenameText(text: string): void;
  onSaveRename(): void;
  onCancelRename(): void;
  onDelete(key: string): void;
  onMark(key: string, marks: { pinned?: boolean; archived?: boolean }): void;
  onArchivedOpen(open: boolean): void;
  // all-tasks: the All tasks view (see all, search).
  onSeeAll(): void;
};

// drawer-tasks (review 2026-10-18, item 1: "I open the menu and cannot tell which task needs me or what Tallis is
// doing"): a task's second line, its latest real state, built only from the events this screen holds for it (the stream
// replays every task's). What needs the person comes first; "Done" only from a run the cell's audit passed, and "sent"
// only from receipts the verifier settled as done; an unknown send says so. Null: nothing to say (no work yet, or the
// person wrote since the last run ended).
// drawer-2 (review second pass, item 2): "Not finished" was too vague. A run that ended without success says why in a
// few words, only from the cell's own end code (run-end-reasons); a done run says its result only when the page or the
// file store showed one (sends the verifier settled, files the run made or downloaded).
export type TaskState = "needs" | "working" | "queued" | "replied" | "done" | "stopped" | "ended";
const ENDED = {
  out_of_credit: "tasks.end.credit", ai_busy: "tasks.end.busy", ai_down: "tasks.end.down", job_too_big: "tasks.end.tooBig",
  stuck: "tasks.end.stuck", limit_reached: "tasks.end.limit", signed_out: "tasks.end.signedOut", interrupted: "tasks.end.interrupted",
  our_side: "tasks.end.ourSide", private_fact: "tasks.end.private",
} as const;
type EndKey = (typeof ENDED)[keyof typeof ENDED] | "tasks.end.rejected" | "tasks.end.expired" | "tasks.end.noResult";
// US8: a note is progress text, not evidence that an unanswered card stopped waiting.
// Only the named run's cards count; a newer answered card supersedes an old expiry.
export function runApprovalState(rows: readonly ChatRow[], runId: string, now: number): "waiting" | "expired" | null {
  let latest = true;
  let expired = false;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if ((row.kind !== "approval" && row.kind !== "plan") || row.runId !== runId) continue;
    const unanswered = row.answer === null && !row.sent;
    if (unanswered && !(Date.parse(row.expiresAt) <= now)) return "waiting";
    if (latest) expired = row.answer === "expired" || (unanswered && Date.parse(row.expiresAt) <= now);
    latest = false;
  }
  return expired ? "expired" : null;
}

export type TaskLine = { state: TaskState; text: string; approvals: number };
export function taskLine(chats: AgentChats, chat: ChatView, now = Date.now()): TaskLine | null {
  const state = chats.chatState(chat.agentId, chat.id);
  const rows = state?.liveRows() ?? [];
  // A card counts while it can still be answered (the card itself says expired from its time, as here).
  const open = (expiresAt: string) => !(Date.parse(expiresAt) <= now);
  let approvals = 0, needsHelp = false, signIn = true, unsure = false, queued = false;
  for (const row of rows) {
    // drawer-2 (DR2): an answer the person sent is not waiting, even before the cell closes the card.
    if (row.kind === "approval" && row.answer === null && !row.sent && open(row.expiresAt)) approvals += 1;
    if (row.kind === "plan" && row.answer === null && !row.sent && open(row.expiresAt)) approvals += Math.max(1, row.lines.filter((line) => line.ticked).length);
    if (row.kind === "help" && !row.closed && !row.handedBack) {
      needsHelp = true;
      // TS4: a failed hand-back needs another way forward, not another sign-in.
      if (row.handbackFailed || !SIGN_IN_REASON.test(row.reason)) signIn = false;
    }
    if (row.kind === "receipt" && row.receipt.state === "unknown" && !row.settled && !row.answer?.recorded) unsure = true;
    if (row.kind === "queued" && row.state === "queued") queued = true;
  }
  if (approvals) return { state: "needs", text: t("tasks.needsApproval", approvals), approvals };
  if (needsHelp) return { state: "needs", text: t(signIn ? "tasks.needsSignIn" : "tasks.needsYou"), approvals };
  if (unsure) return { state: "needs", text: t("tasks.unsure"), approvals };
  if (state?.runs.some((runId) => runApprovalState(rows, runId, now) === "expired")) {
    return { state: "ended", text: t("tasks.end.expired"), approvals };
  }
  if (state?.paused) return { state: "needs", text: t("browser.status.paused"), approvals };
  if (state?.running) return { state: "working", text: t("tasks.working"), approvals };
  if (queued) return { state: "queued", text: t("tasks.queued"), approvals };
  // The last run's end, unless the person wrote after it (then that run's end no longer says where the task is; the
  // chat puts a run's end that comes after a newer question under its own question, before the newer one).
  const asked = lastAsked(rows);
  let replied = false;
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    // Tallis answered in words and no job ran for it (fresh verifier: such a task said nothing at all).
    if (row.kind === "customer") return replied ? { state: "replied", text: t("tasks.replied"), approvals } : null;
    if (row.kind === "agent" && row.runtimeTurn) {
      if (asked !== null && !(Date.parse(row.runtimeTurn.startedAt) >= asked)) return null;
      if (row.runtimeTurn.state === "stopped") return { state: "stopped", text: t("tasks.stopped"), approvals };
      if (row.runtimeTurn.state === "failed" && row.runtimeTurn.error?.code === "limit_reached") return { state: "ended", text: t("tasks.end.limit"), approvals };
      if (row.runtimeTurn.state === "failed" && state?.spendLimited(row.runtimeTurn.runId)) return { state: "stopped", text: t("tasks.stoppedBySpending"), approvals };
      if (row.runtimeTurn.state === "failed") return { state: "ended", text: t(row.runtimeTurn.error?.code === "interrupted" ? "tasks.end.interrupted" : "tasks.end.couldNotFinish"), approvals };
      return { state: "replied", text: t("tasks.replied"), approvals };
    }
    if (row.kind === "agent") replied = true;
    if (row.kind !== "run_ended") continue;
    // A run that started before the person's newest message does not answer it (the chat may show its end below it).
    const started = Date.parse(state?.startOf(row.runId) ?? "");
    if (asked !== null && !(started >= asked)) return null;
    if (row.end?.code === "site_stopped") return { state: "stopped", text: t("tasks.stoppedBySite"), approvals };
    if (row.state === "stopped" || row.end?.code === "stopped") return { state: "stopped", text: t("tasks.stopped"), approvals };
    if (row.state !== "done") {
      // No end code: the run's own card says why, when the person said no to it or it ran out of time.
      let why: EndKey | undefined = ENDED[(row.end?.code ?? "") as keyof typeof ENDED];
      for (const r of row.end ? [] : rows) {
        if ((r.kind !== "approval" && r.kind !== "plan") || r.runId !== row.runId) continue;
        if (r.answer === "rejected") why = "tasks.end.rejected";
        else if (r.answer === "expired" || (r.answer === null && !open(r.expiresAt))) why ??= "tasks.end.expired";
      }
      // Read intent confirms a retained reply, not verified useful results.
      const readReply = !why && row.state === "not_done" && row.readResult && !!row.summary.trim()
        && actionResult(rows, row) === null;
      return { state: "ended", text: t(why ?? (readReply ? "tasks.end.readReply" : "tasks.end.noResult")), approvals };
    }
    // Only this run's own sends, and only those the page showed; then the files this run made or downloaded.
    const job = state?.jobOf(row.runId) ?? null;
    const sent = job === null ? 0 : rows.filter((r) => r.kind === "receipt" && r.receipt.jobId === job && verifiedSend(r)).length;
    if (sent) return { state: "done", text: t("tasks.doneSent", sent), approvals };
    const files = rows.filter((r) => r.kind === "file" && r.runId === row.runId && r.source !== "email").length;
    return { state: "done", text: files ? t("tasks.doneFiles", files) : t("tasks.done"), approvals };
  }
  return null;
}

// A send the page showed was done: settled by the verifier or by Tallis reading the page again (recheck); never by the
// person's own word or a restart's bookkeeping alone.
const PAGE_EVIDENCE = new Set(["verifier", "recheck"]);
const verifiedSend = (row: ChatRow) => row.kind === "receipt" && row.receipt.state === "done" && PAGE_EVIDENCE.has(row.receipt.settledBy ?? "");

// A tie (made in the same moment): the newer chat first, as the cell lists them.
const idNumber = (id: string) => Number(/^c(\d+)$/.exec(id)?.[1] ?? 0);

// When the person last wrote in these rows (ms), or null.
function lastAsked(rows: readonly ChatRow[]) {
  for (let i = rows.length - 1; i >= 0; i -= 1) {
    const row = rows[i]!;
    if (row.kind === "customer" && row.at) { const at = Date.parse(row.at); if (Number.isFinite(at)) return at; }
  }
  return null;
}

// When the person last wrote in the task (else when it was made). The list's order: rows move only when the person
// writes, never because the agent works (review item 5: "stable order, rows never jump under a finger").
export function wroteAt(chats: AgentChats, chat: ChatView) {
  return lastAsked(chats.chatState(chat.agentId, chat.id)?.rows ?? []) ?? (Date.parse(chat.createdAt) || 0);
}

// Every agent's tasks in one list: pinned first, then the person's newest. A task enters the list once the person
// writes in it or names it (review item 2), so New task never piles up blank rows. Archived tasks are apart.
export function allTasks(panel: ChatsPanel, chats: AgentChats, archived = false) {
  const empty = (chat: ChatView) => chat.empty && chat.named !== "customer" && !chats.hasTurns(chat.agentId, chat.id);
  return [...panel.byAgent.values()].flat()
    .filter((chat) => archivedOf(chat) === archived && !empty(chat))
    .map((chat) => ({ chat, at: wroteAt(chats, chat) }))
    .sort((a, b) => Number(pinnedOf(b.chat)) - Number(pinnedOf(a.chat)) || b.at - a.at || idNumber(b.chat.id) - idNumber(a.chat.id) || keyOf(a.chat).localeCompare(keyOf(b.chat)))
    .map(({ chat }) => chat);
}

// The cell names a new agent "Agent <number>" (agents.mjs); any other name is one the person gave it.
const DEFAULT_AGENT_NAME = /^Agent \d+$/;
export const personNamed = (name: string | null) => (name && !DEFAULT_AGENT_NAME.test(name.trim()) ? name : null);

function taskRow(chat: ChatView, panel: ChatsPanel, chats: AgentChats, selected: boolean, only: boolean, agentName: (agentId: string) => string | null, actions: ChatListActions) {
  const key = keyOf(chat);
  if (panel.renaming === key) {
    return html`<div class="recent-row chat-row renaming" data-chat-row=${chat.id} data-task=${key}>
      <input class="agent-rename" data-chatlist-rename-input aria-label=${t("agents.renameLabel", chatName(chat))} maxlength="60" spellcheck="false" autocomplete="off"
        .value=${panel.renameText} ?disabled=${panel.busy === key}
        @input=${(event: Event) => actions.onRenameText((event.currentTarget as HTMLInputElement).value)}
        @keydown=${(event: KeyboardEvent) => {
          if (event.key === "Enter") { event.preventDefault(); actions.onSaveRename(); }
          if (event.key === "Escape") { event.preventDefault(); actions.onCancelRename(); }
        }}
        @blur=${() => { if (panel.busy !== key) actions.onCancelRename(); }}>
    </div>`;
  }
  const line = taskLine(chats, chat);
  // all-tasks: the newest request when the title does not say it (a generated title stays recognisable).
  const last = lastLine(chats, chat);
  const open = panel.menu === key;
  // drawer-2 (review second pass, item 2): the agent only when the person has more than one and named this one; never
  // the cell's own "Agent 106" (identifiers stay in the task itself).
  const agent = null; // Decision 89: task labels never expose the stored agent.
  // Selection (what I view) tints the whole row, its menu button too; the state line (what happens) stays readable in it.
  return html`<div class="recent-row chat-row task-row ${selected ? "selected" : ""}" data-chat-row=${chat.id} data-task=${key}>
    <button type="button" class="chat-open ${selected ? "selected" : ""}" data-chat=${chat.id} data-task-agent-id=${chat.agentId} aria-current=${selected ? "page" : nothing} title=${chatName(chat)}
      @click=${() => actions.onSelect(chat.agentId, chat.id)} @dblclick=${() => actions.onStartRename(key)}
      @keydown=${(event: KeyboardEvent) => { if (event.key === "F2") { event.preventDefault(); actions.onStartRename(key); } }}>
      <span class="task-text"><span class="chat-name">${chatName(chat)}</span>${last ? html`<small class="task-last" data-task-last>${t("tasks.last", last)}</small>` : nothing}${line || agent ? html`<small class="task-state ${line?.state ?? ""}" data-task-status=${line?.state ?? "none"}>${line ? html`<span data-task-line>${line.text}</span>` : nothing}${line && agent ? " · " : nothing}${agent ? html`<span class="task-agent" data-task-agent>${agent}</span>` : nothing}</small>` : nothing}</span>
      ${pinnedOf(chat) ? html`<span class="task-pin" data-task-pinned role="img" aria-label=${t("tasks.pinned")}>${icon("pin", 16)}</span>` : nothing}
    </button>
    <button type="button" class="icon-button chat-more" data-chat-menu-open aria-label=${t("chats.options", chatName(chat))} aria-haspopup="menu" aria-expanded=${open ? "true" : "false"}
      @click=${() => actions.onMenu(open ? null : key)}>${icon("ellipsis", 16)}</button>
    ${open ? html`<div class="agent-menu chat-menu" role="menu" aria-label=${t("agents.menuLabel", chatName(chat))} data-chat-menu=${key}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();   // the drawer around it stays open
        const opener = (event.currentTarget as HTMLElement).closest("[data-chat-row]")?.querySelector<HTMLElement>("[data-chat-menu-open]");
        actions.onMenu(null); opener?.focus();   // focus back on the row's menu button
      }}>
      <button type="button" role="menuitem" class="button quiet" data-chatlist-rename @click=${() => actions.onStartRename(key)}>${t("agents.rename")}</button>
      <button type="button" role="menuitem" class="button quiet" data-chatlist-pin ?disabled=${panel.busy !== null} @click=${() => actions.onMark(key, { pinned: !pinnedOf(chat) })}>${pinnedOf(chat) ? t("tasks.unpin") : t("tasks.pin")}</button>
      <button type="button" role="menuitem" class="button quiet" data-chatlist-archive ?disabled=${panel.busy !== null} @click=${() => actions.onMark(key, { archived: !archivedOf(chat) })}>${archivedOf(chat) ? t("tasks.unarchive") : t("tasks.archive")}</button>
      ${only ? nothing : html`<button type="button" role="menuitem" class="button quiet" data-chatlist-delete ?disabled=${panel.busy !== null} @click=${() => actions.onDelete(key)}>${panel.busy === key ? t("agents.deleting") : t("agents.delete")}</button>`}
    </div>` : nothing}
  </div>`;
}

// The Tasks list in the rail, right under New task: the only part of the rail that scrolls (drawer-2: the places sit
// under it and never move down past the screen). Hidden until the cell listed the chats.
export function chatList(panel: ChatsPanel, chats: AgentChats, agentName: (agentId: string) => string | null, chatsShown: boolean, actions: ChatListActions, allShown = false) {
  if (panel.phase !== "ready") return nothing;
  const list = allTasks(panel, chats);
  const archived = allTasks(panel, chats, true);
  const selected = taskKey(chats.selected, chats.selectedChat);
  // The cell keeps one visible chat per agent: that one has no Delete (it is never the way to a clean start anyway).
  const only = (chat: ChatView) => (panel.byAgent.get(chat.agentId)?.length ?? 0) <= 1;
  // Review item 5: "Needs approval · N" only when something waits; a tap opens the first task that waits (rows stay put).
  const waiting = list.map((chat) => ({ chat, line: taskLine(chats, chat) })).filter(({ line }) => line?.approvals);
  const approvals = waiting.reduce((sum, { line }) => sum + (line?.approvals ?? 0), 0);
  const first = waiting[0]?.chat;

  if (list.length === 0 && archived.length === 0 && !panel.error) return nothing;
  return html`<section class="recent chats tasks ${list.length + (panel.archivedOpen ? archived.length : 0) > 2 ? "long" : ""}" aria-label=${t("tasks.listLabel")} data-chats data-tasks>
    ${first ? html`<button type="button" class="button quiet task-needs" data-tasks-needs @click=${() => actions.onSelect(first.agentId, first.id)}>${t("tasks.needsApproval", approvals)}${icon("chevron-right", 16)}</button>` : nothing}
    <div class="task-label-row"><h2 class="rail-label task-label">${t("tasks.title")}</h2><button type="button" class="link-inline task-see-all" data-tasks-all aria-current=${allShown ? "page" : nothing} @click=${() => actions.onSeeAll()}>${t("tasks.seeAll")}</button></div>
    <div class="task-scroll" data-task-scroll>
      ${list.map((chat) => taskRow(chat, panel, chats, chatsShown && keyOf(chat) === selected, only(chat), agentName, actions))}
      ${archived.length ? html`<button type="button" class="link-inline task-archived-toggle" data-tasks-archived aria-expanded=${panel.archivedOpen ? "true" : "false"}
        @click=${() => actions.onArchivedOpen(!panel.archivedOpen)}>${icon(panel.archivedOpen ? "chevron-down" : "chevron-up", 14)}<span>${t("tasks.archived", archived.length)}</span></button>
        ${panel.archivedOpen ? archived.map((chat) => taskRow(chat, panel, chats, chatsShown && keyOf(chat) === selected, only(chat), agentName, actions)) : nothing}` : nothing}
    </div>
    ${panel.error ? html`<p class="agents-error" role="alert" data-chats-error>${panel.error}</p>` : nothing}
  </section>
  ${panel.menu ? html`<button type="button" class="agent-menu-scrim" aria-label=${t("agents.closeMenu")} tabindex="-1" @click=${() => actions.onMenu(null)}></button>` : nothing}`;
}

// New task at the top of the rail: the one primary action there. Always shown; it never waits for a list or a cap.
export function newTaskButton(busy: boolean, onNew: () => void, primary = true) {
  return html`<button type="button" class="button ${primary ? "primary" : "secondary"} new-task" data-new-task ?disabled=${busy} title=${t("tasks.new")} aria-label=${t("tasks.new")} @click=${() => onNew()}>${icon("plus", 16)}<span>${t("tasks.new")}</span></button>`;
}
// NT1: label the action even on a blank task; the title hides its duplicate words instead.
export function newChatButton(busy: boolean, onNew: () => void, primary = true) {
  return html`<button type="button" class="button ${primary ? "primary" : "secondary"} header-new-chat" data-new-chat ?disabled=${busy} title=${t("tasks.new")} aria-label=${t("tasks.new")} @click=${() => onNew()}>${icon("plus", 16)}<span>${t("tasks.new")}</span></button>`;
}

// The chat picked on this device last time, per agent (a convenience only; the list is the cell's).
const key = (agentId: string) => `tallis.chat.${agentId}`;
export function readSelectedChat(agentId: string) { try { return window.localStorage.getItem(key(agentId)) ?? FIRST_CHAT; } catch { return FIRST_CHAT; } }
export function saveSelectedChat(agentId: string, chatId: string) { try { window.localStorage.setItem(key(agentId), chatId); } catch { /* not kept */ } }
