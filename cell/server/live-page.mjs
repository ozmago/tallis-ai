















import { signInStepInPage } from "../../packages/browser/src/sign-in-watch.ts";

// Runs in the page (an isolated world). Kept to plain DOM so any page answers the same way.
function pageSigns(focusCode) {
  const shown = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden" && !e.disabled && !e.readOnly;
  const roots = [];
  const walk = (root, depth) => {
    if (depth > 4) return;
    roots.push(root);
    for (const el of root.querySelectorAll("*")) if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
    for (const frame of root.querySelectorAll("iframe")) { try { if (frame.contentDocument) walk(frame.contentDocument, depth + 1); } catch (e) { /* another origin */ } }
  };
  walk(document, 0);
  const inputs = roots.flatMap((root) => Array.from(root.querySelectorAll("input"))).filter(shown);
  const NOT_CODE = /zip|postal|post.?code|promo|coupon|voucher|discount|gift|country|area|referral|invite|search|captcha/i;
  const CODE_WORD = /(^|[^a-z])(otp|one.?time|code|pin|passcode|verification|verify|2fa|mfa|totp|token)([^a-z]|$)/i;
  const words = (e) => [e.name, e.id, e.getAttribute("aria-label"), e.placeholder, e.getAttribute("data-testid")].filter(Boolean).join(" ");
  const textual = (e) => ["text", "tel", "number", "password", ""].includes(e.type);
  const single = (e) => textual(e) && e.maxLength === 1;
  const isCode = (e) => {
    if (!textual(e) && e.type !== "password") return false;
    if (e.autocomplete === "one-time-code") return true;
    const w = words(e);
    if (NOT_CODE.test(w)) return false;
    if (e.type !== "password" && CODE_WORD.test(w)) return true;
    // (A short number box alone is no code: a phone extension or a year looks the same. Codex review 4.)
    // One digit box after another: a code split over 4 to 8 boxes.
    if (single(e)) { const group = Array.from(e.parentElement?.querySelectorAll("input") ?? []).filter(single); return group.length >= 4 && group.length <= 8; }
    return false;
  };
  const codes = inputs.filter(isCode);
  const password = inputs.some((e) => e.type === "password" && !isCode(e));
  let active = document.activeElement;
  for (let i = 0; i < 6 && active; i += 1) {
    const inner = active.shadowRoot?.activeElement ?? (active.tagName === "IFRAME" ? (() => { try { return active.contentDocument?.activeElement; } catch (e) { return null; } })() : null);
    if (!inner) break;
    active = inner;
  }
  const focus = !active || active.tagName !== "INPUT" ? (active?.isContentEditable || active?.tagName === "TEXTAREA" ? "text" : null)
    : isCode(active) ? "code" : active.type === "password" ? "password" : "text";
  // signin-flow (the novice persona, tablet: "it says Signed out under my email; am I not signed in already?"): an account
  // chooser, a page with no box to type in that offers a remembered account by its masked address (p***@...). Only the
  // pattern is tested; none of the page's text leaves it.
  const typeable = (e) => !["checkbox", "radio", "submit", "button", "reset", "image", "range", "color", "file", "hidden"].includes(e.type);
  const chooser = () => !inputs.some(typeable) && roots.some((root) => Array.from(root.querySelectorAll("a, button, [role=button], [role=link]"))
    .some((e) => shown(e) && /[\w.+-]*[*•·]{2,}[\w.*•·+-]*@[\w*•·-]+(\.[\w*•·-]+)+/.test(e.textContent ?? "")));
  const sign = codes.length ? "code" : password ? "sign_in" : chooser() ? "choose" : null;
  let via = null;
  if (sign === "code") {
    const text = (document.body?.innerText ?? "").slice(0, 20000);
    // Only a masked address or number says where a code went (a contact address in the footer says nothing).
    if (/[\w.+-]*[*•·]{2,}[\w.*•·+-]*@[\w*•·-]+(\.[\w*•·-]+)+/.test(text)) via = "email";
    else if (/(\+\d[\d\s]{1,4})?[*•·xX]{2,}[\s-]?\d{2,4}\b/.test(text)) via = "phone";
  }
  // The address's host only: no text the page writes itself reaches the line (Codex review 2: a page could put a password
  // or its own wording there).
  const site = location.hostname.replace(/^www\./, "") || null;
  let focused = false;
  // Only when nothing has focus (Codex review 5: never from a box, an editor or a button the customer is on).
  if (focusCode && sign === "code" && (!active || active === document.body || active === document.documentElement)) {
    try { codes[0].focus(); focused = document.activeElement === codes[0] || codes[0].getRootNode().activeElement === codes[0]; } catch (e) { /* the page refused */ }
  }
  return { sign, focus: focused ? "code" : focus, via: sign === "code" ? via : null, site, focused };
}

