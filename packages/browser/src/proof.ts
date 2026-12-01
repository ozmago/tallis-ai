// proof lane (2026-10-13, reviews research builds 4 and 9: "agents say done when they are not"): after an outward
// click the browser keeps what the customer can open to see what was done. The page's address (http(s) origin and path,
// plus only the query values that name an item: short plain values under names that are not secret-looking; Jev 02-url
// filtered_query 0.82) and a cropped picture of the element that confirms it, every
// form field painted over (decision 53: no passwords, no other page content). The confirming element, in order (Jev
// 03-element 0.59, my call): a live region (role status or alert, aria-live, output) whose text appeared or changed with the
// click; for a message, the smallest element that shows the sent text; else none (the address only, and only when the
// click opened a new page or a verifier read that page and said done). Kept per tenant at
// <stateRoot>/proofs/<attemptId>.json and .png (Jev 01-store B 1.0: the broker stays unchanged); the cell joins it
// to the receipt by attempt id and the completion audit refuses "done" without it. The model never reads it.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ElementHandle, Page } from "playwright-core";
import type { ProofView } from "@tallis/contracts";
import { newId, nowIso, sha256, writeFileDurable, writeJsonDurable } from "./util.ts";

export const PROOF_DIR = "proofs";
export const PROOF_MAX = { width: 720, height: 360 };     // CSS px of the crop; a larger element is cut to this
// Painted over in every picture: what a person types, picks or edits (a password, a card number, a draft), a widget
// that acts as a field, and any frame (a payment or sign-in frame: its own fields are out of the page's reach).
export const PROOF_MASK = "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=searchbox], [role=combobox], [role=spinbutton], iframe, frame, embed, object, canvas";
const LIVE = "[role=status], [role=alert], [aria-live]:not([aria-live=off]), output";
const PAD = 0;                                           // the crop is the element's own box (Codex round 2)
const ID = /^[A-Za-z0-9_-]{1,120}$/;

// What the proof JSON on disk holds: the view, and the picture's hash so a swapped file is never shown.
export interface ProofRecord extends ProofView { imageSha256?: string }

export const proofPaths = (stateRoot: string, attemptId: string) => ({
  json: join(stateRoot, PROOF_DIR, `${attemptId}.json`),
  png: join(stateRoot, PROOF_DIR, `${attemptId}.png`),
});

// The address the proof keeps: http(s) origin and path, nothing else; undefined for any other page (about:blank).
// A path that may carry a key (a sign-in, reset or session link, or a long random segment) keeps the origin only.
const TOKEN_PATH = /(?:^|\/)(?:session|sessions|token|tokens|auth|oauth|callback|reset|verify|verification|magic|login|signin|sign-in|confirm|activate|invite|unsubscribe|key|keys)(?:\/|$)/i;
const TOKEN_SEGMENT = /^[A-Za-z0-9_.~=+-]{20,}$/;
// A long segment of short words joined by dashes is a readable name (a slug), not a key.
const QUERY_SECRET = /token|session|sid|auth|key|code|sig|secret|pass|pwd|otp|mail|phone|user|login|ticket|nonce|state|hash|redirect|return|next|url/i;
const SLUG = /^[a-z0-9]{1,15}(?:-[a-z0-9]{1,15})+$/i;
export function proofUrl(u: string | undefined): string | undefined {
  if (!u) return undefined;
  try {
    const x = new URL(u);
    if (x.protocol !== "https:" && x.protocol !== "http:") return undefined;
    if (x.username || x.password) return undefined;
    let path = x.pathname;
    try { path = decodeURIComponent(path); } catch { /* as it is */ }
    if (TOKEN_PATH.test(path) || path.split("/").some((seg) => TOKEN_SEGMENT.test(seg) && !SLUG.test(seg))) return `${x.origin}/`;
    // The query keeps only what names an item (?id=123, ?item=blue-mug): no secret-looking name, a short plain value.
    const kept = [...x.searchParams].filter(([k, v]) => /^[A-Za-z_]{1,20}$/.test(k) && !QUERY_SECRET.test(k) && /^[A-Za-z0-9_.-]{1,16}$/.test(v)
      && !/(?=.*\d)(?=.*[A-Za-z]).{12,}/.test(v)).slice(0, 4);
    const query = kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
    return `${x.origin}${x.pathname}${query}`;
  } catch { return undefined; }
}

// Runs in the page before the click: the visible text of every live region, so a status that was already there is
// never taken for the click's own.
export async function liveTexts(page: Page): Promise<string[]> {
  try {
    return await page.evaluate((sel) => Array.from(document.querySelectorAll(sel))
      .map((e) => ((e as HTMLElement).innerText ?? "").replace(/\s+/g, " ").trim()).filter(Boolean), LIVE);
  } catch { return []; }
}

