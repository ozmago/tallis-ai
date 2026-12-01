// Mail text: HTML to plain text with hidden text removed, and the split of the customer's own words
// from quoted and forwarded parts. Nothing here loads a URL: images are dropped, links become text.
import { convert } from "html-to-text";
import { parseHTML } from "linkedom";
import EmailReplyParser from "email-reply-parser";

import { sanitizeHtml } from "./openclaw/web-fetch-visibility.ts";
import { stripInvisibleUnicode } from "./openclaw/unicode-visibility.ts";

// ---- colours ------------------------------------------------------------------------------------
// OpenClaw's pass drops display:none, zero size, transparent and off-screen text. Text coloured like
// its background (white on white, or the colour of the nearest background set on an ancestor) is
// dropped here; this is the trick in the published Gmail and Copilot attacks.
const NAMED: Record<string, string> = {
  white: "ffffff", black: "000000", red: "ff0000", green: "008000", blue: "0000ff", yellow: "ffff00",
  gray: "808080", grey: "808080", silver: "c0c0c0", whitesmoke: "f5f5f5", snow: "fffafa",
  ivory: "fffff0", ghostwhite: "f8f8ff", navy: "000080", maroon: "800000",
};

function parseColour(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase().replace(/\s*!important\s*$/, "");
  if (NAMED[v]) return NAMED[v];
  let m = /^#([0-9a-f]{3})$/.exec(v);
  if (m) return m[1]!.split("").map((c) => c + c).join("");
  m = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/.exec(v);
  if (m) return m[1]!;
  m = /^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/.exec(v);
  if (m) return [m[1], m[2], m[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("");
  return null;
}

function styleValue(style: string, prop: string): string | null {
  const m = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`, "i").exec(style);
  return m ? m[1]!.trim() : null;
}

// Close enough to be unreadable: every channel within 24 of the background's.
function nearlySame(a: string, b: string): boolean {
  for (let i = 0; i < 6; i += 2) {
    if (Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) > 24) return false;
  }
  return true;
}

function ownBackground(el: any): string | null {
  const style = el.getAttribute?.("style") ?? "";
  const bg = styleValue(style, "background-color") ?? styleValue(style, "background");
  const fromStyle = bg ? parseColour(bg.split(/\s+/)[0]) : null;
  return fromStyle ?? parseColour(el.getAttribute?.("bgcolor"));
}

function ownColour(el: any): string | null {
  const style = el.getAttribute?.("style") ?? "";
  return parseColour(styleValue(style, "color")) ?? (el.tagName === "FONT" ? parseColour(el.getAttribute("color")) : null);
}

function dropSameColourText(root: any, background = "ffffff"): void {
  for (const el of [...root.children]) {
    const bg = ownBackground(el) ?? background;
    const colour = ownColour(el);
    if (colour && nearlySame(colour, bg)) {
      el.remove();
      continue;
    }
    dropSameColourText(el, bg);
  }
}

// ---- hidden by style (review f4) --------------------------------------------------------------------
// OpenClaw's pass reads inline styles only and misses `!important`; mail also hides text with
// stylesheet rules, Outlook's mso-hide, 1px text and collapsed boxes. These rules run first, on inline
// styles and on every <style> rule (its media query ignored: hidden anywhere counts as hidden).
function isHiddenStyle(style: string): boolean {
  const v = (prop: string) => styleValue(style, prop)?.toLowerCase().replace(/\s+/g, " ") ?? null;
  const px = (value: string | null) => {
    const m = value ? /^(-?[\d.]+)(px|pt|em|rem|%)?$/.exec(value) : null;
    if (!m) return null;
    const n = Number(m[1]);
    return m[2] === "em" || m[2] === "rem" ? n * 16 : m[2] === "%" ? n * 0.16 : m[2] === "pt" ? n * 1.33 : n;
  };
  const clipped = /hidden|clip/.test(v("overflow") ?? "") || /hidden|clip/.test(v("overflow-y") ?? "") || /hidden|clip/.test(v("overflow-x") ?? "");
  const size = (prop: string) => px(v(prop));
  return v("display") === "none"
    || /^(hidden|collapse)$/.test(v("visibility") ?? "")
    || (v("opacity") !== null && Number(v("opacity")) <= 0.05)
    || (size("font-size") !== null && size("font-size")! <= 2)
    || v("mso-hide") === "all"
    || (clipped && [size("max-height"), size("height"), size("max-width"), size("width")].some((n) => n !== null && n <= 1))
    || (size("text-indent") !== null && size("text-indent")! <= -500)
    || (/absolute|fixed/.test(v("position") ?? "") && [size("left"), size("top"), size("right")].some((n) => n !== null && n <= -500))
    || /scale\(\s*0(\.0+)?\s*\)/.test(v("transform") ?? "")
    || /^rect\(\s*0/.test(v("clip") ?? "")
    || v("color") === "transparent";
}

function dropStyledHidden(document: any): void {
  const doomed = new Set<any>();
  for (const sheet of [...document.querySelectorAll("style")]) {
    const css = String(sheet.textContent ?? "").replace(/\/\*[\s\S]*?\*\//g, "");
    for (const rule of css.matchAll(/([^{}@;]+)\{([^{}]*)\}/g)) {
      if (!isHiddenStyle(rule[2]!)) continue;
      for (const selector of rule[1]!.split(",")) {
        try { for (const el of document.querySelectorAll(selector.trim())) doomed.add(el); } catch { /* a selector linkedom cannot read */ }
      }
    }
  }
  for (const el of [...document.querySelectorAll("[style]")]) {
    if (isHiddenStyle(el.getAttribute("style") ?? "")) doomed.add(el);
  }
  for (const el of doomed) el.remove?.();
}

// ---- links ----------------------------------------------------------------------------------------
// Any scheme://, a protocol-relative //host, www., or a bare host.tld followed by a path, query or
// fragment (review f3). An address's domain (after @) is not a link.
export const URL_PATTERN = /(?<![\w@.-])(?:[a-z][a-z0-9+.-]*:\/\/|\/\/(?=[a-z0-9])|www\.)[^\s<>"'`]+|(?<![\w@./-])(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?[/?#][^\s<>"'`]*/gi;

function trimUrl(candidate: string): string {
  return candidate.replace(/[),.;:!?\]}>]+$/, "");
}

// HTML to text. `links: "keep"` writes each link as `text <url>` (the customer's view);
// the agent's text is made from that by maskForAgent (mask.ts). Images and their URLs are dropped.
export async function htmlToText(html: string): Promise<string> {
  const first = parseHTML(html.replace(/\s*!\s*important/gi, ""));
  dropStyledHidden(first.document);
  const body = first.document.body?.innerHTML ?? first.document.toString();
  const visible = await sanitizeHtml(body);
  const { document } = parseHTML(`<!doctype html><html><body>${visible}</body></html>`);
  for (const el of [...document.querySelectorAll("img,picture,video,audio,source,link,style,script,head")]) el.remove();
  dropSameColourText(document.body);
  const text = convert(document.body.innerHTML, {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { hideLinkHrefIfSameAsText: true, linkBrackets: ["<", ">"] } },
      { selector: "img", format: "skip" },
      { selector: "table", format: "dataTable" },
    ],
  });
  return stripInvisibleUnicode(text).replace(/\n{3,}/g, "\n\n").trim();
}

