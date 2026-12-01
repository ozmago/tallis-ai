// What a web.other click saves (any-site lane, 2026-09-29): the control and every field of its form, read from
// the page by the browser, never from the model. The broker binds the approval to formSha256 (the control and
// every field's label and value hash); the card shows the fields that changed since the page loaded, then the
// rest, each value clipped. Secret fields (passwords, hidden inputs, files, card numbers, one-time codes) count
// in the hashes only: their values never reach an event, a log or the model (integrator condition 1).
// Shopping lane slice 1 (2026-10-02): when the control's words say buy or pay, every money amount shown on the page
// (outside header, nav and footer) joins the fields as "Total: <label>" or "Price: <label>", so the card shows the
// prices the page shows and a price that changes before the claim makes it stale (Jev 0.94: no contract change).
import type { ReplySource } from "./reply-source.ts";
import type { Locator } from "playwright-core";
import type { WebChange } from "@tallis/contracts";
import { sha256, stableJson } from "./util.ts";
import { GRANT_LABELS, readGrant, whoWords, type RawGrant } from "./grant.ts";

export const FIELD_VALUE_MAX = 200;       // characters of one value on the card
export const TEXT_VALUE_MAX = 10_000;     // F2: characters of one field value on the card (a post's body is read whole)
export const CARD_FIELDS_MAX = 20;        // fields on the card; the rest are counted
const GRANT_ACCESS_LINES = 8;             // consent-gate: more permissions than this are one Access line on the card
const FORM_FIELDS_MAX = 300;              // fields read from one form; a larger form fails closed
export const PRICES_MAX = 200;            // money amounts read from one page; more fails closed (the hash must cover them all)
export const GOES_TO = "Sent to";       // card-forms lane: the form's send address when it is another site
export const NO_PRICE ="No price found on this page: check the total on the live screen";
export const NO_ADDRESS = "No delivery address found on this page: check it on the live screen";
export const ADDRESSES_MAX = 3;           // delivery addresses read from one page; more fails closed


export const ADDRESS_WORDS = ["delivery address", "shipping address", "deliver to", "delivering to", "ship to", "shipping to", "delivery to",
  "direccion de envio", "direccion de entrega", "enviar a", "entregar a", "adreca d'enviament", "adreca de lliurament",
  "adresse de livraison", "livrer a", "lieferadresse", "versandadresse", "liefern an", "lieferanschrift",
  "indirizzo di spedizione", "indirizzo di consegna", "spedire a", "bezorgadres", "verzendadres", "afleveradres",
  "morada de entrega", "endereco de entrega", "enviar para"];