// Runs in the page after the click. Returns the confirming element, or null. A candidate must be plain (Codex review
// 2026-10-13): no field, frame, canvas or custom element inside it (a closed shadow root cannot be masked), no text that
// looks like a code, a key or a password, fully in view and not covered by anything else.
function confirming(arg: { live: string; mask: string; before: string[]; sent: string; max: { width: number; height: number } }): Element | null {
  const squash = (t: string) => t.replace(/\s+/g, " ").trim();
  const visible = (e: Element) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return s.display !== "none" && s.visibility !== "hidden" && r.width > 1 && r.height > 1; };
  const SECRET_WORDS = /\b(?:password|passcode|passwort|contrase[nñ]a|one[- ]?time|otp|pin|cvc|cvv|token|api[- ]?key|secret|code|codes|c[oó]digo|codice|key)\b/i;
  const plain = (e: Element, text: string) => {
    if (e.matches(arg.mask) || e.closest(arg.mask) || e.querySelector(`${arg.mask}, video`)) return false;
    if ([e, ...Array.from(e.querySelectorAll("*"))].some((x) => x.tagName.includes("-") || !!(x as HTMLElement).shadowRoot)) return false;
    // Slotted into a shadow root, or inside one Tallis can see: that root paints what it wants around it.
    if ((e as HTMLElement).assignedSlot || e.getRootNode() !== document) return false;
    for (let a = e.parentElement; a; a = a.parentElement) if (a.shadowRoot) return false;
    // A run of 4 or more digits, or a long word of mixed letters and digits, may be a code or a key.
    if (SECRET_WORDS.test(text) || /\d[\d\s-]{2,}\d/.test(text) || /(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{16,}/.test(text)) return false;
    const r = e.getBoundingClientRect();
    if (r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight) return false;
    // Nothing on top of it: the middle and the four corners hit the element itself.
    const inset = 2;
    for (const [x, y] of [[(r.left + r.right) / 2, (r.top + r.bottom) / 2], [r.left + inset, r.top + inset], [r.right - inset, r.top + inset], [r.left + inset, r.bottom - inset], [r.right - inset, r.bottom - inset]]) {
      const hit = document.elementFromPoint(x!, y!);
      if (!hit || !(hit === e || e.contains(hit))) return false;
    }
    // Nothing positioned over any part of it either (an overlay with pointer-events: none escapes the hit test).
    for (const o of Array.from(document.body.querySelectorAll("*"))) {
      if (o === e || e.contains(o) || o.contains(e)) continue;
      const st = getComputedStyle(o);
      if (st.position !== "fixed" && st.position !== "absolute" && st.position !== "sticky") continue;
      if (st.display === "none" || st.visibility === "hidden" || Number(st.opacity) === 0) continue;
      const q = o.getBoundingClientRect();
      if (q.width > 0 && q.height > 0 && q.left < r.right && q.right > r.left && q.top < r.bottom && q.bottom > r.top) return false;
    }
    return true;
  };
  const before = new Set(arg.before);
  for (const e of Array.from(document.querySelectorAll(arg.live))) {
    if (!visible(e)) continue;
    const text = squash((e as HTMLElement).innerText ?? "");
    // A region that holds a whole list (a thread marked aria-live) is not a confirmation: it would show other content.
    const r = e.getBoundingClientRect();
    if (text && !before.has(text) && text.length <= 300 && r.height <= arg.max.height && r.width <= arg.max.width * 2 && plain(e, text)) return e;
  }
  const sent = squash(arg.sent);
  const needle = sent.slice(0, 80).toLowerCase();
  if (needle.length < 2) return null;
  let best: Element | null = null;
  let bestLen = Infinity;
  for (const e of Array.from(document.body.querySelectorAll("*"))) {
    if (e.matches(arg.mask) || e.closest(arg.mask) || e.querySelector(arg.mask) || ["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE"].includes(e.tagName)) continue;
    const text = squash((e as HTMLElement).innerText ?? "").toLowerCase();
    if (!text.includes(needle) || !visible(e)) continue;
    // The smallest, and the last of equal size (the newest message in a thread).
    if (text.length <= bestLen) { best = e; bestLen = text.length; }
  }
  // The message is the customer's own approved text; what is around it must still be plain.
  return best && plain(best, squash((best as HTMLElement).innerText ?? "").split(sent).join(" ")) ? best : null;
}

export interface CaptureInput {
  page: Page;
  stateRoot: string;
  attemptId: string;
  beforeUrl: string;                  // the page the click was on
  liveBefore: string[];               // liveTexts() before the click
  sentText?: string;                  // a message's own text (never stored; only used to find its element)
  verifiedDone: boolean;              // a verifier read the page after the click and said done
}

