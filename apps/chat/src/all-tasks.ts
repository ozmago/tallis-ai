import { html, nothing, type TemplateResult } from "lit";
import type { ChatView } from "@tallis/contracts";
import type { AgentChats } from "./agents.ts";
import { chatName, taskLine, wroteAt, type ChatsPanel } from "./chat-list.ts";
import { dayLabel } from "./dates.ts";
import { icon } from "./view-common.ts";
import { t } from "./i18n.ts";







export type MessageTarget = { messageId: string } | { agentAt: string };
export type AllTasksActions = {
  onQuery(text: string): void;
  onOpen(agentId: string, chatId: string, target: MessageTarget | null): void;
};

export const MAX_QUERY = 200;
const SNIPPET_LEAD = 32;
const SNIPPET_CHARS = 160;

// Case and accents do not count ("cafe" finds "Café"). The folded text keeps, for each of its code units, where it came
// from in the original, so a match is marked on the words as written.
type Folded = { text: string; from: number[]; to: number[] };
export function fold(text: string): Folded {
  let out = ""; const from: number[] = []; const to: number[] = [];
  let i = 0;
  for (const ch of text) {
    // Upper then lower case folds "ß" to "ss" (Codex review: "strasse" did not find "Straße").
    const f = ch.normalize("NFKD").replace(/\p{M}/gu, "").toUpperCase().toLowerCase();
    for (let k = 0; k < f.length; k += 1) { from.push(i); to.push(i + ch.length); }
    out += f; i += ch.length;
  }
  return { text: out, from, to };
}
// The words searched for: a whole sentence works ("the task where I asked to connect with five people"), so the most
// common small words are left out unless nothing else is typed.
const QUERY_COMMON = new Set("the a an and or of to in on for with at by from is are was it this that you your i me my we our all any some please can could would will do did where when what which task tasks asked ask el la los las de del en con por para que un una y o mi tu".split(" "));
export function queryWords(query: string) {
  const all = [...new Set(fold(query.slice(0, MAX_QUERY)).text.split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
  const kept = all.filter((w) => !QUERY_COMMON.has(w));
  return kept.length ? kept : all;
}
// A number typed as a word finds it written as digits, and the other way round (one to ten, English and Spanish).
const NUMBERS: Record<string, string[]> = {};
"one two three four five six seven eight nine ten".split(" ").forEach((w, i) => { (NUMBERS[w] ??= []).push(String(i + 1)); (NUMBERS[String(i + 1)] ??= []).push(w); });
"uno dos tres cuatro cinco seis siete ocho nueve diez".split(" ").forEach((w, i) => { (NUMBERS[w] ??= []).push(String(i + 1)); NUMBERS[String(i + 1)]!.push(w); });
NUMBERS.una = ["1"];
const forms = (word: string) => [word, ...(NUMBERS[word] ?? [])];

// Where the words stand in `text` (every place of every form), merged, in the original's positions, and which words
// were there.
export function matchWords(text: string, words: readonly string[]): { ranges: Array<[number, number]>; found: Set<string> } {
  const f = fold(text);
  const ranges: Array<[number, number]> = [];
  const found = new Set<string>();
  for (const word of words) {
    for (const form of forms(word)) {
      if (!form) continue;
      // A digit form stands alone ("5" in "all 5", not in "15"); a word may be the start of a longer one.
      const digits = /^\d+$/.test(form);
      for (let at = f.text.indexOf(form); at >= 0; at = f.text.indexOf(form, at + form.length)) {
        if (digits && (/\d/.test(f.text.charAt(at - 1)) || /\d/.test(f.text.charAt(at + form.length)))) continue;
        ranges.push([f.from[at]!, f.to[at + form.length - 1]!]); found.add(word);
      }
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: Array<[number, number]> = [];
  for (const r of ranges) { const last = merged[merged.length - 1]; if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([...r]); }
  return { ranges: merged, found };
}

// A message as one plain line (a reply's markdown marks and link targets go).
export const plainLine = (text: string) => text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>|]+/g, " ").replace(/\s+/g, " ").trim();

// The part of a line around its first match, with the matches inside it.
export function snippet(line: string, ranges: Array<[number, number]>): { text: string; ranges: Array<[number, number]> } {
  let start = 0;
  if (ranges[0]![0] > SNIPPET_LEAD) { const space = line.indexOf(" ", ranges[0]![0] - SNIPPET_LEAD); start = space >= 0 && space < ranges[0]![0] ? space + 1 : ranges[0]![0]; }
  const lead = start > 0 ? "… " : "";
  let end = Math.min(line.length, start + SNIPPET_CHARS);
  if (end < line.length && /[\uD800-\uDBFF]/.test(line.charAt(end - 1))) end -= 1;   // never half of an emoji
  const text = `${lead}${line.slice(start, end)}${end < line.length ? " …" : ""}`;
  const shift = lead.length - start;
  return { text, ranges: ranges.filter(([a]) => a >= start && a < end).map(([a, b]) => [a + shift, Math.min(b, end) + shift]) };
}

export function marked(text: string, ranges: ReadonlyArray<[number, number]>): Array<string | TemplateResult> {
  const parts: Array<string | TemplateResult> = [];
  let at = 0;
  for (const [a, b] of ranges) { if (a > at) parts.push(text.slice(at, a)); parts.push(html`<mark>${text.slice(a, b)}</mark>`); at = b; }
  if (at < text.length) parts.push(text.slice(at));
  return parts;
}

// all-tasks (integrator, 2026-10-19, a real case: a follow-up "Connect with all 5" inside a task the overnight title
// renamed "Business contacts in Dubai" could not be found): the person's newest request, shown under the title when it
// is a later request (the title, typed or generated, comes from the first) and the title does not already say it
// (fewer than half of the request's words are in the title).
const COMMON = new Set("the a an and or of to in on for with at by from is are it this that you your i me my we our all any some please can could would will do".split(" "));
const words = (text: string) => fold(text).text.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !COMMON.has(w));
export function lastRequest(chats: AgentChats, chat: ChatView): string | null {
  const asks = (chats.chatState(chat.agentId, chat.id)?.rows ?? []).filter((row) => row.kind === "customer" && row.text.trim());
  const last = asks[asks.length - 1];
  return asks.length > 1 && last?.kind === "customer" ? plainLine(last.text) : null;
}
export function lastLine(chats: AgentChats, chat: ChatView): string | null {
  const last = lastRequest(chats, chat);
  if (!last) return null;
  const want = words(last);
  if (!want.length) return null;
  const title = new Set(words(chatName(chat)));
  return want.filter((w) => title.has(w)).length * 2 < want.length ? last : null;
}

// Every listed task the person wrote in or named (archived too), newest first by when the person last wrote.
export function everyTask(panel: ChatsPanel, chats: AgentChats) {
  const empty = (chat: ChatView) => chat.empty && chat.named !== "customer" && !chats.hasTurns(chat.agentId, chat.id);
  return [...panel.byAgent.values()].flat().filter((chat) => !empty(chat))
    .map((chat) => ({ chat, at: wroteAt(chats, chat) }))
    .sort((a, b) => b.at - a.at || `${a.chat.agentId}/${a.chat.id}`.localeCompare(`${b.chat.agentId}/${b.chat.id}`));
}

export type Found = { chat: ChatView; at: number; title: Array<[number, number]> | null;
  hit: { text: string; ranges: Array<[number, number]>; mine: boolean; target: MessageTarget | null } | null };
// The tasks that hold every word (in the title and messages together), newest first; when none does, the tasks that hold
// the most of them (one word too many never ends in "nothing found"). Each shows the message holding the most words,
// the newest of those, the person's own words before Tallis's replies.
export function searchTasks(panel: ChatsPanel, chats: AgentChats, query: string): Found[] {
  const want = queryWords(query);
  if (!want.length) return [];
  const scored: Array<Found & { score: number }> = [];
  for (const { chat, at } of everyTask(panel, chats)) {
    const title = matchWords(chatName(chat), want);
    const all = new Set(title.found);
    const rows = chats.chatState(chat.agentId, chat.id)?.rows ?? [];
    let best: { found: number; mine: boolean; hit: NonNullable<Found["hit"]> } | null = null;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]!;
      if (row.kind !== "customer" && row.kind !== "agent") continue;
      const line = plainLine(row.text);
      const match = matchWords(line, want);
      if (!match.found.size) continue;
      for (const word of match.found) all.add(word);
      const mine = row.kind === "customer";
      if (best && (match.found.size < best.found || (match.found.size === best.found && (best.mine || !mine)))) continue;
      const target: MessageTarget | null = row.kind === "customer" ? ((row.messageId ?? row.clientMessageId) ? { messageId: (row.messageId ?? row.clientMessageId)! } : null) : { agentAt: row.at };
      best = { found: match.found.size, mine, hit: { ...snippet(line, match.ranges), mine, target } };
    }
    if (all.size) scored.push({ chat, at, title: title.found.size ? title.ranges : null, hit: best?.hit ?? null, score: all.size });
  }
  const top = Math.max(0, ...scored.map((f) => f.score));
  return scored.filter((f) => f.score === top).map(({ score: _score, ...f }) => f);
}