const NONE = Object.freeze({ sign: null, focus: null, via: null, site: null, focused: false });

// magic-link: the page check's answer (signInStepInPage) as the screen's sign. "mail": a wait for a sign-in link by
// mail (SH5: Paste link); "approve": a wait to approve this device or sign-in from the mail or phone, the page goes on
// by itself (SH8: never pasted over); "mail_ask": the page that asks where to email a sign-in link (SH7: the line
// comes before the mail does). null: none of these.
export function stepSign(step) {
  if (!step || typeof step !== "object") return null;
  if (step.step === "wait" && step.approve === true) return "approve";
  if (step.step === "wait" && step.mail === true) return "mail";
  if (step.step === "" && step.askLink === true) return "mail_ask";
  return null;
}
const STEP_SIGNS = ["mail", "approve", "mail_ask"];

// live-tab-f2 (the after-turn hold only): an e-mail box counts as a sign-in step only with a sign-in or sign-in-link word
// in its own form or dialog (else its section, else the page), so a newsletter or discount box beside a "send me a
// sign-in link" elsewhere on the page holds nothing. Runs in the page (an isolated world); reads no box's value.
function emailAskInForm() {
  const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const WORDS = /\b(?:sign ?in|log ?in|login|magic link|(?:e-?mail|send) me (?:a |the )?(?:sign[- ]?in |log[- ]?in |magic |secure )?link|send (?:a |the )?(?:sign[- ]?in |log[- ]?in |magic |secure )?link)\b|inicia(?:r)? sesi[oó]n|env[ií]a(?:me|rme)? un enlace|enlace m[aá]gico|se connecter|lien magique|anmelden|accedi|inloggen|entrar/i;
  const boxes = Array.from(document.querySelectorAll("input")).filter((e) => seen(e) && (e.type === "email" || /e-?mail|correo|courriel/i.test(`${e.name} ${e.id} ${e.placeholder} ${e.getAttribute("aria-label") ?? ""}`)));
  return boxes.some((box) => {
    const scope = box.closest("form, dialog, [role=dialog], [role=form]") ?? box.closest("section, main") ?? document.body;
    const labels = Array.from(scope.querySelectorAll("button, input[type=submit], input[type=button], a, label")).map((e) => e.innerText || e.value || e.getAttribute("aria-label") || "").join(" ");
    return WORDS.test(`${scope.querySelector("h1, h2, h3, legend")?.textContent ?? ""} ${labels}`);
  });
}

