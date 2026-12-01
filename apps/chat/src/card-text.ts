// fix-chat-cards (QA 2026-10-14): the short words on cards, notes and results. Pure functions over the catalogs (i18n.ts),
// so the tests run them without a browser.
import { t } from "./i18n.ts";

// A cut ("…") or a quote, bracket or sentence mark after a link is the sentence's, never the link's (QW6: a queued note
// quoting a cut request showed "henry-purcha%E2%80%A6%22"). What stays inside the link (a query) is still dropped whole.
const LINK_END = /(?:…|["'”’»)\]>.,;:!?])+$/u;
function shortLink(raw: string): string {
  const cut = raw.indexOf("…");
  const head = cut === -1 ? raw : raw.slice(0, cut);
  // Only the closing marks after the cut stay; anything else there was still the link (a query: Codex review).
  const tail = cut === -1 ? "" : /^(?:…|["'”’»)\]>.,;:!?])+/u.exec(raw.slice(cut))![0];
  const end = LINK_END.exec(head)?.[0] ?? "";
  const link = end ? head.slice(0, -end.length) : head;
  let shown: string;
  try { const url = new URL(link); shown = `${url.hostname.replace(/^www\./, "")}${url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "")}`; }
  catch { return t("chat.aLink"); }
  return `${shown}${end}${tail}`;
}

// A work note, as a short plain line: a URL shows only its host and path (a query can hold names or ids), Markdown
// marks go, and only the first line is kept.
export function stepLine(text: string, max = 100) {
  const first = text.split("\n").find((line) => line.trim()) ?? "";
  // The whole token up to a space goes, so a query holding ) ] or " never shows (review).
  const plain = first.replace(/\bhttps?:\/\/\S+/gi, shortLink).replace(/[*_`#>]+/g, "").replace(/\s+/g, " ").trim();
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain || t("chat.working");
}

// QW12: a stretch of work under a second says no "0s".
export function workedFor(from: string, to: string): string | null {
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (seconds === 0) return null;
  return t("chat.took", seconds);
}

// QW13: the agent's note on a card speaks to the person reading it, in one short line, or is not shown. A note about
// "the customer" or "the user" (the model's own words for the reader) is not shown: the card above says the action.
export function agentNote(reason: string, max = 120): string | null {
  const line = reason.replace(/\s+/g, " ").trim();
  if (!line || /\b(the (customer|user|client)|el (cliente|usuario))\b/i.test(line)) return null;
  const sentence = /^.+?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence;
}

// QM5: what an import added, counted as the customer ticked it (the cell may put several notes on one page).
export function importAddedLine(memory: number, learned: number): string {
  if (memory && learned) return t("memory.import.addedBoth", memory + learned, memory, learned);
  if (memory) return t("memory.import.addedMemory", memory);
  return t("memory.import.addedLearned", learned);
}
