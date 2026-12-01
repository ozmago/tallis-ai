import { automationDenialInPage } from "./automation-denial.ts";
// browser-default lane (integrator item 3, decision 52): while the customer signs in on the live screen, the job waits and
// goes on by itself once the sign-in is gone. The cell asks this every few seconds during a help wait. A sign-in shows:
// a password box, an email or phone step, a code to scan that links a device (facts.ts), a title or heading that still
// speaks of signing in, linking or a code (the step between: "enter this code on your phone"), or an address on a login
// path (OZ4: the address left the login path is a sign of the sign-in done). Unsure (the page
// does not answer, or is loading) is null: the wait goes on and the customer's own Done still works.
import type { Page } from "playwright-core";
import { browserErrorPage } from "./error-page.ts";
import { pageFacts, type FactOptions } from "./facts.ts";
import { interstitialInPage } from "./page-walls.ts";

const NONE = "tallis-none-selector";
const FACT_OPTS: FactOptions = { recipientSelector: NONE, messageBodySelector: NONE, messageAuthorSelector: NONE, incomingMarker: NONE };
// Codex review: a consent, permission or security step after the form is still the sign-in, never "signed in".
const LOGIN_PATH = /(?:^|[/._-])(?:login|log-in|signin|sign-in|sign_in|auth|oauth|authorize|consent|sso|2fa|mfa|verify|checkpoint|challenge)(?:[/._?-]|$)/i;
// first-login: a provider's account chooser ("Choose an account", no field on it) is still the sign-in.
// The gate (image walk): "link" is a whole word ("Link a device"), never the start of a brand ("Linkora", any "Link..." site title).
const STEP_WORDS = /\b(?:sign ?in|log ?in|link\b|code|verify|verification|two-step|two-factor|two factor|multi-factor|2fa|session (?:has )?(?:expired|timed out)|password|permission|consent|authori[sz]e|allow|security|confirm|iniciar sesi|vincula|c[oó]digo|verifica|contrase|se connecter|connexion|associer|anmeld|kennwort|accedi|inloggen|entrar|choose (?:an |your )?account|elige una cuenta|choisissez un compte|konto ausw)/i;

export async function signInShown(page: Page, timeoutMs = 2000): Promise<boolean | null> {
  return (await readSignIn(page, timeoutMs)).shown;
}