// The buy and pay words of the broker's warning line (packages/broker/src/web-risk.ts; a test keeps them equal).
export const BUY_PAY_WORDS = [
  "pay", "payment", "charge", "checkout", "pagar", "paga", "payer", "payez", "bezahlen", "zahlen", "pagare", "betalen", "betaal",
  "buy", "purchase", "place order", "order now", "comprar", "compra", "acheter", "achetez", "commander", "kaufen", "bestellen", "acquistare", "acquista", "ordina", "kopen", "koop",
];
// A price line whose label says it is the total (the languages of the warning words).
export const TOTAL_WORDS = ["total", "order total", "grand total", "to pay", "importe", "a pagar", "totale", "gesamt", "gesamtbetrag", "summe", "totaal", "montant", "a payer", "da pagare", "te betalen"];
const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const wordsRe = (words: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words.map((w) => fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")).join("|")})(?=$|[^\\p{L}\\p{N}])`, "u");
const BUY_PAY = wordsRe(BUY_PAY_WORDS);
const TOTAL = wordsRe(TOTAL_WORDS);
export const buysOrPays = (controlName: string) => BUY_PAY.test(fold(controlName));
// card-forms lane (2026-10-17): a control that sends, transfers, donates or confirms also binds the amounts the page
// shows ("Amount: <label>"), without the buy card's "no price" and delivery lines (a message send shows none).
export const AMOUNT_CONTROL_WORDS = ["send", "transfer", "wire", "donate", "confirm",
  "enviar", "envia", "transferir", "transfereix", "donar", "dona", "confirmar", "confirma",
  "envoyer", "envoyez", "virement", "transferer", "donner", "faire un don", "confirmer", "confirmez",
  "senden", "absenden", "uberweisen", "spenden", "bestatigen", "inviare", "invia", "trasferire", "donare", "confermare", "conferma",
  "verzenden", "versturen", "verstuur", "overmaken", "doneren", "bevestigen", "bevestig"];
const AMOUNT_CONTROL = wordsRe(AMOUNT_CONTROL_WORDS);
export const movesMoney = (controlName: string) => !buysOrPays(controlName) && AMOUNT_CONTROL.test(fold(controlName));
// card-forms lane: a hidden input is shown on the card ("Hidden: <name>") only when its name reads as a recipient, an
// address or an amount; a name with a token word stays secret (site tokens would make every card noisy).
export const HIDDEN_SHOW_WORDS = ["to", "recipient", "recipients", "payee", "beneficiary", "destination", "dest", "address", "addr", "email", "mail",
  "phone", "account", "wallet", "amount", "amt", "sum", "total", "price", "cost", "fee", "donation", "currency",
  "destinatario", "beneficiario", "direccion", "correo", "importe", "monto", "cantidad", "precio", "destinataire", "adresse",
  "montant", "prix", "empfanger", "betrag", "preis", "indirizzo", "importo", "prezzo", "ontvanger", "adres", "bedrag", "prijs"];
// Short token words match a whole word; long ones anywhere in the name ("recipient_csrfmiddlewaretoken", review f1).
export const HIDDEN_TOKEN_WORDS = ["sid", "sig", "hash", "state", "auth", "key", "otp", "code", "pass", "pin"];
export const HIDDEN_TOKEN_PARTS = ["token", "csrf", "xsrf", "nonce", "session", "signature", "hmac", "captcha", "secret", "password",
  "viewstate", "eventvalidation", "verification", "digest", "checksum", "apikey", "credential"];
// The words of a name: split at non-letters, digits and camelCase, folded ("recipientEmail2" = recipient, email).
const nameWords = (name: string) => fold(name.replace(/([a-z])([A-Z])/g, "$1 $2")).split(/[^\p{L}]+/u).filter(Boolean);
export function showsHidden(name: string): boolean {
  const words = nameWords(name);
  const whole = words.join("");
  if (words.some((w) => HIDDEN_TOKEN_WORDS.includes(w)) || HIDDEN_TOKEN_PARTS.some((p) => whole.includes(p))) return false;
  return words.some((w) => HIDDEN_SHOW_WORDS.includes(w));
}
export const isTotalLabel = (label: string) => TOTAL.test(fold(label));

// What the card shows: the control's own words and the fields, never a secret value.
export interface WebDisplay {
  control: string;
  fields: { label: string; value: string }[];
  more: number;                           // fields not shown (the hash covers them)
}

interface RawField { label: string; value: string; secret: boolean; changed: boolean; hidden?: string; body?: boolean }
// `action`: where the control's form sends, when that is another web origin than the page's (card-forms lane).
interface RawForm { fields: RawField[]; overflow: boolean; action?: string }

// Runs in the page, on the control. Its form (the control's own, or the one it names), else the dialog, main or
// section around it. Buttons are not fields. A field's label: its aria-label, its <label>, aria-labelledby, the
// placeholder, then its name. `changed`: the value differs from the one the page loaded with.
function readForm(el: Element, arg: { max: number; page: boolean }): RawForm {
  const max = arg.max;
  const control = el as HTMLButtonElement;
  // A buy or pay control (shopping review f5): every field on the page outside header, nav and footer, so a delivery
  // choice or a shipping form beside the button's own form is bound too.
  const form = arg.page ? null : control.form ?? el.closest("form");
  const root = arg.page ? document.body : form ?? el.closest("dialog,[role=dialog],main,[role=main],section,article") ?? document.body;
  let list: Element[] = form ? Array.from(form.elements) : Array.from(root.querySelectorAll("input,select,textarea,[contenteditable]"));
  if (form) for (const e of Array.from(root.querySelectorAll("[contenteditable]"))) if (!list.includes(e)) list.push(e);
  if (arg.page) list = list.filter((e) => !e.closest("header,nav,footer,[role=banner],[role=navigation],[role=contentinfo]"));
  const text = (e: Element | null | undefined) => (e?.textContent ?? "").replace(/\s+/g, " ").trim();
  // The form's send address: the control's formaction, else its form's action (both resolved by the browser).
  const own = control.form ?? el.closest("form");
  let action: string | undefined;
  if (own) {
    const to = el.hasAttribute("formaction") ? control.formAction : own.action;
    try {
      const u = new URL(to, location.href);
      if (/^https?:$/.test(u.protocol) && u.origin !== location.origin) action = u.protocol === "https:" ? u.host : u.origin;
    } catch { /* not a web address */ }
  }
  const fields: RawField[] = [];
  for (const e of list) {
    if (fields.length >= max) return { fields, overflow: true, action };
    const tag = e.tagName.toLowerCase();
    const input = e as HTMLInputElement;
    const type = (input.type ?? "").toLowerCase();
    if (tag === "button" || tag === "fieldset" || tag === "output" || tag === "object") continue;
    if (tag === "input" && ["button", "submit", "reset", "image"].includes(type)) continue;
    const editable = e.getAttribute("contenteditable");
    if (tag !== "input" && tag !== "select" && tag !== "textarea" && (editable === null || editable === "false")) continue;
    const ac = (e.getAttribute("autocomplete") ?? "").toLowerCase();
    // The payment and password words of facts.ts domFacts (decision 32; a test keeps them equal): by name or label too.
    const PAYMENT_NAME = /card.?(?:number|num|no\b|code|verification)|\bcc-?(?:num|number|csc|cvc|exp)|\bcvc\b|\bcvv\b|\bcsc\b|security.?code|expir|\biban\b|one.?time|\botp\b|\bpin\b|password|passcode|passwort|contrase[nñ]a|mot de passe|verification.?code|c[oó]digo de (?:verificaci[oó]n|seguridad)|codice di (?:verifica|sicurezza)|n[uú]mero de (?:la )?tarjeta|caducidad|kartennummer|num[ée]ro de carte/i;
    const labelledByText = (e.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    const named = [e.getAttribute("name"), e.id, e.getAttribute("aria-label"), e.getAttribute("placeholder"), (input.labels ?? [])[0]?.textContent, labelledByText].filter(Boolean).join(" ");
    const secret = ["password", "hidden", "file"].includes(type) || /(?:^|\s)(?:cc-[a-z-]+|one-time-code|current-password|new-password)(?:\s|$)/.test(ac) || PAYMENT_NAME.test(named);
    const labelledBy = (e.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => text(document.getElementById(id))).join(" ");
    const label = e.getAttribute("aria-label")?.trim() || text((input.labels ?? [])[0]) || labelledBy || e.getAttribute("placeholder")?.trim()
      || e.getAttribute("name") || e.id || tag;
    let value = "";
    let changed = false;
    if (tag === "select") {
      const options = Array.from((e as HTMLSelectElement).options);
      value = options.filter((o) => o.selected).map((o) => text(o) || o.value).join(", ");
      changed = options.some((o) => o.selected !== o.defaultSelected);
    } else if (type === "checkbox" || type === "radio") {
      value = input.checked ? "checked" : "not checked";
      changed = input.checked !== input.defaultChecked;
    } else if (tag === "input" || tag === "textarea") {
      value = input.value ?? "";
      changed = value !== input.defaultValue;
    } else {
      value = (e as HTMLElement).innerText ?? "";
    }
    // A hidden input's name, for the card's check outside the page (showsHidden); a payment name stays secret.
    const hidden = type === "hidden" && !PAYMENT_NAME.test(named) ? (e.getAttribute("name") || e.id || "") : "";
    // A note label on a select, hidden input or recipient field is not a body.
    const body = tag === 'textarea' && !secret && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})
      && !/(?:recipient|address|email|destination|account)|(?:^|\W)to(?:$|\W)/i.test([e.getAttribute('name'), e.id].filter(Boolean).join(' '));
    fields.push({ label: label.slice(0, 200), value, secret, changed, ...(hidden ? { hidden } : {}), ...(body ? {body:true} : {}) });
  }
  return { fields, overflow: false, action };
}

interface RawPrice { label: string; amount: string }
type RawPrices = { prices: RawPrice[] } | { overflow: string };

// Runs in the page. The visible text, grouped by its nearest block (so "<span>€</span><span>33.49</span>" reads as
// one amount), outside header, nav, footer, form controls and editable areas (their values are fields, maybe secret).
// Each money amount (a currency sign or code next to a number, with its minus sign) in a group is one price; its label
// is the group's other text, else the previous group's. In page order. Fails closed past `max` amounts or the scan
// budget, so nothing the hash should cover is ever left out (review f1, f5).
function readPrices(el: Element, arg: { max: number; dialog: boolean }): RawPrices {
  const max = arg.max;
  // card-forms lane: an amount control in a dialog reads the dialog only (the page behind it is not what it sends).
  const root = (arg.dialog ? el.closest("dialog,[role=dialog]") : null) ?? document.body;
  const NODES_MAX = 50_000;
  const CHARS_MAX = 2_000_000;
  const CUR = "(?:[€$£¥₹]|\\b(?:EUR|USD|GBP|CHF|SEK|NOK|DKK|PLN|CZK|AED|CAD|AUD)\\b)";
  const NUM = "\\d(?:[\\d.,\\u00a0\\u202f]{0,24}\\d)?";
  const SIGN = "(?:[-−]\\s?)?";
  // A currency then a number, or a number then a currency that no digit follows ("x 2 €24.00" is €24.00, not 2 €).
  const MONEY = new RegExp(`${SIGN}${CUR}\\s?${SIGN}${NUM}|${SIGN}${NUM}\\s?${CUR}(?!\\s?\\d)`, "g");
  const HAS_CURRENCY = new RegExp(CUR);
  // Runs of digits too long to be an amount become one mark first, so the match above stays linear (review f5).
  const LONG_RUN = /[\d.,  ]{26,}/g;
  const squash = (t: string) => t.replace(/\s+/g, " ").trim();
  const skip = "header,nav,footer,[role=banner],[role=navigation],[role=contentinfo],script,style,noscript,template,select,option,datalist,"
    + "input,textarea,[contenteditable]:not([contenteditable=false]),[hidden],[aria-hidden=true]";
  const blockOf = new Map<Element, Element>();
  const nearestBlock = (el: Element): Element => {
    const known = blockOf.get(el);
    if (known) return known;
    const d = getComputedStyle(el).display;
    const block = el === document.body || !(d.startsWith("inline") || d === "contents") ? el : nearestBlock(el.parentElement ?? document.body);
    blockOf.set(el, block);
    return block;
  };
  const groups: { block: Element; parts: string[] }[] = [];
  let nodes = 0;
  let chars = 0;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++nodes > NODES_MAX) return { overflow: `the page has more than ${NODES_MAX} texts` };
    const text = node.textContent ?? "";
    if (!text.trim()) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest(skip)) continue;
    const style = getComputedStyle(parent);
    if (style.display === "none" || style.visibility === "hidden" || parent.getClientRects().length === 0) continue;
    chars += text.length;
    if (chars > CHARS_MAX) return { overflow: "the page has too much text" };
    const block = nearestBlock(parent);
    const last = groups.at(-1);
    if (last && last.block === block) last.parts.push(text); else groups.push({ block, parts: [text] });
  }
  const out: RawPrice[] = [];
  let previous = "";
  for (const g of groups) {
    const whole = squash(g.parts.join(" ")).replace(LONG_RUN, "#");
    if (!HAS_CURRENCY.test(whole)) { previous = whole; continue; }
    const amounts = whole.match(MONEY) ?? [];
    const own = squash(whole.replace(MONEY, " ")).replace(/[:·\-–—|]+$/, "").trim();
    const label = (own || previous || "Amount").slice(0, 120);
    for (const amount of amounts) {
      if (out.length >= max) return { overflow: `the page shows more than ${max} prices` };
      out.push({ label, amount: squash(amount).replace(/^−/, "-") });
    }
    previous = own || previous;
  }
  return { prices: out };
}