// `windows`: a BrowserWindows (its shown() and cdp()). Answers NONE when nothing can be read.
// focus: false (live-tab-r1, a native turn's end): the signs only; no code box is ever focused by this reader.
// live-tab-idstep (a live miss, 2026-11-08: an identifier-first sign-in, an e-mail or phone box first and the password on
// the next page): one or two boxes to type in, no password box, one of them for an e-mail, phone or user name, and a
// sign-in word in that box's own form or dialog (else its section) or in the page's title or main heading. A newsletter,
// discount or contact box (no sign-in word there; a header link is no heading) holds nothing. Reads no box's value.
function identifierStepInPage() {
  const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden" && !e.disabled;
  // A heading that IS a sign-in phrase (optionally "to/with/or …"), never one that
  // only mentions it ("How to log in to …", "Login help", "Newsletter anmelden", "Entrar em contato"): the idstep verifier.
  const SIGN = /^(?:sign[ -]?in(?:to)?|log[ -]?in(?:to)?|login|inicia(?:r)? sesi[oó]n|iniciar sess[aã]o|fazer login|se connecter|connexion|anmelden|einloggen|accedi|inloggen|entrar)(?:\s+(?:to|with|in|or|your|en|con|a|para|com|o|ou|à|au|bei|mit|oder|bij|met|op|su)\b.*)?[.!]?$/i;
  const seenHead = (h) => h.getClientRects().length > 0 && getComputedStyle(h).visibility !== "hidden";
  const heads = (root, which) => Array.from(root.querySelectorAll(which)).filter(seenHead).map((h) => (h.textContent ?? "").replace(/\s+/g, " ").trim());
  const ID = /e-?mail|phone|user ?name|login|identifier|correo|tel[eé]fono|usuario|courriel/i;
  const typeable = (e) => !["hidden", "checkbox", "radio", "submit", "button", "reset", "image", "range", "color", "file"].includes(e.type);
  const boxes = Array.from(document.querySelectorAll("input")).filter((e) => seen(e) && typeable(e));
  if (!boxes.length || boxes.length > 2 || boxes.some((e) => e.type === "password")) return false;
  const words = (e) => `${Array.from(e.labels ?? []).map((l) => l.textContent).join(" ")} ${e.getAttribute("aria-label") ?? ""} ${e.placeholder ?? ""} ${e.name} ${e.id}`;
  const id = boxes.find((e) => ["email", "tel", "text", ""].includes(e.type) && (/username|email|tel/.test(e.autocomplete || "") || e.type === "email" || ID.test(words(e))));
  if (!id) return false;
  const scope = id.closest("form, dialog, [role=dialog], [role=form]") ?? id.closest("section");
  // The way on from the box is a sign-in step's own (Next, Continue, Sign in, Log in), never Send, Post or Subscribe: the
  // nearest buttons around the box (the idstep verifier's second pass: a title alone let an article or a help page in).
  // The verifier's third pass: every button up to four levels around the box (a nearer "Forgot email?" or a country
  // code button hides no Next), an icon or arrow button by its name, and a phone step's "Send code".
  const GO = /^(?:next|continue|sign[ -]?in|log[ -]?in|login|send(?: me)?(?: a)? code|get(?: a)? code|text me(?: a code)?|siguiente|continuar|iniciar sesi[oó]n|entrar|enviar c[oó]digo|suivant|continuer|se connecter|weiter|anmelden|einloggen|avanti|accedi|volgende|doorgaan|inloggen|pr[oó]ximo|seguinte)\b/i;
  const named = (b) => { const shown = (b.innerText || b.value || "").replace(/\s+/g, " ").trim(); return /\p{L}/u.test(shown) ? shown : (b.getAttribute("aria-label") || b.title || shown).trim(); };
  // A box in a form (or a dialog) goes on by that form's (or dialog's) own buttons only (the verifier's fifth pass: a
  // page's Sign in button made a newsletter form's box a sign-in); a box in neither, by every button up to four levels.
  // A box in neither: the nearest ring (up to four levels) with a button other than a box's helper (Forgot, Show, a
  // country code: the verifier's third pass) decides (the sixth: a page's Sign in button beside a newsletter div's
  // Subscribe made its box a sign-in).
  const HELPER = /^(?:forgot|show|hide|clear|use (?:a |your )?(?:phone|e-?mail)|\+?\d{1,4}\b|[A-Z]{2}$|×|x$)|country|region|pa[ií]s/i;
  const buttonsIn = (ring) => Array.from(ring.querySelectorAll("button, input[type=submit], input[type=button], [role=button]")).filter(seen).map(named);
  let ways = [];
  const box = id.closest("form, [role=form]") ?? id.closest("dialog, [role=dialog]");
  if (box) ways = buttonsIn(box);
  else for (let i = 0, around = id.parentElement; i < 4 && around && !ways.some((t) => !HELPER.test(t)); i += 1, around = around.parentElement) ways = buttonsIn(around);
  if (!ways.some((text) => GO.test(text))) return false;
  // The heading that names the box: its own form's or dialog's; else the page's FIRST seen heading (outside a footer,
  // aside or nav) above the box, when every seen heading from it down to the box is a sign-in phrase. Never the title. The verifier's fourth pass: a sidebar
  // or footer heading, a help article's section and a title alone made false holds. The agent's own ask still holds on any
  // page (the live miss), so this reader errs on the side of no hold.
  // Its own headings: its form's and its dialog's (a dialog's heading may sit outside the form in it).
  const own = [id.closest("form, [role=form]"), id.closest("dialog, [role=dialog]"), scope].filter(Boolean).flatMap((s) => heads(s, "h1, h2, h3, legend, [role=heading]"));
  const pageHeads = Array.from(document.querySelectorAll("h1, h2, h3, [role=heading]")).filter((h) => seenHead(h) && !h.closest("footer, aside, nav"));
  const above = pageHeads.filter((h) => h.compareDocumentPosition(id) & Node.DOCUMENT_POSITION_FOLLOWING);
  const text = (h) => (h.textContent ?? "").replace(/\s+/g, " ").trim();
  const firstToBox = above.length && above[0] === pageHeads[0] && above.every((h) => SIGN.test(text(h)));
  return own.some((t) => SIGN.test(t)) || Boolean(firstToBox);
}