// signin-watch lane (BUGS SH1-SH4): the steps of a sign-in that have no sign-in word or field, read by their shape. A code
// to type (a one-time-code box, a short number box alone in its form, or a row of one-digit boxes), a person check (a
// "not a robot" box, a heading that asks if you are a person; a bot check's widget is page-walls' interstitialInPage), a
// wait for the person's mail or phone ("check your email", "we sent", a new device to confirm), or a page whose only
// ways on are sign-in buttons (a "Continue with" chooser, "Sign in again" after a timed-out session). The looser signs
// (a short number box, a box named code, a "we sent" line in the text) count only on a small page (at most two boxes,
// short text: Codex review, a signed-in editor or a "We sent your message" line is no sign-in). step: the step found, or
// "" (none); offersSignIn: the page shows a Sign in or Log in button or link (a page that offers one is not signed in).
// magic-link lane (BUGS SH5): mail, the wait is for the person's mail ("Check your inbox", "we sent a link to your
// email"): the live screen then offers Paste link (else the mail's link opens only in the person's own browser).
// Self-contained (it runs in the page).
// approve: the wait is to approve this device or sign-in elsewhere (SH8); the page goes on by itself.
export function signInStepInPage(): { step: string; offersSignIn: boolean; mail?: boolean; approve?: boolean; askLink?: boolean } {
  const norm = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();
  const seen = (e: Element) => {
    const r = e.getBoundingClientRect();
    const style = getComputedStyle(e);
    return r.width >= 2 && r.height >= 2 && style.visibility !== "hidden" && style.display !== "none";
  };
  const SIGN = /^(?:sign ?in|log ?in|continue with|sign (?:in|up) with|log in with|use (?:another|a different) account|inicia(?:r)? sesi[oó]n|continuar con|se connecter|continuer avec|anmelden|weiter mit|accedi|continua con|inloggen|doorgaan met|entrar|continuar com)\b/i;
  const OFFER = /^(?:sign ?in|log ?in|inicia(?:r)? sesi[oó]n|se connecter|anmelden|accedi|inloggen|entrar)\b/i;
  const actions = Array.from(document.querySelectorAll("a[href], button, input[type=submit], input[type=button], [role=button], [role=link]")).slice(0, 400).filter(seen)
    .map((e) => norm((e as HTMLElement).innerText || (e as HTMLInputElement).value || e.getAttribute("aria-label")));
  const offersSignIn = actions.some((t) => OFFER.test(t));
  const found = (step: string) => ({ step, offersSignIn });
  const heads = norm(`${document.title} ${Array.from(document.querySelectorAll("h1, h2, [role=heading]")).map((h) => h.textContent).join(" ")}`);
  const texty = (e: Element) => !["hidden", "submit", "button", "reset", "image", "checkbox", "radio", "file", "range", "color"].includes(((e as HTMLInputElement).type ?? "").toLowerCase());
  const labelOf = (e: HTMLInputElement) => norm(`${Array.from(e.labels ?? []).map((l) => l.textContent).join(" ")} ${e.getAttribute("aria-label") ?? ""} ${e.placeholder ?? ""} ${e.name} ${e.id}`);
  const boxes = (Array.from(document.querySelectorAll("input, textarea")).slice(0, 400).filter((e) => texty(e) && seen(e))) as HTMLInputElement[];
  const text = norm(document.body?.innerText).slice(0, 2000);
  const small = boxes.length <= 2 && text.length < 1500;
  // A code to type.
  const CODE = /\b(?:code|otp|pin|passcode|one[- ]time|verification|2fa|mfa)\b|c[oó]digo|codice/i;
  if (boxes.some((b) => /one-time-code/i.test(b.autocomplete))) return found("code");
  const digits = boxes.filter((b) => b.maxLength === 1);
  if (digits.length >= 4 && digits.length <= 8 && digits.every((b) => b.form === digits[0]!.form)) return found("code");
  const short = (b: HTMLInputElement) => b.maxLength >= 4 && b.maxLength <= 10;
  const numeric = (b: HTMLInputElement) => /numeric|decimal/i.test(b.inputMode) || ["number", "tel"].includes(b.type) || /\\d|\[0-9\]/.test(b.pattern);
  // A shop's code box (a promo, a gift card, a postcode, a product) is no sign-in.
  const SHOP = /promo|discount|coupon|voucher|gift|referral|zip|postal|post ?code|product|item|sku|quantit|cup[oó]n|descuento|r[eé]duction|gutschein|plz/i;
  if (small && boxes.length === 1 && boxes[0]!.tagName === "INPUT" && !SHOP.test(labelOf(boxes[0]!))
    && ((short(boxes[0]!) && numeric(boxes[0]!)) || CODE.test(labelOf(boxes[0]!)))) return found("code");
  // A person check.
  const PERSON = /\b(?:not a (?:robot|bot)|are you (?:a )?(?:human|person|robot)|you are (?:a )?(?:human|person)|verify (?:that )?(?:you are|you're) (?:a )?(?:human|person)|human verification|captcha|security check)\b|no soy un robot|eres (?:un )?humano|je ne suis pas un robot|ich bin kein roboter|non sono un robot|ik ben geen robot|n[aã]o sou um rob[oô]/i;
  const checkLabel = (e: Element) => norm(`${Array.from((e as HTMLInputElement).labels ?? []).map((l) => l.textContent).join(" ")} ${e.getAttribute("aria-label") ?? ""}`);
  if (PERSON.test(heads) || Array.from(document.querySelectorAll("input[type=checkbox], [role=checkbox]")).slice(0, 200).filter(seen).some((c) => PERSON.test(checkLabel(c)))) return found("person");
  // A wait for the person's mail, phone or other device.
  const WAIT = /\b(?:check (?:your )?(?:e-?mail|inbox|mail|phone|messages|texts|device|app)|we (?:just )?(?:sent|emailed|texted) (?:you\b|a |an |it to )|confirm (?:it'?s|it is) you|(?:approve|confirm) (?:the |this |your )?sign[- ]?in|(?:new|unrecogni[sz]ed) device|(?:don'?t|do not) recogni[sz]e this device|waiting for (?:you|your|confirmation|approval))\b|revisa tu (?:correo|bandeja|tel[eé]fono)|te (?:hemos )?enviado|nuevo dispositivo|v[eé]rifiez votre (?:e-?mail|bo[iî]te)|nous (?:vous )?avons envoy|nouvel appareil|pr[uü]fen sie ihre|neues ger[aä]t|controlla (?:la tua )?(?:e-?mail|posta)|nuovo dispositivo|controleer je (?:e-?mail|inbox)|nieuw apparaat|verifique (?:seu|o seu) (?:e-?mail|correio)|novo dispositivo/i;
  // The mail words in the headings, or in the text only as the wait itself (Codex review: "We sent you a receipt" beside
  // an "Email preferences" link is no mail wait).
  const MAIL = /\b(?:e-?mails?|inbox|mail|mailbox)\b|correo|bandeja|courriel|bo[iî]te de r[eé]ception|posteingang|\bposta\b/i;
  const MAIL_WAIT = /\b(?:check (?:your )?(?:e-?mail|inbox|mail)|we (?:just )?(?:sent|emailed) (?:you )?(?:a |an )?(?:sign[- ]?in |log[- ]?in |magic |secure |one[- ]time )?(?:link|e-?mail)\b)|revisa tu (?:correo|bandeja)|te (?:hemos )?enviado un (?:enlace|correo)|v[eé]rifiez votre (?:e-?mail|bo[iî]te)|pr[uü]fen sie ihr(?:e)? (?:e-?mail|posteingang)|controlla (?:la tua )?(?:e-?mail|posta)|controleer je (?:e-?mail|inbox)|verifique (?:seu|o seu) (?:e-?mail|correio)/i;
  // magic-link round 2 (BUGS SH8): a wait to approve this device or this sign-in from the mail or the phone ("we don't
  // recognise this device", "tap Yes, it's me", "this page will carry on by itself"): its link is tapped anywhere and
  // the waiting page goes on by itself, so it is never pasted over it.
  const APPROVE = /\b(?:(?:new|unrecogni[sz]ed) device|(?:don'?t|do not) recogni[sz]e this device|confirm (?:it'?s|it is) you|yes,? it'?s me|(?:approve|confirm) (?:the |this |your )?(?:sign[- ]?in|log[- ]?in|device)|this page will (?:carry on|continue|go on|update|refresh)|waiting for (?:you to )?(?:confirm|approv))|nuevo dispositivo|s[ií],? soy yo|nouvel appareil|c'est (?:bien )?moi|neues ger[aä]t|nuovo dispositivo|nieuw apparaat|novo dispositivo/i;
  if (WAIT.test(heads) || (small && WAIT.test(text))) {
    const approve = APPROVE.test(heads) || (small && APPROVE.test(text));
    return { ...found("wait"), mail: MAIL.test(heads) || (small && MAIL_WAIT.test(text)), approve };
  }
  // A page whose only ways on are sign-in buttons, small print (terms, privacy, help, a new account, a cookie box) aside.
  const SMALL = /\b(?:terms|privacy|policy|cookies?|help|support|contact|forgot|reset|create (?:an |your )?account|sign ?up|register|join|accept|reject|agree|manage|settings|language|back|home|about)\b|t[eé]rminos|privacidad|ayuda|condici|conditions|mentions|confidentialit|aide|datenschutz|hilfe|registr/i;
  if (actions.length <= 12 && actions.some((t) => SIGN.test(t)) && actions.every((t) => t === "" || SIGN.test(t) || (t.length <= 40 && SMALL.test(t)))) return found("only_sign_in");
  // magic-link round 2 (BUGS SH7): the page that asks for an email to send a sign-in link to ("Email me a link"): the
  // screen says what to do with the mail before it comes (the site's own "tap the link" comes first otherwise).
  const LINK_ASK = /\b(?:e-?mail me a (?:sign[- ]?in |log[- ]?in |magic |secure )?link|send (?:me )?(?:a |the )?(?:sign[- ]?in |log[- ]?in |magic |secure )?link|magic link|(?:we'?ll|we will) (?:e-?mail|send) you a (?:sign[- ]?in |log[- ]?in |magic |secure )?link|(?:sign|log) in with (?:a |an )?(?:e-?mail(?:ed)? )?link|get a (?:sign[- ]?in |log[- ]?in )?link)\b|env[ií]a(?:me|rme)? un enlace|enlace m[aá]gico|recevoir un lien|lien magique|link per e-?mail/i;
  const emailBox = boxes.some((b) => b.type === "email" || /e-?mail|correo|courriel/i.test(labelOf(b)));
  const askLink = emailBox && boxes.length <= 2 && (actions.some((a) => LINK_ASK.test(a)) || (small && LINK_ASK.test(text)));
  return askLink ? { ...found(""), askLink } : found("");
}

// signin-watch lane: the page's sign-in read with where it was read (origin and path) and what the page is called (its
// title and headings), so the help watch can tell a page that left the sign-in from the sign-in page itself.
// magic-link round 2 (BUGS SH7, SH8): where a pasted sign-in link landed, read in the tab of its own. used: the page
// says the link is used, expired or not valid. signedIn: no such line, no password box, no sign-in step and no Sign in
// to offer (the link signed the browser in). Self-contained (it runs in the page, given signInStepInPage's answer).
// Codex review: "used" only from words about the link itself ("Your subscription expired" on a signed-in page is no used
// link); a page that asks for a link again, an error page or an empty page is not signed in either.
export function linkLandedInPage(step: { step: string; offersSignIn: boolean; askLink?: boolean }): { signedIn: boolean; used: boolean } {
  const norm = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, " ").trim();
  const heads = norm(`${document.title} ${Array.from(document.querySelectorAll("h1, h2, [role=heading]")).map((h) => h.textContent).join(" ")}`);
  const words = norm(`${heads} ${document.body?.innerText ?? ""}`).slice(0, 3000);
  const LINK = "(?:sign[- ]?in |log[- ]?in |magic |secure |one[- ]time )?link";
  const USED = new RegExp(`\\b(?:(?:this|the|your) ${LINK} (?:has |is )?(?:expired|already (?:been )?used|no longer (?:valid|works?)|(?:not |in)valid)|(?:expired|invalid|used) ${LINK}|${LINK} (?:has )?(?:expired|already been used))\\b|enlace (?:ha )?(?:caducado|expirado|ya se (?:ha )?usado)|enlace (?:no es )?v[aá]lido|lien (?:a )?expir|lien d[ée]j[aà] utilis|link (?:ist )?(?:abgelaufen|bereits verwendet)|link (?:[eè] )?scadut|link gi[aà] usato|link (?:is )?verlopen|link (?:expirou|j[aá] (?:foi )?usado)`, "i");
  const ERROR = /\b(?:error|something went wrong|not found|page not found|404|500|forbidden|access denied)\b|algo sali[oó] mal|no encontrad|erreur|fehler|errore|fout/i;
  const used = USED.test(words);
  const password = Array.from(document.querySelectorAll("input[type=password]")).some((e) => (e as HTMLElement).getClientRects().length > 0);
  const empty = words.length < 20;
  return { used, signedIn: !used && !password && !empty && !ERROR.test(heads) && step.step === "" && !step.offersSignIn && !step.askLink };
}

export interface SignInRead { shown: boolean | null; place: string | null; heads: string; offersSignIn?: boolean; automationDenied?: true }
// A retained login URL/title is a hint, not a visible challenge. Completion must be explicit
// in rendered page content; remaining auth UI and warnings still win. Self-contained for page.evaluate.
function signInCompletionInPage(): { complete: boolean; pendingHeads: string; blocked: boolean; visibleForm: boolean } {
  const norm = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();
  const seen = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || getComputedStyle(el).visibility === "hidden") return false;
    for (let node: Element | null = el; node; node = node.parentElement) if (Number(getComputedStyle(node).opacity) < 0.1) return false;
    return true;
  };
  const renderedText = (el: Element) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let text = "";
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      if (node.parentElement && seen(node.parentElement)) text += node.textContent ?? "";
    }
    return norm(text);
  };
  const FINISHED = /^(?:(?:you(?:['’]re| are)(?: now)? )?(?:signed|logged) in|(?:sign[ -]?in|log[ -]?in|authentication) (?:complete|successful))[.!]?$/i;
  const heads = Array.from(document.querySelectorAll("h1, h2, [role=heading], [role=status]")).filter(seen).map(renderedText);
  return { complete: heads.some((text) => FINISHED.test(text)), pendingHeads: heads.filter((text) => !FINISHED.test(text)).join(" "),
    visibleForm: Array.from(document.forms).some(seen),
    blocked: Array.from(document.querySelectorAll("[role=alert]")).some((el) => seen(el) && renderedText(el) !== "")
      || Array.from(document.querySelectorAll("input")).some((el) => seen(el) &&
        (/^(?:password|email|tel)$/.test(el.type) || /username|login|password|one-time-code/i.test(`${el.autocomplete} ${el.name} ${el.id}`))) };
}

export async function readSignIn(page: Page, timeoutMs = 2000): Promise<SignInRead> {
  let place: string | null = null;
  let path = "";
  try { const u = new URL(page.url()); path = u.pathname; place = `${u.origin}${u.pathname}`; } catch { /* no address: the facts alone */ }
  try {
    if (await browserErrorPage(page, timeoutMs) !== false) return { shown: null, place, heads: "" };
    // One synchronous DOM evaluation: a denial and sign-in evidence cannot come from different renders.
    // All embedded functions are the existing self-contained page readers; no page/customer text is code.
    const read = page.evaluate(`(() => {
      if ((${automationDenialInPage.toString()})()) return { denied: true };
      return { denied: false, facts: (${pageFacts.toString()})(${JSON.stringify(FACT_OPTS)}),
        state: document.readyState + ' ' + document.title + ' ' + Array.from(document.querySelectorAll('h1, h2')).map(h => h.textContent ?? '').join(' '),
        step: (${signInStepInPage.toString()})(), check: (${interstitialInPage.toString()})(),
        completion: (${signInCompletionInPage.toString()})() };
    })()`) as Promise<{ denied: boolean; facts?: ReturnType<typeof pageFacts>; state?: string; step?: ReturnType<typeof signInStepInPage>; check?: boolean; completion?: ReturnType<typeof signInCompletionInPage> }>;
    read.catch(() => undefined);
    const timer = new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs).unref());
    const got = await Promise.race([read, timer]);
    if (!got) return { shown: null, place, heads: "" };
    if (got.denied) return { shown: null, place, heads: "", automationDenied: true };
    const { facts, state, step, check, completion } = got;
    if (!facts || !state || !step) return { shown: null, place, heads: "" };
    if (state.startsWith("loading")) return { shown: null, place, heads: "" };
    const heads = state.replace(/^\S+/, "").replace(/\s+/g, " ").trim();
    const completed = completion?.complete === true && !completion.blocked && !STEP_WORDS.test(completion.pendingHeads)
      && !facts.visiblePasswordField && !facts.visibleSignInStep && !(facts.hasSignInStep && completion.visibleForm) && !facts.deviceLinkCode
      && step.step === "" && !step.askLink && !step.offersSignIn && check !== true;
    const shown = !completed && (LOGIN_PATH.test(path) || !!facts.visiblePasswordField || !!facts.visibleSignInStep || !!facts.hasSignInStep || !!facts.deviceLinkCode
      || STEP_WORDS.test(heads) || step.step !== "" || check === true);
    return { shown, place, heads, offersSignIn: step.offersSignIn };
  } catch {
    return { shown: null, place, heads: "" };
  }
}

// signin-watch lane (BUGS SH1-SH4; trust rule: never claim success without evidence from the page). The help watch's
// decision, look by look: "signed in" needs the page to have LEFT the sign-in, not only to show no sign-in form. A look
// counts when the page shows no sign-in and either a sign-in was seen and this is another page (another address, or
// another title and headings: an app that swaps pages on one address), or none was seen and the page moved to another
// address with a new session cookie since the card opened (a sign-in the first look missed); never a page that offers
// a Sign in (Codex review: a privacy page or an error page reached from the form is not signed in). Signed in (true) once
// two looks in a row count at the same place (a new address: its headings may change, a countdown; one address: its
// headings); a sign-in, an unsure look or another place starts the count again. An app that keeps its address and
// headings once signed in waits for the person's Done (fails safe).
export interface HelpLook extends SignInRead { moved: boolean; newCookie: boolean }
export function helpWatch(): (look: HelpLook) => boolean {
  const places = new Set<string>();
  const names = new Set<string>();
  let clear = 0;
  let at = "";
  return (look) => {
    if (look.shown === true) {
      if (look.place) places.add(look.place);
      names.add(look.heads);
      clear = 0;
      return false;
    }
    const seen = names.size > 0;
    const newPlace = !!look.place && !places.has(look.place);
    const left = look.shown === false && !look.offersSignIn && (seen ? newPlace || !names.has(look.heads) : look.moved && look.newCookie);
    if (!left) { clear = 0; return false; }
    const here = newPlace ? `${look.place}` : `${look.place}\n${look.heads}`;
    clear = clear > 0 && here === at ? clear + 1 : 1;
    at = here;
    return clear >= 2;
  };
}

// OZ4: the names of the site's server-set cookies for the page's address (httpOnly only: no page script sets one), to see
// a new session after the card opened. Names only (Codex review: a token that rotates on every load keeps its name).
// Never kept past the wait, never written or logged. Null when unread.
export async function sessionCookies(page: Page): Promise<Set<string> | null> {
  try {
    const all = await page.context().cookies(page.url());
    return new Set(all.filter((c) => c.httpOnly).map((c) => c.name));
  } catch {
    return null;
  }
}