interface RawAddress { label: string; text: string }
type RawAddresses = { addresses: RawAddress[] } | { overflow: string };

// Runs in the page. A short visible heading, label or term whose words introduce a delivery address, outside header,
// nav, footer and form controls; the address is the text of the smallest block around it that holds more than the
// heading, with the heading taken out (form values are fields already, never read here). At most `max`, else fails closed.
function readAddresses(_el: Element, arg: { words: string[]; max: number }): RawAddresses {
  const fold = (t: string) => t.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2019']/g, "'").toLowerCase();
  const squash = (t: string) => t.replace(/\s+/g, " ").trim();
  const words = new RegExp(`(?:^|[^\\p{L}])(?:${arg.words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")).join("|")})(?=$|[^\\p{L}])`, "u");
  const skip = "header,nav,footer,[role=banner],[role=navigation],[role=contentinfo],script,style,noscript,template,select,option,input,textarea,button,a,[contenteditable]:not([contenteditable=false]),[hidden],[aria-hidden=true]";
  const visible = (e: Element) => { const s = getComputedStyle(e); return s.display !== "none" && s.visibility !== "hidden" && e.getClientRects().length > 0; };
  const text = (e: Element) => {
    // Text of `e` without form controls' own text (a select's options, a textarea's value).
    const parts: string[] = [];
    const walker = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.parentElement && !n.parentElement.closest(skip) && visible(n.parentElement)) parts.push(n.textContent ?? "");
    return squash(parts.join(" "));
  };
  const out: RawAddress[] = [];
  const seen = new Set<Element>();
  for (const h of Array.from(document.querySelectorAll("h1,h2,h3,h4,h5,h6,dt,legend,label,strong,b,th,caption,p,span,div"))) {
    if (h.closest(skip) || !visible(h)) continue;
    const own = text(h);
    if (!own || own.length > 200 || !words.test(fold(own))) continue;
    // A heading inside another matched heading counts once (a span in a strong in an h2).
    if (Array.from(h.children).some((c) => words.test(fold(text(c))))) continue;
    // The address in the same element as its words ("Deliver to Ann, 1 Street"): the rest of that element.
    const m = fold(own).match(words);
    // Folding keeps the length of the plain letters an address uses; an accented heading may cut a letter early (shown, hashed).
    const rest = m ? squash(own.slice((m.index ?? 0) + m[0].length)).replace(/^[:·\-–—|,]+/, "").trim() : "";
    if (rest.length >= 8) {
      if (seen.has(h)) continue;
      seen.add(h);
      if (out.length >= arg.max) return { overflow: `the page shows more than ${arg.max} delivery addresses` };
      out.push({ label: squash(own.slice(m!.index ?? 0, (m!.index ?? 0) + m![0].length)).replace(/^[^\p{L}]+/u, "").slice(0, 80), text: rest });
      continue;
    }
    if (own.length > 60) continue;
    // The heading's own content (shopping review f8): its next siblings until the next heading of the same kind (a dt's
    // dd, a heading's paragraphs, a th's cells), else the smallest block around it with the heading taken out.
    const after: string[] = [];
    let anchor: Element = h;
    while (anchor.parentElement && anchor.parentElement !== document.body && !anchor.nextElementSibling && text(anchor.parentElement) === own) anchor = anchor.parentElement;
    for (let sib = anchor.nextElementSibling; sib && sib.tagName !== anchor.tagName && !/^H[1-6]$/.test(sib.tagName); sib = sib.nextElementSibling) {
      if (!sib.closest(skip) && visible(sib)) after.push(text(sib));
    }
    let body = squash(after.join(" "));
    let key: Element | null = anchor;
    if (!body) {
      let block: Element | null = h.parentElement;
      while (block && block !== document.body && text(block).length <= own.length + 2) block = block.parentElement;
      if (!block || block === document.body) continue;
      key = block;
      body = squash(text(block).replace(own, " "));
    }
    if (!body || seen.has(key)) continue;
    seen.add(key);
    if (body.length > 2000) return { overflow: "a delivery address is too long to show" };
    if (out.length >= arg.max) return { overflow: `the page shows more than ${arg.max} delivery addresses` };
    out.push({ label: own.replace(/[:·\-–—|]+$/, "").trim().slice(0, 80), text: body });
  }
  return { addresses: out };
}