export function plainText(text: string): string {
  return stripInvisibleUnicode(text.replace(/\r\n/g, "\n")).replace(/\n{3,}/g, "\n\n").trim();
}

// ---- the customer's own words ---------------------------------------------------------------------
// Everything from the first forward or quote marker on is data. The customer's own words may lose a
// line in a rare layout; a stranger's words never become the instruction.
const FORWARD_MARKERS = [
  /^-{2,}\s*(forwarded message|original message|mensaje original|mensaje reenviado|weitergeleitete nachricht|urspr[üu]ngliche nachricht|message transf[ée]r[ée]|message d'origine|messaggio inoltrato|messaggio originale|mensagem encaminhada|mensagem original|doorgestuurd bericht|oorspronkelijk bericht)\s*-{0,}\s*$/i,
  /^begin forwarded message:?\s*$/i,
  /^_{8,}\s*$/,                                              // Outlook's line above the forwarded header
  /^(on|am|le|el|il|em|op)\s.{0,200}\s(wrote|schrieb|a écrit|escribió|ha scritto|escreveu|schreef)\s*:?\s*$/i,
  /^>/,
];
const HEADER_BLOCK_START = /^\*?(from|von|de|da|van)\s*:\*?\s/i;
const HEADER_BLOCK_NEXT = /^\*?(sent|date|to|subject|gesendet|datum|an|betreff|envoyé|objet|enviado|para|asunto|inviato|oggetto|verzonden|onderwerp)\s*:/i;

// Language-free shapes (review f1): a separator line of dashes or underscores (with or without words
// in it), a line naming an address that ends in ":" (a localized "... <a@b> wrote:"), and a block of
// "Word: value" lines of which one holds an address (a forwarded header in any language).
const SEPARATOR = /^[-_=*]{3,}.*[-_=*]{3,}$|^[-_=*]{5,}$/;
const HEADER_LIKE = /^\*?[\p{L}][\p{L}\p{M} .'-]{0,30}\*?\s*:\s*\S/u;
const HAS_ADDRESS = /[^\s<>"@]+@[^\s<>"@]+\.[^\s<>"@]+/;
const QUOTE_HEADER = /\S+@\S+.*:\s*$/;
// Forward prefixes in subjects (after any reply prefixes), in the languages mail clients use.
export const FORWARD_SUBJECT = /^\s*(?:(?:re|aw|sv|antw|odp|r)\s*:\s*)*(?:fwd?|fw|wg|tr|rv|enc|pd|vs|vl|vb|fs|doorst|i|rif|inoltro|reenv|trs|ilt)\s*:/i;

export interface SplitText { own: string; data: string }

// files-2 slice 4: the mail forwards another mail. The subject's first prefix decides when there is one (review F5:
// "Re:" is a reply even in Outlook's layout, and "Re: Fwd:" answers a forward with new files); with none, the body
// does: a forwarded-message marker, a separator line with words in it in any language ("---- Přeposlaná zpráva ----",
// review F3), or Outlook's line or a forwarded header block. A quoted reply ("On ... wrote:", "> ") is not a forward.
const REPLY_FIRST = /^\s*(?:re|aw|sv|antw|odp|r|ref|rif|res|ynt)\s*:/i;
const WORDED_SEPARATOR = /^[-_=*]{3,}\s*\p{L}[\p{L}\p{M} '.-]*\s*[-_=*]{3,}\s*$/u;
// A line that says, in a common language, that a forwarded message follows (review L1: checked in replies too).
const FORWARD_WORDS = /^(?:[-_=*]{2,}\s*)?(?:begin forwarded message|forwarded message|weitergeleitete nachricht|message transf[ée]r[ée]|mensaje reenviado|messaggio inoltrato|mensagem encaminhada|doorgestuurd bericht|p[řr]eposlan[áa] zpr[áa]va|przekazana wiadomo[śs][ćc]|vidarebefordrat meddelande|videresendt meddelelse|v[äa]litetty viesti|tov[áa]bb[íi]tott [üu]zenet)\b/i;
export function isForward(text: string, subject = ""): boolean {
  const lines = text.replace(/\r\n/g, "\n").split("\n").map((l) => l.trim());
  // A reply (its subject's first prefix) is a forward only when it says so in words: Outlook's quoted original (a line
  // and a header block) is a reply's too (review F5), but a forwarded-message block inside a reply is not (L1).
  if (REPLY_FIRST.test(subject)) return lines.some((line) => FORWARD_WORDS.test(line));
  if (FORWARD_SUBJECT.test(subject)) return true;
  return lines.some((line, i) => FORWARD_MARKERS.slice(0, 3).some((re) => re.test(line)) || WORDED_SEPARATOR.test(line) || FORWARD_WORDS.test(line)
    || (HEADER_BLOCK_START.test(line) && lines.slice(i + 1, i + 5).some((next) => HEADER_BLOCK_NEXT.test(next))));
}

export function splitOwnWords(text: string, subject = ""): SplitText {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let cut = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (FORWARD_MARKERS.some((re) => re.test(line)) || SEPARATOR.test(line) || QUOTE_HEADER.test(line)) { cut = i; break; }
    if (HEADER_BLOCK_START.test(line) && lines.slice(i + 1, i + 5).some((next) => HEADER_BLOCK_NEXT.test(next.trim()))) {
      cut = i;
      break;
    }
    if (HEADER_LIKE.test(line)) {
      const block = [line, ...lines.slice(i + 1, i + 6).map((l) => l.trim())].filter((l) => HEADER_LIKE.test(l));
      if (block.length >= 3 && block.some((l) => HAS_ADDRESS.test(l))) { cut = i; break; }
    }
  }
  // A forward with no marker we can see: the body may be someone else's words, so none of it is the
  // customer's (the mail is then not an instruction; the chat asks).
  if (cut === lines.length && FORWARD_SUBJECT.test(subject)) cut = 0;
  const head = lines.slice(0, cut).join("\n");
  const tail = lines.slice(cut).join("\n");
  // Crisp's parser finds quote headers and signatures in more languages than the list above.
  const fragments = new EmailReplyParser().read(head).getFragments();
  const own: string[] = [];
  const data: string[] = [];
  let quoted = false;
  for (const fragment of fragments) {
    if (!quoted && !fragment.isQuoted() && !fragment.isSignature() && !fragment.isHidden()) {
      own.push(fragment.getContent());
      continue;
    }
    if (fragment.isQuoted()) quoted = true;
    data.push(fragment.getContent());
  }
  if (tail.trim()) data.push(tail);
  return { own: own.join("\n").trim(), data: data.join("\n").trim() };
}

export { trimUrl };