// emailInForm: true (live-tab-f2, the after-turn hold): a "mail_ask" counts only when emailAskInForm says so; and
// (live-tab-idstep) an identifier-first step is the sign "identifier" (the after-turn hold only).
export function livePageReader({ windows, worldName = "tallis-live-page", focus = true, emailInForm = false }) {
  const focusedOn = new Map();   // tab id -> the page load (its loader) its code box was focused on: once a page
  return async function read() {
    let shown;
    try { shown = await windows.shown(); } catch { return NONE; }
    const tab = shown?.front;
    const url = shown?.tabs?.find((candidate) => candidate.id === tab)?.url ?? "";
    if (!tab || !/^https?:/i.test(url)) return NONE;
    const cdp = await windows.cdp();
    let sessionId = null;
    try {
      ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId: tab, flatten: true }));
      const { frameTree } = await cdp.send("Page.getFrameTree", {}, sessionId);
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName }, sessionId);
      const load = `${frameTree.frame.loaderId ?? ""} ${url}`;
      const focusCode = focus && focusedOn.get(tab) !== load;
      const { result } = await cdp.send("Runtime.evaluate", { expression: `(${pageSigns.toString()})(${focusCode})`, contextId: executionContextId, returnByValue: true }, sessionId);
      const value = result?.value;
      if (!value || typeof value !== "object") return NONE;
      if (value.sign === "code" && focusCode) focusedOn.set(tab, load);
      // magic-link: a page with no password or code box may be a mail wait, a device approval or a page that asks for an
      // email to send a link to (the page check's own read).
      let step = null;
      if (!value.sign) {
        const read = await cdp.send("Runtime.evaluate", { expression: `(${signInStepInPage.toString()})()`, contextId: executionContextId, returnByValue: true }, sessionId);
        step = stepSign(read?.result?.value);
        if (step === "mail_ask" && emailInForm) {
          const here = await cdp.send("Runtime.evaluate", { expression: `(${emailAskInForm.toString()})()`, contextId: executionContextId, returnByValue: true }, sessionId);
          if (here?.result?.value !== true) step = null;
        }
        if (!step && emailInForm) {
          const first = await cdp.send("Runtime.evaluate", { expression: `(${identifierStepInPage.toString()})()`, contextId: executionContextId, returnByValue: true }, sessionId);
          if (first?.result?.value === true) step = "identifier";
        }
      }
      return {
        sign: value.sign === "code" || value.sign === "sign_in" || value.sign === "choose" ? value.sign : STEP_SIGNS.includes(step) || (emailInForm && step === "identifier") ? step : null,
        focus: ["password", "code", "text"].includes(value.focus) ? value.focus : null,
        via: value.via === "email" || value.via === "phone" ? value.via : null,
        site: typeof value.site === "string" ? value.site.slice(0, 60) : null,
        focused: value.focused === true,
      };
    } catch {
      return NONE;
    } finally {
      if (sessionId) cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    }
  };
}

export { pageSigns, emailAskInForm, identifierStepInPage, NONE as NO_SIGNS };