// Code points, never half a surrogate pair; the chat shows hidden characters visibly (chat-pane visibleText).
const clip = (s: string, n: number) => { const c = Array.from(s); return c.length > n ? `${c.slice(0, n - 1).join("")}…` : s; };
// F2: a field's value is what the customer approves, so it is never cut silently: past TEXT_VALUE_MAX the card says
// how much is left out and where to read it.
export function cardValue(s: string): string {
  const c = Array.from(s);
  return c.length > TEXT_VALUE_MAX ? `${c.slice(0, TEXT_VALUE_MAX).join("")}… [cut: ${c.length - TEXT_VALUE_MAX} more characters; read it on the live screen]` : s;
}

export function formSha256(control: WebChange["control"], fields: WebChange["fields"]): string {
  return sha256(stableJson({ control, fields }));
}

export async function readWebChange(locator: Locator, control: { role: string; name: string }, replySource?: ReplySource): Promise<{ web: WebChange; display: WebDisplay; grant?: Pick<RawGrant, "kind" | "who"> } | { error: string }> {
  let raw: RawForm;
  try { raw = await locator.evaluate(readForm, { max: FORM_FIELDS_MAX, page: buysOrPays(control.name) }, { timeout: 5000 }); } catch (error) {
    return { error: `the form could not be read: ${String((error as Error).message ?? error).slice(0, 120)}` };
  }
  if (raw.overflow) return { error: `the form has more than ${FORM_FIELDS_MAX} fields; ask the customer to do this on the live screen` };
  // Shopping slice 1: a buy or pay control also binds the prices the page shows.
  // A form field whose label looks like a price line is marked as a field, so only the browser's own reading says
  // "Total: " or "Price: " (shopping slice 2 review f1: the order record and the card's total line trust that prefix).
  for (const f of raw.fields) if (/^(?:Total|Price|Amount|Hidden|Deliver to|Grant|Mail|Conversation):/.test(f.label) || f.label === GOES_TO || GRANT_LABELS.includes(f.label)) f.label = `Field: ${f.label}`;
  // card-forms lane: a hidden input whose name reads as a recipient, address or amount is shown with the changed fields
  // (the page wrote it, so it never ranks below the unchanged ones); every other hidden input stays secret.
  for (const f of raw.fields) if (f.hidden !== undefined && showsHidden(f.hidden)) { f.label = `Hidden: ${f.hidden}`; f.secret = false; f.changed = true; }
  // Reader-owned single-recipient certificate. Ordinary form labels cannot impersonate it;
  // it is hashed with the full form and recomputed before claim. Ambiguous/group envelopes
  // require the live screen rather than silently granting one-person reply authority.
  // A body-only conversation has no mail envelope. Bind its visible heading separately;
  // raw fields cannot impersonate this certificate, and every recipient selector keeps it out.
  const invitation = /^(?:invite|send invitations?)$/i.test(control.name.trim().replace(/\s+/g, ' '));
  if ((invitation || /^(?:connect|send(?: reply| message| now)?|reply)$/i.test(control.name))
    && (raw.fields.length === 0 || raw.fields.length === 1 && (!invitation || raw.fields[0]!.body)
      && (invitation ? /^(?:Note|Message|Write a message)$/ : /^(?:Reply|Message|Write a message)$/).test(raw.fields[0]!.label))) {
    const person = await locator.evaluate((self) => {
      const headings = [...document.querySelectorAll('main h1,[role=main] h1')].filter(el => el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && ![...el.querySelectorAll('*')].some(child => child.textContent?.trim() && !child.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})));
      if (headings.length !== 1) return null;
      // Safety review of the code (finding 1): a control outside main (a hover card, a popover) is not the heading's.
      if (!self.closest('main,[role=main]')) return null;
      // Re-check of the code review (finding 1): a control in its own card, row or aside that does not also hold the
      // heading ("People you may know" on a person's page) belongs to that card, not to the heading's person.
      const card = self.closest('li,article,aside,section,[role=listitem],[role=article],[role=complementary],[role=region]');
      if (card && !card.contains(headings[0]!)) return null;
      // bug-any-site-unknown-ends-named-batch (integrator 2026-11-07, design r3 A): the heading names the person only
      // when main holds exactly one person control (the clicked one; button, menu item or link, shown or hidden). A list page (one Connect per row under the list's title) carries
      // no person key, so it is never a one-person action and an unknown there or elsewhere keeps the site paused.
      const personControl = /^(?:invite|send invitations?|connect|send(?: reply| message| now)?|reply)$/i;
      const kinds = 'button,[role=button],[role=menuitem],a[href],[role=link],input[type=submit],input[type=button]';
      const controls = [self, ...document.querySelectorAll(kinds.split(',').flatMap(k => [`main ${k}`, `[role=main] ${k}`]).join(','))]
        // Hidden ones count too (a closed menu per row on a list): fewer keys is the safe side.
        .filter((el, i, all) => all.indexOf(el) === i)
        .filter(el => personControl.test((el.getAttribute('aria-label') || (el as HTMLInputElement).value && el.tagName === 'INPUT' && (el as HTMLInputElement).value || (el as HTMLElement).innerText || '').trim().replace(/\s+/g, ' ')));
      if (controls.length !== 1) return null;
      return (headings[0] as HTMLElement).innerText.trim().replace(/^(?:chat|conversation) with\s+/i,'').split(/\s+·\s+/)[0]!.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
    }).catch(() => null);
    if (person) raw.fields.push({label:'Conversation: person',value:person,secret:true,changed:true});
  }
  if (/^(?:send(?: reply| message| now)?|reply)$/i.test(control.name) && ['To', 'Subject', 'Message'].every(label => raw.fields.some(f => f.label === label))) {
    const to = raw.fields.filter(f => f.label === 'To');
    // Unknown nonempty fields may be opaque recipient/account selectors. Their labels or
    // lack of an @ are not proof that they cannot affect the envelope (including hidden IDs).
    const others = raw.fields.some(f => !['To', 'Subject', 'Message'].includes(f.label) && !!f.value.trim());
    const address = to.length === 1 && !others ? /^(?:[^@<>,;]*<([^@<>\s,;]+@[^@<>\s,;]+\.[^@<>\s,;]+)>|([^@<>\s,;]+@[^@<>\s,;]+\.[^@<>\s,;]+))$/.exec(to[0]!.value.trim()) : null;
    const recipient = (address?.[1] ?? address?.[2])?.toLowerCase();
    raw.fields.push({ label: 'Mail: recipient check', value: recipient ? 'single' : 'ambiguous', secret: true, changed: true });
    if (recipient) raw.fields.push({ label: 'Mail: recipient', value: recipient, secret: true, changed: true });
    if (recipient) {
      // Thread header facts, not form/body instructions. Bind reply to the visible source sender and subject.
      let source = await locator.evaluate((_node, to) => {
        const main = document.querySelector('main,[role=main]'); if (!main) return null;
        const visible = (el: Element) => el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && el.getBoundingClientRect().width > 0;
        const rendered = (el: Element) => !visible(el) || [...el.querySelectorAll('*')].some(child=>child.textContent?.trim() && !visible(child)) ? null : (el as HTMLElement).innerText.trim();
        const headings = [...main.querySelectorAll('h1')].map(rendered).filter((text):text is string=>text !== null);
        const senders = [...main.querySelectorAll(':scope > p')].map(p => /^From\s+(.+?)\s*<([^<>\s]+@[^<>\s]+)>\s*(?:[·|]|$)/i.exec(rendered(p) ?? '')).filter(Boolean);
        if (headings.length !== 1 || senders.length !== 1 || senders[0]![2]!.toLowerCase() !== to) return null;
        return {sender:senders[0]![1]!, subject:headings[0]!};
      }, recipient).catch(() => null);
      const normSource=(s:string)=>s.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
      let fromReplySource=!!source && !!replySource && recipient===replySource.recipient
        && normSource(source.sender)===normSource(replySource.sender) && normSource(source.subject)===normSource(replySource.subject);
      if (!source && replySource) {
        const norm=(s:string)=>s.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase();
        const subject=raw.fields.filter(f=>f.label==='Subject');
        if(recipient!==replySource.recipient || subject.length!==1 || norm(subject[0]!.value.replace(/^(?:re:\s*)+/i,''))!==norm(replySource.subject.replace(/^(?:re:\s*)+/i,''))) return {error:'The reply recipient or subject changed from the source mail. Open the requested thread again.'};
        source={sender:replySource.sender,subject:replySource.subject};fromReplySource=true;
      }
      if (source) {
        if(fromReplySource && replySource)raw.fields.push({label:'Mail: source URL',value:replySource.sourceUrl,secret:true,changed:true});
        for (const [label,value] of Object.entries(source)) raw.fields.push({label:`Mail: source ${label}`,value:value.normalize('NFKC').replace(/\s+/g,' ').trim().toLowerCase(),secret:true,changed:true});
        const words=[...new Set(source.subject.normalize('NFKC').toLowerCase().split(/\s+/).map(w=>w.replace(/^[.,;!?"“”]+|[.,;!?"“”]+$/g,'')))];
        if(words.length>24)return {error:'the mail subject has too many words; use the live screen'};
        for(const value of words)raw.fields.push({label:'Mail: source word',value,secret:true,changed:true});
      }
    }
    if (raw.fields.length > FORM_FIELDS_MAX) return { error: 'the reply has too many fields; use the live screen' };
  }
  // consent-gate lane: a control that grants access also binds who gets it, the account, each permission and where the
  // answer goes (grant.ts). First on the card and always shown in full; the two hidden fields are for the broker's check.
  const grant = await readGrant(locator, control);
  if (grant && "error" in grant) return grant;
  const granted: RawField[] = grant ? [
    ...grant.shown.map((f) => ({ label: f.label, value: f.value, secret: false, changed: true })),
    { label: "Grant: kind", value: grant.kind, secret: true, changed: true },
    { label: "Grant: who", value: whoWords(grant.who), secret: true, changed: true },
    ...grant.hidden.map((f) => ({ label: f.label, value: f.value, secret: true, changed: true })),
  ] : [];
  if (buysOrPays(control.name)) {
    let read: RawPrices;
    try { read = await locator.evaluate(readPrices, { max: PRICES_MAX, dialog: false }, { timeout: 5000 }); } catch (error) {
      return { error: `the prices could not be read: ${String((error as Error).message ?? error).slice(0, 120)}` };
    }
    if ("overflow" in read) return { error: `${read.overflow}; ask the customer to place this order on the live screen` };
    const prices = read.prices;
    const lines: RawField[] = prices.length
      ? prices.map((p) => ({ label: `${isTotalLabel(p.label) ? "Total" : "Price"}: ${p.label}`, value: p.amount, secret: false, changed: true }))
      : [{ label: "Price", value: NO_PRICE, secret: false, changed: true }];

    let places: RawAddresses;
    try { places = await locator.evaluate(readAddresses, { words: ADDRESS_WORDS, max: ADDRESSES_MAX }, { timeout: 5000 }); } catch (error) {
      return { error: `the delivery address could not be read: ${String((error as Error).message ?? error).slice(0, 120)}` };
    }
    if ("overflow" in places) return { error: `${places.overflow}; ask the customer to place this order on the live screen` };
    const addresses: RawField[] = places.addresses.length
      ? places.addresses.map((a) => ({ label: `Deliver to: ${a.label}`, value: a.text, secret: false, changed: true }))
      : [{ label: "Deliver to", value: NO_ADDRESS, secret: false, changed: true }];
    // The totals first, then where it goes, then the other price lines in page order, then the form's own fields.
    raw.fields.unshift(...lines.filter((l) => l.label.startsWith("Total: ")), ...addresses, ...lines.filter((l) => !l.label.startsWith("Total: ")));
  } else if (movesMoney(control.name)) {
    // card-forms lane: send, transfer, donate and confirm bind the amounts shown too (none found adds no line).
    let read: RawPrices;
    try { read = await locator.evaluate(readPrices, { max: PRICES_MAX, dialog: true }, { timeout: 5000 }); } catch (error) {
      return { error: `the amounts could not be read: ${String((error as Error).message ?? error).slice(0, 120)}` };
    }
    if ("overflow" in read) return { error: `${read.overflow}; ask the customer to do this on the live screen` };
    raw.fields.unshift(...read.prices.map((p) => ({ label: `Amount: ${p.label}`, value: p.amount, secret: false, changed: true })));
  }
  // card-forms lane: where the form sends, when that is not the page's own site; first after the grant's lines.
  if (raw.action) raw.fields.unshift({ label: GOES_TO, value: raw.action, secret: false, changed: true });
  raw.fields.unshift(...granted);
  const fields = raw.fields.map((f) => ({ label: f.label, valueSha256: sha256(f.value) }));
  const web: WebChange = { control: { role: control.role, name: control.name }, fields, formSha256: formSha256(control, fields) };
  // The card holds CARD_FIELDS_MAX fields (the cell keeps no more): the grant's fields first, all of them; more than
  // GRANT_ACCESS_LINES permissions are shown as one Access line (each is still its own field in the hash).
  let shownGrant = granted.filter((f) => !f.secret);
  const access = shownGrant.filter((f) => f.label === "Access");
  if (access.length > GRANT_ACCESS_LINES) {
    const first = shownGrant.indexOf(access[0]!);
    shownGrant = shownGrant.filter((f) => f.label !== "Access");
    shownGrant.splice(first, 0, { label: "Access", value: access.map((f) => f.value).join(" · "), secret: false, changed: true });
  }
  const shown = raw.fields.filter((f) => !f.secret && !granted.includes(f));
  const ordered = [...shown.filter((f) => f.changed), ...shown.filter((f) => !f.changed)];
  const room = CARD_FIELDS_MAX - shownGrant.length;
  const display: WebDisplay = {
    control: clip(control.name, FIELD_VALUE_MAX),
    fields: [...shownGrant, ...ordered.slice(0, room)].map((f) => ({ label: clip(f.label, 120), value: cardValue(f.value) })),
    more: Math.max(0, raw.fields.length - granted.length - Math.min(ordered.length, room)
      - (invitation ? raw.fields.filter(f => f.label === 'Conversation: person').length : 0)),
  };
  // The secret values are dropped here: nothing below this line holds them.
  raw.fields.length = 0;
  return grant ? { web, display, grant: { kind: grant.kind, who: grant.who } } : { web, display };
}