// Takes the picture (if an element confirms it) and writes the proof. Returns null when there is no proof: no
// confirming element, and the click neither opened a new page nor was verified done. Never throws.
export async function captureProof(o: CaptureInput): Promise<ProofView | null> {
  if (!ID.test(o.attemptId)) return null;
  const url = proofUrl(o.page.url());
  let png: Buffer | null = null;
  let size: { width: number; height: number } | null = null;
  let el: ElementHandle | null = null;
  try {
    const handle = await o.page.evaluateHandle(confirming, { live: LIVE, mask: PROOF_MASK, before: o.liveBefore, sent: o.sentText ?? "", max: PROOF_MAX });
    el = handle.asElement() as ElementHandle | null;
    if (!el) await handle.dispose();
  } catch { el = null; }
  if (el) {
    try {
      // Never a scroll (a page may act on it): an element out of view gives no picture (confirming() checks it is in view).
      const box = await el.boundingBox();
      const view = o.page.viewportSize();
      if (box && box.width >= 2 && box.height >= 2) {
        const x = Math.max(0, Math.floor(box.x - PAD));
        const y = Math.max(0, Math.floor(box.y - PAD));
        let width = Math.min(Math.ceil(box.width + 2 * PAD), PROOF_MAX.width);
        let height = Math.min(Math.ceil(box.height + 2 * PAD), PROOF_MAX.height);
        if (view) { width = Math.min(width, view.width - x); height = Math.min(height, view.height - y); }
        if (width >= 2 && height >= 2) {
          png = await o.page.screenshot({ clip: { x, y, width, height }, mask: [o.page.locator(PROOF_MASK)], maskColor: "#8a8a8a",
            caret: "hide", scale: "css", type: "png", timeout: 3000 });  // animations as they are: finishing them runs page code
          size = { width, height };
        }
      }
    } catch { png = null; size = null; }
    await el.dispose().catch(() => {});
  }
  const moved = !!url && url !== proofUrl(o.beforeUrl);
  if (!png && !(url && (moved || o.verifiedDone))) return null;
  const paths = proofPaths(o.stateRoot, o.attemptId);
  const record: ProofRecord = { proofId: newId("prf"), attemptId: o.attemptId, ...(url ? { url } : {}), capturedAt: nowIso() };
  try {
    if (png && size) {
      writeFileDurable(paths.png, png);
      record.image = size;
      record.imageSha256 = sha256(png);
    }
    writeJsonDurable(paths.json, record);
  } catch { return null; }
  return viewOf(record);
}

const viewOf = (r: ProofRecord): ProofView => ({ proofId: r.proofId, attemptId: r.attemptId, ...(r.url ? { url: r.url } : {}), ...(r.image ? { image: r.image } : {}), capturedAt: r.capturedAt });

// The proof kept for an attempt, or null. A picture whose hash does not match is dropped (the address stays).
export function readProof(stateRoot: string, attemptId: string): ProofView | null {
  if (typeof attemptId !== "string" || !ID.test(attemptId)) return null;
  const paths = proofPaths(stateRoot, attemptId);
  let r: ProofRecord;
  try { r = JSON.parse(readFileSync(paths.json, "utf8")) as ProofRecord; } catch { return null; }
  if (!r || r.attemptId !== attemptId || typeof r.proofId !== "string" || !ID.test(r.proofId)) return null;
  const url = proofUrl(r.url);
  const out: ProofRecord = { proofId: r.proofId, attemptId, ...(url ? { url } : {}), capturedAt: String(r.capturedAt) };
  if (r.image && typeof r.imageSha256 === "string" && proofImage(stateRoot, attemptId, r.imageSha256)) out.image = { width: Number(r.image.width), height: Number(r.image.height) };
  return out.url || out.image ? viewOf(out) : null;
}

// The picture of one proof, by its id: the record read once, the bytes checked against that same record's hash (Codex
// review: a record and a picture swapped between two reads are never served under the first record's id).
export function proofImageById(stateRoot: string, attemptId: string, proofId: string): Buffer | null {
  if (!ID.test(attemptId)) return null;
  let r: ProofRecord;
  try { r = JSON.parse(readFileSync(proofPaths(stateRoot, attemptId).json, "utf8")) as ProofRecord; } catch { return null; }
  if (!r || r.proofId !== proofId || r.attemptId !== attemptId || !r.image || typeof r.imageSha256 !== "string") return null;
  return proofImage(stateRoot, attemptId, r.imageSha256);
}

// The picture's bytes when they match the hash the proof holds, else null.
export function proofImage(stateRoot: string, attemptId: string, expected?: string): Buffer | null {
  if (!ID.test(attemptId)) return null;
  const paths = proofPaths(stateRoot, attemptId);
  if (!existsSync(paths.png)) return null;
  let want = expected;
  if (want === undefined) {
    try { want = (JSON.parse(readFileSync(paths.json, "utf8")) as ProofRecord).imageSha256; } catch { return null; }
  }
  if (typeof want !== "string") return null;
  try { const bytes = readFileSync(paths.png); return sha256(bytes) === want ? bytes : null; } catch { return null; }
}