function stateLine(chats: AgentChats, chat: ChatView, at: number) {
  const line = taskLine(chats, chat);
  const day = at ? dayLabel(at, { now: Date.now() }) : "";
  const parts = [line ? html`<span class="task-state ${line.state}" data-task-status=${line.state}>${line.text}</span>` : nothing,
    chat.archived ? html`<span data-all-archived>${t("allTasks.archived")}</span>` : nothing,
    day ? html`<span data-all-date>${day}</span>` : nothing].filter((part) => part !== nothing);
  return html`<small class="all-task-meta">${parts.map((part, i) => html`${i ? " · " : ""}${part}`)}</small>`;
}

// The view: the search box at its top, then every task or the found ones.
export function allTasksView(panel: ChatsPanel, chats: AgentChats, query: string, actions: AllTasksActions) {
  const searching = queryWords(query).length > 0;
  const tasks = everyTask(panel, chats);
  const found = searching ? searchTasks(panel, chats, query) : [];
  const open = (chat: ChatView, target: MessageTarget | null) => actions.onOpen(chat.agentId, chat.id, target);
  const row = (chat: ChatView, at: number, title: Array<[number, number]> | null, hit: Found["hit"]) => {
    const last = hit ? null : lastLine(chats, chat);
    // The message the title was made from says nothing more than the marked title (the tap still opens at it).
    const repeats = hit !== null && title !== null && fold(hit.text).text.startsWith(fold(chatName(chat).replace(/…$/, "")).text);
    return html`<li><button type="button" class="button secondary all-task" data-all-task=${`${chat.agentId}/${chat.id}`} @click=${() => open(chat, hit?.target ?? null)}>
      <span class="all-task-title" data-all-title>${title ? marked(chatName(chat), title) : chatName(chat)}</span>
      ${hit && !repeats ? html`<span class="all-task-hit" data-all-hit>${hit.mine ? nothing : html`<span class="all-task-who">${t("allTasks.tallis")}</span>`}${marked(hit.text, hit.ranges)}</span>`
        : last ? html`<span class="task-last" data-task-last>${t("tasks.last", last)}</span>` : nothing}
      ${stateLine(chats, chat, at)}
    </button></li>`;
  };
  const body = panel.phase === "unknown" ? html`<div class="view-state"><span class="spinner" aria-hidden="true"></span><p>${t("common.loading")}</p></div>`
    : !tasks.length ? html`<p class="all-tasks-empty" data-all-empty>${t("allTasks.empty")}</p>`
    : searching && !found.length ? html`<p class="all-tasks-empty" role="status" data-all-none>${t("allTasks.none", query.trim())}</p>`
    : html`<ul class="all-tasks-list" data-all-list aria-label=${t("allTasks.title")}>${searching ? found.map((f) => row(f.chat, f.at, f.title, f.hit)) : tasks.map(({ chat, at }) => row(chat, at, null, null))}</ul>`;
  return html`<section class="management-view all-tasks-view" data-all-tasks>
    <header class="view-header"><div><h1>${t("allTasks.title")}</h1></div></header>
    <div class="all-tasks-search">${icon("search", 16)}<input type="search" maxlength=${MAX_QUERY} enterkeyhint="search" autocomplete="off" spellcheck="false"
      placeholder=${t("allTasks.search")} aria-label=${t("allTasks.search")} data-all-search .value=${query}
      @input=${(event: Event) => actions.onQuery((event.currentTarget as HTMLInputElement).value)}
      @keydown=${(event: KeyboardEvent) => {
        if (event.key === "Escape" && query) { event.preventDefault(); actions.onQuery(""); }
        if (event.key === "Enter") { event.preventDefault(); const first = found[0]; if (first) open(first.chat, first.hit?.target ?? null); }
      }}></div>
    ${body}
  </section>`;
}

// The task's address (all-tasks, integrator 2026-10-19): #task=<agent>/<chat> opens it, from the address bar or a link.
// It only names a task of the cell this session belongs to; the screen opens only a task the cell lists.
const TASK_ROUTE = /^[a-z0-9][a-z0-9_-]{0,39}\/c\d{1,6}$/;
export function readTaskRoute(hash: string): { agentId: string; chatId: string } | null {
  const value = new URLSearchParams(hash.replace(/^#/, "")).get("task");
  if (value === null || !TASK_ROUTE.test(value)) return null;
  const [agentId, chatId] = value.split("/") as [string, string];
  return { agentId, chatId };
}
// The address with this task in it (or none), the hash's other parts kept.
export function withTaskRoute(hash: string, key: string | null) {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  if (key) params.set("task", key); else params.delete("task");
  const rest = params.toString().replace(/%2F/g, "/");
  return rest ? `#${rest}` : "";
}