// paste-restart (BUGS MG4: one key of a pasted password lost, once, seconds after the cell's browser restarted; the cause
// could not be found): did a paste typed as keys on the computer's live screen arrive? The screen sends only how many
// characters it typed and a salted digest of them, never the text; the cell asks the tab in front, in an isolated world,
// whether the box with focus (or its row of one-character code boxes) now holds that many characters with that digest.
// The value never leaves the page.
//
// SHA-256 of a string's UTF-8 bytes, in hex: plain JavaScript, so the same function runs in the live screen and in the
// cell's page (crypto.subtle is missing on a page that is not a secure context).
export function sha256(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text)));
  const length = bytes.length;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const bits = length * 8;
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? Math.floor(bits / 2 ** (8 * i)) & 0xff : (bits >>> (8 * i)) & 0xff);
  const K = [];
  const frac = (x) => ((x - Math.floor(x)) * 2 ** 32) >>> 0;
  for (let n = 2, found = 0, H0 = []; found < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (!prime) continue;
    if (found < 8) H0.push(frac(Math.sqrt(n)));
    K.push(frac(Math.cbrt(n)));
    found++;
    if (found === 64) K.h0 = H0;
  }
  const h = K.h0.slice();
  const r = (x, n) => (x >>> n) | (x << (32 - n));
  const w = new Array(64);
  for (let at = 0; at < bytes.length; at += 64) {
    for (let i = 0; i < 16; i++) w[i] = (bytes[at + 4 * i] << 24) | (bytes[at + 4 * i + 1] << 16) | (bytes[at + 4 * i + 2] << 8) | bytes[at + 4 * i + 3];
    for (let i = 16; i < 64; i++) {
      const s0 = r(w[i - 15], 7) ^ r(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = r(w[i - 2], 17) ^ r(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }
    let [a, b, c, d, e, f, g, k] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (k + (r(e, 6) ^ r(e, 11) ^ r(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const t2 = ((r(a, 2) ^ r(a, 13) ^ r(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
    h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
  }
  return h.map((x) => (x >>> 0).toString(16).padStart(8, "0")).join("");
}
// What the digest is taken of: the characters (code points). plainCount: how many of them are not spaces or dashes.
export function pasteChars(text) {
  return Array.from(String(text));
}
export function plainCount(text) {
  return Array.from(String(text)).filter((c) => !/[\s‐-―-]/.test(c)).length;
}

// Runs in the page (an isolated world). true: the box with focus holds the paste (a password box: exactly the paste and
// nothing else, so a second paste on top of a short one is not taken as whole; another box: the paste somewhere in it;
// a code over one-character boxes: the row's boxes together, wrapped or not). false: it does not. null: nothing can be
// said: no text box has focus (a link, the page itself, a box in a frame of another origin), or a box that is no
// password holds as many characters as the paste once spaces and dashes are left out (it may format what it gets; no
// digest of the paste without them ever leaves the screen, Codex review).
function pasteHeld(count, salt, digest, plain, sha) {
  let active = document.activeElement;
  for (let depth = 0; depth < 6 && active; depth++) {
    if (active.shadowRoot?.activeElement) { active = active.shadowRoot.activeElement; continue; }
    if (active.tagName === "IFRAME") { try { const inner = active.contentDocument?.activeElement; if (inner && inner !== active.contentDocument.body) { active = inner; continue; } } catch (e) { /* another origin */ } return null; }
    break;
  }
  const view = active?.ownerDocument?.defaultView;
  if (!view || !(active instanceof view.HTMLInputElement || active instanceof view.HTMLTextAreaElement)) return null;
  const chars = (value) => Array.from(String(value));
  const holds = (value) => { const have = chars(value); for (let at = 0; at + count <= have.length; at++) if (sha(salt + have.slice(at, at + count).join("")) === digest) return true; return false; };
  if (active.maxLength === 1) {
    // The row of one-character boxes the focused one is in: the nearest ancestor (up to 4 up) holding 4 to 8 of them.
    let row = null;
    for (let up = active.parentElement, depth = 0; up && depth < 4 && !row; up = up.parentElement, depth++) {
      const boxes = Array.from(up.querySelectorAll("input")).filter((box) => box.maxLength === 1);
      if (boxes.length >= 4 && boxes.length <= 8) row = boxes;
    }
    if (row) return holds(row.map((box) => box.value).join(""));
  }
  if (active.type === "password") return chars(active.value).length === count && holds(active.value);
  if (holds(active.value)) return true;
  const separators = /[\s‐-―-]/;
  const have = chars(active.value);
  if (have.some((c) => separators.test(c)) && have.filter((c) => !separators.test(c)).length >= plain) return null;
  return false;
}

// `windows`: a BrowserWindows (its shown() and cdp()). check({ count, salt, digest, plain }, { may, waitMs }) answers
// true (arrived), false (not there after waitMs: keys still on their way are waited for) or null (nothing can be said).
// The check stays with the tab and the page it first reads: another tab in front or a new page (an Enter that sent the
// form) answers null. `may` (the customer still holds the screen, no run drives the browser) is asked before each look,
// right before the page is read and again after it (Codex review).
export function pasteChecker({ windows, worldName = "tallis-live-paste", stepMs = 120 }) {
  return async function check({ count, salt, digest, plain = count }, { may = () => true, waitMs = 2500 } = {}) {
    const end = Date.now() + waitMs;
    let first = null;
    for (;;) {
      if (!may()) return null;
      const answer = await look();
      if (answer !== false || Date.now() >= end) return answer;
      await new Promise((resolve) => setTimeout(resolve, stepMs));
    }
    async function look() {
      let shown;
      try { shown = await windows.shown(); } catch { return null; }
      const tab = shown?.front;
      const url = shown?.tabs?.find((candidate) => candidate.id === tab)?.url ?? "";
      if (!tab || !/^https?:/i.test(url)) return null;
      const cdp = await windows.cdp();
      let sessionId = null;
      try {
        ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId: tab, flatten: true }));
        const { frameTree } = await cdp.send("Page.getFrameTree", {}, sessionId);
        const page = `${tab} ${frameTree.frame.loaderId ?? ""}`;
        first ??= page;
        if (page !== first) return null;
        const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName }, sessionId);
        const args = [count, salt, digest, plain].map((arg) => JSON.stringify(arg)).join(",");
        if (!may()) return null;
        const { result } = await cdp.send("Runtime.evaluate", { expression: `(${pasteHeld.toString()})(${args}, ${sha256.toString()})`, contextId: executionContextId, returnByValue: true }, sessionId);
        if (!may()) return null;
        return typeof result?.value === "boolean" ? result.value : null;
      } catch {
        return null;
      } finally {
        if (sessionId) cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
      }
    }
  };
}

const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// The live screen's lines (the VNC page and the screencast page): style, markup and a script that runs in the page's
// own script (it reads its `over` and `framed`). Every second while the screen shows (magic-link: a sign-in mail's line must
// show before the person goes to their mail), GET <base>/page:
//   ST2  a password or code box takes focus: one short line on how to paste, for a few seconds (a computer only)
//   ST4  a code page: one plain line where the code went, while it shows (only when no chat frames the page)
// native-browse (BUGS A1, real Android 2026-10-18): a line over the page covered its top field. A touch screen gets no
// paste line (the phone's own field over the page pastes, live screen bridge), and a framed page shows no code line:
// the chat that frames it says it in its own strip above the page instead.
//   ST3  an idle close coming (not on a sign-in or code page, which keeps the screen open): one line with Keep it open
// The chat that frames the page hears each change ({ source: "tallis-live", state: "page", sign, focus, code }).
// #say is the page's own short line slot (a paste that did not arrive).
export function pageLook({ base, w }) {
  const words = {
    hintMac: w("live.pasteHintMac"), hintKeys: w("live.pasteHintKeys"),
    code: w("live.code"), codeEmail: w("live.codeEmail"), codePhone: w("live.codePhone"), choose: w("live.choose"),
  };
  const style = `
    #lines{position:fixed;left:50%;top:8px;transform:translateX(-50%);width:max-content;max-width:calc(100% - 32px);display:flex;flex-direction:column;align-items:center;gap:6px;z-index:6;pointer-events:none}
    #lines>*{margin:0;padding:8px 12px;border-radius:8px;background:#333;color:#fff;font:14px/1.35 system-ui,sans-serif;text-align:center;box-shadow:0 2px 8px rgba(0,0,0,.2)}
    #lines>[hidden]{display:none}
    #warn{display:flex;align-items:center;gap:10px;pointer-events:auto}
    #warn button{min-height:32px;border:0;border-radius:6px;background:#fff;color:#111;font:inherit;padding:0 10px}`;
  const markup = `<div id="lines">
    <p id="codeline" role="status" data-code-line hidden></p>
    <p id="hint" role="status" data-paste-hint hidden></p>
    <p id="say" role="status" hidden></p>
    <p id="warn" role="status" data-closing hidden><span>${escape(w("live.closingSoon"))}</span><button id="keepopen" type="button">${escape(w("live.keepOpen"))}</button></p>
  </div>`;
  const script = `
    (() => {
      const words = ${JSON.stringify(words).replace(/</g, "\\u003c")};
      const touchScreen = () => window.matchMedia("(pointer: coarse), (max-width: 600px)").matches;
      const onMac = /Mac|iPhone|iPad/.test(navigator.platform || "") || /Mac OS X/.test(navigator.userAgent);
      const codeLine = document.getElementById("codeline"), hint = document.getElementById("hint"), warn = document.getElementById("warn");
      let seen = { sign: null, focus: null, code: "" }, hintTimer = null;
      // The page's one line: where a code went, or (signin-flow) at an account chooser what to tap. It travels as \`code\`.
      const codeText = (p) => p.sign === "choose" ? words.choose : p.sign !== "code" ? "" : (p.via === "email" ? words.codeEmail : p.via === "phone" ? words.codePhone : words.code).replace("{site}", p.site || "");
      const look = async () => {
        if (over) return;
        if (document.visibilityState === "visible") {
          try {
            const answer = await fetch(${JSON.stringify(`${base}/page`)}, { credentials: "same-origin", cache: "no-store" });
            const p = answer.ok ? await answer.json() : null;
            if (p && !over) {
              const code = codeText(p);
              const focus = p.focus === "password" || p.focus === "code" ? p.focus : null;
              if (code !== seen.code) { codeLine.textContent = code; codeLine.hidden = !code || framed; }
              if (focus && focus !== seen.focus && !code && !touchScreen()) {
                hint.textContent = onMac ? words.hintMac : words.hintKeys;
                hint.hidden = false; clearTimeout(hintTimer); hintTimer = setTimeout(() => { hint.hidden = true; }, 6000);
                document.body.dataset.hints = String(Number(document.body.dataset.hints || 0) + 1);
              }
              if (!focus || code || touchScreen()) hint.hidden = true;
              if (p.sign !== seen.sign || focus !== seen.focus || code !== seen.code) {
                try { if (framed) window.parent.postMessage({ source: "tallis-live", state: "page", sign: p.sign ?? null, focus, code }, location.origin); } catch (e) {}
              }
              seen = { sign: p.sign ?? null, focus, code };
              warn.hidden = !(typeof p.expiresInMs === "number" && p.expiresInMs < 90000 && !p.sign);
              document.body.dataset.looks = String(Number(document.body.dataset.looks || 0) + 1);
            }
          } catch (e) { /* the next look */ }
        }
        setTimeout(look, 1000);
      };
      setTimeout(look, 300);
      document.getElementById("keepopen").addEventListener("click", () => {
        warn.hidden = true;
        void fetch(${JSON.stringify(`${base}/activity`)}, { method: "POST", credentials: "same-origin", keepalive: true });
      });
    })();`;
  return { style, markup, script };
}








export function pasteMenu({ w, type, done, fallback }) {
  const style = `
    #pastemenu{position:fixed;z-index:8;min-width:120px;padding:4px;border:1px solid #d3d5d0;border-radius:8px;background:#fff;box-shadow:0 6px 20px rgba(0,0,0,.2)}
    #pastemenu[hidden]{display:none}
    #pastemenu button{display:block;width:100%;min-height:40px;padding:0 14px;border:0;border-radius:6px;background:none;color:#111;font:15px system-ui,sans-serif;text-align:left}
    #pastemenu button:hover,#pastemenu button:focus{background:#eef0ec;outline:none}`;
  const markup = `<div id="pastemenu" role="menu" hidden><button id="pasteitem" type="button" role="menuitem" data-paste-item>${escape(w("live.pasteMenu"))}</button></div>`;
  const script = `
    const openPasteMenu = (() => {
      const menu = document.getElementById("pastemenu"), item = document.getElementById("pasteitem");
      const close = () => { menu.hidden = true; };
      item.addEventListener("click", async () => {
        close();
        let text = "";
        try { text = (await navigator.clipboard?.readText?.()) ?? ""; } catch (e) { /* kept by the browser */ }
        if (text && text.length <= 4096) {
          ${type}(text);
          document.body.dataset.pasted = String(Number(document.body.dataset.pasted || 0) + 1);
          ${done}();
          return;
        }
        document.body.dataset.pasteMissed = String(Number(document.body.dataset.pasteMissed || 0) + 1);
        ${fallback}();
      });
      menu.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); close(); ${done}(); } });
      // A press anywhere else closes it (the press goes on as usual).
      window.addEventListener("pointerdown", (e) => { if (!menu.hidden && !menu.contains(e.target)) close(); }, true);
      window.addEventListener("blur", close);
      return (x, y) => {
        menu.hidden = false;
        const r = menu.getBoundingClientRect();
        menu.style.left = Math.max(8, Math.min(x, innerWidth - r.width - 8)) + "px";
        menu.style.top = Math.max(8, Math.min(y, innerHeight - r.height - 8)) + "px";
        document.body.dataset.pasteMenus = String(Number(document.body.dataset.pasteMenus || 0) + 1);
        item.focus();
      };
    })();`;
  return { style, markup, script };
}
