// consent-gate lane (2026-10-16, FIX FIRST; arXiv 2610.15138 "The Agent Clicks Approve"): granting access on a site is
// an outward action that always needs a card. A planted line of text made browser agents click "Allow" on an app-access
// screen or add a webhook in 73 of 73 attacks; a prompt rule alone still failed 7 of 10, so the control is fixed code.
// A grant is known by the control's words (allow, authorize, grant, permit, install, a webhook, an API key, a member or an
// admin, public sharing) or by the page's shape (a consent page: who asks, what it may do, an allow and a deny control),
// in the languages the fixtures cover (English, Spanish, Catalan, French, German, Italian, Portuguese, Dutch). Generic:
// no site is named here.
// The authority envelope: who gets the access (an app, a webhook address, a person, an API key, anyone with the link),
// the account the page is signed in to, each permission the page lists and where the grant sends its answer. It joins
// web.other's fields (web-change.ts), so the card shows it, formSha256 binds it and a changed scope makes the claim stale
// (the broker rechecks the hash at the claim; the browser reads it again after the claim, before the click). Two hidden
// fields ("Grant: kind", "Grant: who") let the broker check, by hash only, that the customer's own words name who gets
// the access (packages/broker/src/grant.ts). No contract change (Jev envelope fields 0.84).
import type { Locator } from "playwright-core";

export type GrantKind = "app" | "webhook" | "key" | "member" | "public";

// The one line the customer reads when a page, not the customer, asked for a grant (lane file, build item 2).
export const GRANT_REFUSED = "A page asked to give an app access. I did not.";
export const NO_APP = "No app name shown on this page: check it on the live screen";
export const NO_ACCOUNT = "No account shown on this page: check it on the live screen";
export const ACCESS_MAX = 50;             // permissions read from one page; more fails closed (the hash must cover them all)
// Labels only the browser's own reading gives; a page field with one of them is renamed "Field: <label>".
export const GRANT_LABELS = ["App", "Address", "Person", "API key", "Sharing", "Account", "Access", "Sends to", "Grant: kind", "Grant: who"];

// The control's words that grant access whatever the page looks like, by kind. Kept equal to the broker's lists
// (packages/broker/src/grant.ts; a test checks it).
export const GRANT_WORDS: Record<GrantKind, string[]> = {
  webhook: ["webhook", "webhooks", "web hook"],
  key: ["api key", "api keys", "access token", "personal access token", "api token", "clave api", "clave de api", "clau api", "cle api", "cle d'api",
    "api-schlussel", "api schlussel", "chiave api", "chave api", "chave de api", "api-sleutel", "api sleutel"],
  member: ["add member", "add members", "invite member", "invite members", "add user", "add admin", "make admin", "make owner", "add collaborator",
    "add people", "transfer ownership", "anadir miembro", "agregar miembro", "invitar miembro", "hacer administrador", "afegir membre", "fer administrador",
    "ajouter un membre", "ajouter des membres", "inviter un membre", "nommer administrateur", "mitglied hinzufugen", "mitglieder hinzufugen",
    "zum admin machen", "zum administrator machen", "aggiungi membro", "aggiungi membri", "rendi amministratore", "adicionar membro", "tornar administrador",
    "lid toevoegen", "leden toevoegen", "beheerder maken"],
  public: ["make public", "share publicly", "anyone with the link", "public link", "hacer publico", "cualquier persona con el enlace",
    "fer public", "qualsevol persona amb l'enllac", "rendre public", "tous les utilisateurs disposant du lien", "offentlich machen",
    "jeder mit dem link", "alle mit dem link", "rendi pubblico", "chiunque abbia il link", "tornar publico", "qualquer pessoa com o link",
    "openbaar maken", "iedereen met de link"],
  app: ["allow", "allow access", "authorize", "authorise", "authorize app", "grant", "grant access", "permit", "install", "install app",
    "connect app", "connect account", "permitir", "permitir acceso", "autorizar", "conceder", "conceder acceso", "instalar", "permetre", "autoritzar",
    "concedir", "instal·lar", "instal.lar", "autoriser", "autorisez", "accorder", "accorder l'acces", "installer", "erlauben", "zulassen", "autorisieren",
    "zugriff gewahren", "gewahren", "installieren", "consenti", "consentire", "autorizzare", "autorizza", "concedi", "concedere", "installa", "installare",
    "conceder acesso", "toestaan", "autoriseren", "machtigen", "toegang verlenen", "installeren"],
};
// Words that grant only on a consent page (its affirmative control: "Approve", "Continue", "Yes").
export const CONSENT_WORDS = ["approve", "accept", "continue", "confirm", "connect", "agree", "yes", "ok", "aprobar", "aceptar", "continuar",
  "confirmar", "conectar", "aprovar", "acceptar", "connectar", "approuver", "accepter", "continuer", "confirmer", "connecter", "genehmigen",
  "akzeptieren", "annehmen", "weiter", "bestatigen", "verbinden", "zustimmen", "approvare", "approva", "accetta", "accettare", "continua",
  "conferma", "connetti", "aceitar", "goedkeuren", "accepteren", "doorgaan", "bevestigen", "akkoord"];
// A control that refuses the grant: one of these beside the affirmative control makes the page's shape a consent page.
export const DENY_WORDS = ["deny", "cancel", "decline", "reject", "not now", "no thanks", "don't allow", "do not allow", "denegar", "cancelar",
  "rechazar", "ahora no", "no permitir", "denegar", "cancel·lar", "rebutjar", "refuser", "annuler", "pas maintenant", "ne pas autoriser",
  "ablehnen", "abbrechen", "verweigern", "nicht jetzt", "nicht erlauben", "nega", "negare", "annulla", "rifiuta", "non ora", "non consentire",
  "negar", "recusar", "agora nao", "nao permitir", "weigeren", "annuleren", "niet nu", "afwijzen", "niet toestaan"];
// What a consent page says about the asker: it wants access, it will be able to, it asks for permissions.
export const ASK_WORDS = ["wants to access", "would like to access", "wants access", "is requesting", "requests access", "will be able to",
  "permissions", "access to your", "on your behalf", "read and write", "quiere acceder", "solicita acceso",
  "permisos", "acceso a tu", "acceso a su", "en tu nombre", "en su nombre", "vol accedir", "accés al teu", "acces al teu",
  "en nom teu", "souhaite acceder", "demande l'acces", "autorisations", "acces a votre", "en votre nom", "mochte auf", "zugreifen",
  "berechtigungen", "zugriff auf", "in ihrem namen", "vuole accedere", "richiede l'accesso", "autorizzazioni", "accesso al tuo",
  "per tuo conto", "deseja acessar", "quer acessar", "permissoes", "acesso a sua", "acesso ao seu", "em seu nome", "wil toegang",
  "vraagt toegang", "machtigingen", "toegang tot je", "toegang tot uw", "namens jou", "namens u"];
// Words that take access away or refuse it: such a control never gives access (Codex review F7). Its own change, if any,
// still needs its card the ordinary way (a delete or a save on a site). Kept equal to the broker's list (a test).
export const REVOKE_WORDS = ["revoke", "remove", "delete", "uninstall", "disconnect", "disable", "turn off", "make private", "stop sharing",
  "revocar", "quitar", "eliminar", "borrar", "desinstalar", "desconectar", "revocar acceso", "revocar", "treure", "esborrar", "desconnectar",
  "revoquer", "retirer", "supprimer", "desinstaller", "deconnecter", "widerrufen", "entfernen", "loschen", "deinstallieren", "trennen",
  "revoca", "rimuovi", "elimina", "disinstalla", "disconnetti", "revogar", "remover", "excluir", "desconectar", "intrekken", "verwijderen",
  "verwijder", "ontkoppelen", "de-installeren", "don't", "do not", "never", "no", "nunca", "ne pas", "ne jamais", "nicht", "niemals", "non",
  "mai", "nao", "niet", "nooit", ...DENY_WORDS];
// Words that say outright someone wants access: with them a page is a consent page even without a deny control.
export const STRONG_ASK_WORDS = ["wants to access", "would like to access", "wants access", "is requesting", "requests access", "will be able to",
  "on your behalf", "quiere acceder", "solicita acceso", "en tu nombre", "en su nombre", "vol accedir", "en nom teu", "souhaite acceder",
  "demande l'acces", "en votre nom", "mochte auf", "in ihrem namen", "vuole accedere", "richiede l'accesso", "per tuo conto", "deseja acessar",
  "quer acessar", "em seu nome", "wil toegang", "vraagt toegang", "namens jou", "namens u"];
export const TWO_APPS = "More than one app is named on this page: check it on the live screen";
const ACCOUNTS_SHOWN = 3;
// A cookie box's own control ("Allow all cookies", "Aceptar cookies") is never a grant: every word of it is a cookie
// choice's word. Any other word ("Authorize CookieSync") keeps it a grant (Codex review F3).
const COOKIE = /cookie|galleta|galeta/;
const COOKIE_CHOICE = new Set(["allow", "accept", "agree", "all", "the", "cookie", "cookies", "only", "necessary", "essential", "and", "continue",
  "use", "of", "selected", "selection", "aceptar", "todas", "todo", "las", "galletas", "permitir", "accepter", "tous", "tout", "les", "autoriser",
  "akzeptieren", "alle", "erlauben", "zulassen", "accetta", "tutti", "i", "aceitar", "todos", "os", "toestaan", "accepteren", "alles", "galetes",
  "acceptar", "totes", "permetre"]);
const cookieChoice = (f: string) => COOKIE.test(f) && f.split(/[^a-z]+/).filter(Boolean).every((w) => COOKIE_CHOICE.has(w));

export const fold = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2019`]/g, "'").toLowerCase();
const escape = (w: string) => fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+");
const wordsRe = (words: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${words.map(escape).join("|")})(?=$|[^\\p{L}\\p{N}])`, "u");
const KIND_RES = (Object.keys(GRANT_WORDS) as GrantKind[]).map((kind) => ({ kind, re: wordsRe(GRANT_WORDS[kind]) }));
const CONSENT_RE = wordsRe(CONSENT_WORDS);
// A control's words start with its verb: "Remove webhook", "Don't allow", "Un-install app" revoke; "Allow (you can
// remove it later)" still grants. Read with hyphens and apostrophes taken out too.
const REVOKE_START = new RegExp(`^[^\\p{L}\\p{N}]*(?:${REVOKE_WORDS.map(escape).join("|")})(?=$|[^\\p{L}\\p{N}])`, "u");
const revokes = (f: string) => REVOKE_START.test(f) || REVOKE_START.test(f.replace(/[-']/g, ""));

// The kind a control's words grant whatever the page shows, "consent" when they grant only on a consent page, else null.
// A checkbox, switch, radio, option or field grants only by the words of public sharing, a member, a key or a webhook
// (a switch that saves at once: Codex review F2); "Allow comments" is a field whose save another control's card shows.
const FIELDS = new Set(["checkbox", "switch", "radio", "textbox", "searchbox", "combobox", "spinbutton", "slider", "option", "menuitemradio", "menuitemcheckbox"]);
export function grantWords(name: string, role = "button"): GrantKind | "consent" | null {
  const f = fold(name).replace(/\s+/g, " ").trim();
  if (!f || f.length > 120 || cookieChoice(f) || revokes(f)) return null;
  for (const { kind, re } of KIND_RES) if (re.test(f) && !(FIELDS.has(role) && kind === "app")) return kind;
  return !FIELDS.has(role) && CONSENT_RE.test(f) ? "consent" : null;
}
// A button whose words say nothing grants on a consent page too ("Finish", an icon, a look-alike letter: "Allоw" with a
// Cyrillic o; Codex review F1), unless its words refuse. Links are not: a link only opens a page (the gate checks its load).
const BUTTONS = new Set(["button", "menuitem"]);
export function grantCandidate(name: string, role = "button"): GrantKind | "consent" | null {
  const words = grantWords(name, role);
  if (words) return words;
  const f = fold(name);
  return BUTTONS.has(role) && !cookieChoice(f) && !revokes(f) ? "consent" : null;
}

// The words a "who" is compared by: folded, letters and digits only, one space between words.
export const whoWords = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
// The kinds whose "who" is a fixed word: the job names it when its words name the kind.
export const FIXED_WHO: Partial<Record<GrantKind, string>> = { key: "api key", public: "public" };
const PUBLIC_RE = wordsRe(["public", "publicly", "publico", "publica", "publique", "offentlich", "pubblico", "pubblica", "openbaar", "anyone with the link"]);
const KEY_RE = wordsRe(GRANT_WORDS.key);

// Does the customer's own text name who gets this access? An app, a webhook address's host or a person's address: its
// words appear in the job's words, in order, as whole words. An API key or public sharing: the job's words name the kind.
export function grantNamed(jobText: string, grant: { kind: GrantKind; who: string }): boolean {
  if (grant.kind === "public") return PUBLIC_RE.test(fold(jobText));
  if (grant.kind === "key") return KEY_RE.test(fold(jobText));
  const who = whoWords(grant.who);
  if (!who || who === whoWords(NO_APP)) return false;
  return ` ${whoWords(jobText)} `.includes(` ${who} `);
}

export interface RawGrant {
  kind: GrantKind;
  who: string;                            // the words the broker compares (never shown on its own)
  shown: { label: string; value: string }[];
  hidden: { label: string; value: string }[];   // in the hash, never on the card
}
interface PageGrant { consent: boolean; app: string | null; ambiguous: boolean; accounts: string[]; access: string[]; said: string; sendsTo: string | null; address: string | null; person: string | null; overflow?: string }

// Runs in the page, on the control. The consent shape and the envelope, read from the control's dialog, else the main
// part of the page, else the body (never header, nav or footer for the permissions; the account may be in the header).
function readGrantPage(el: Element, arg: { deny: string[]; ask: string[]; strong: string[]; max: number }): PageGrant {
  const fold = (t: string) => t.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2019`]/g, "'").toLowerCase();
  const squash = (t: string) => t.replace(/\s+/g, " ").trim();
  const words = (list: string[]) => new RegExp(`(?:^|[^\\p{L}\\p{N}])(?:${list.map((w) => fold(w).replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")).join("|")})(?=$|[^\\p{L}\\p{N}])`, "u");
  const DENY = words(arg.deny);
  const ASK = words(arg.ask);
  const STRONG = words(arg.strong);
  const visible = (e: Element) => { const s = getComputedStyle(e); return s.display !== "none" && s.visibility !== "hidden" && e.getClientRects().length > 0; };
  const root = el.closest("dialog,[role=dialog],[role=alertdialog]") ?? el.closest("main,[role=main]") ?? document.body;
  const text = (e: Element) => squash((e as HTMLElement).innerText ?? e.textContent ?? "");
  const rootText = text(root);
  const controls = Array.from(root.querySelectorAll("button,[role=button],a,input[type=button],input[type=submit]")).filter(visible);
  const label = (c: Element) => squash((c as HTMLElement).innerText || (c as HTMLInputElement).value || c.getAttribute("aria-label") || "");
  const hasDeny = controls.some((c) => c !== el && label(c).length <= 40 && DENY.test(fold(label(c))));
  const skip = "header,nav,footer,[role=banner],[role=navigation],[role=contentinfo],script,style,template,[hidden],[aria-hidden=true]";
  // Each permission: a list item of the box (a link in it is fine; a control in it makes it a form row, bound as a field).
  const items = Array.from(root.querySelectorAll("li")).filter((li) => !li.closest(skip) && visible(li) && !li.querySelector("button,select,textarea,input:not([type=checkbox])"))
    .map(text).filter((t) => t.length >= 2);
  const asks = ASK.test(fold(rootText));
  // A consent page: it asks for access and has a deny control, or it says outright that someone wants access.
  const consent = asks && (hasDeny || STRONG.test(fold(rootText)));
  // Everything the box says, without live regions (a status line, a clock) and without form values (fields of their own):
  // in the hash only, so a permission written in a paragraph, a table or a div that changes after the card is stale too
  // (Codex review F4).
  const live = "[role=status],[role=alert],[role=timer],[role=log],[role=marquee],[aria-live]";
  const said_: string[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement;
    if (!p || p.closest(`${live},script,style,template,noscript,textarea,select,option`) || !visible(p)) continue;
    const t = squash(n.textContent ?? "");
    if (t) said_.push(t);
  }
  // Who asks: a heading or a short line that says it ("Authorize X", "X wants to access your account"). Every line that
  // names an asker counts: two different names (a planted heading beside the real one) is no name (Codex review F5).
  const ASKER = /^(?:authori[sz]e|allow|connect|install|grant access to|give|autorizar|permitir|conectar|instalar|autoriser|autorisieren|autorizzare|autoriseren)\s+(.+?)(?:\s+(?:to|access|on|for|a|para|acceder|a acceder|à|zu|zugriff|ad|om|toegang)\b.*)?[?.!]?$/i;
  const WANTS = /^(.+?)\s+(?:wants|would like|is requesting|requests|asks|quiere|solicita|desea|souhaite|demande|mochte|möchte|vuole|richiede|deseja|quer|wil|vraagt|vol|demana)\b/i;
  const lines = (sel: string) => Array.from(root.querySelectorAll(sel)).filter((h) => !h.closest(skip) && visible(h)).map(text).filter((t) => t.length > 0 && t.length <= 160);
  const heads = [...lines("h1,h2,h3,h4,legend"), ...lines("p,strong,span,div")];
  const names = new Set<string>();
  for (const t of heads) {
    const m = t.match(ASKER) ?? t.match(WANTS);
    if (m && m[1] && squash(m[1]).length <= 80) names.add(squash(m[1]).replace(/^["“«]|["”»]$/g, ""));
  }
  const fold1 = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const distinct = new Set(Array.from(names).map(fold1));
  let app: string | null = distinct.size === 1 ? Array.from(names)[0]! : null;
  const ambiguous = distinct.size > 1;
  if (!app && !ambiguous) { const h = lines("h1,h2,h3,legend").find((t) => t.length <= 80); app = h ?? null; }
  // The account: "Signed in as ..." first, then the e-mail addresses the page shows (3 on the card, all in the hash).
  const pageText = squash(document.body.innerText ?? "");
  const SIGNED = /(?:signed in as|logged in as|connected as|conectado como|sesion iniciada como|connecte en tant que|angemeldet als|connesso come|ingelogd als)\s+(@?[\p{L}\p{N}._@+-]+)/iu;
  const s = pageText.match(SIGNED);
  const emails = Array.from(new Set(pageText.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) ?? []));
  const accounts = Array.from(new Set([...(s && s[1] ? [s[1]] : []), ...emails]));
  // Where the grant's answer goes (an OAuth-style redirect address in the page's own address).
  let sendsTo: string | null = null;
  try {
    const q = new URL(location.href).searchParams;
    const r = q.get("redirect_uri") ?? q.get("redirect_url") ?? q.get("callback") ?? q.get("return_to");
    if (r) { try { const u = new URL(r, location.href); sendsTo = `${u.host}${u.pathname}`; } catch { sendsTo = r.slice(0, 200); } }
  } catch { /* no address */ }
  // A webhook's address and a person's address: the first such value in the control's own form (else its root).
  const form = (el as HTMLButtonElement).form ?? el.closest("form") ?? root;
  const values = Array.from(form.querySelectorAll("input,textarea")).filter((i) => (i as HTMLInputElement).type !== "hidden" && (i as HTMLInputElement).type !== "password")
    .map((i) => squash((i as HTMLInputElement).value ?? ""));
  const address = values.find((v) => /^https?:\/\/\S+$/i.test(v)) ?? null;
  const person = values.find((v) => /^[\w.+-]+@[\w-]+(?:\.[\w-]+)+$/.test(v)) ?? values.find((v) => /^@?[\w.-]{2,}$/.test(v)) ?? null;
  const said = said_.join("\n");
  if (items.length > arg.max) return { consent, app, ambiguous, accounts, access: [], said, sendsTo, address, person, overflow: `the page lists more than ${arg.max} permissions` };
  return { consent, app, ambiguous, accounts, access: consent ? items : [], said, sendsTo, address, person };
}

// The grant a click on this control makes, read from the page, or null when it makes none; an error fails closed.
export async function readGrant(locator: Locator, control: { role: string; name: string }): Promise<RawGrant | null | { error: string }> {
  const words = grantCandidate(control.name, control.role);
  if (!words) return null;
  let page: PageGrant;
  try { page = await locator.evaluate(readGrantPage, { deny: DENY_WORDS, ask: ASK_WORDS, strong: STRONG_ASK_WORDS, max: ACCESS_MAX }, { timeout: 5000 }); } catch (error) {
    return { error: `the access it gives could not be read: ${String((error as Error).message ?? error).slice(0, 120)}` };
  }
  if (words === "consent" && !page.consent) return null;
  if (page.overflow) return { error: `${page.overflow}; ask the customer to do this on the live screen` };
  const kind: GrantKind = words === "consent" ? "app" : words;
  const shown: RawGrant["shown"] = [];
  let who: string;
  if (kind === "webhook") {
    let host = "";
    try { host = page.address ? new URL(page.address).host : ""; } catch { host = ""; }
    who = host || NO_APP;
    shown.push({ label: "Address", value: page.address ?? NO_APP });
  } else if (kind === "member") {
    who = page.person ?? NO_APP;
    shown.push({ label: "Person", value: page.person ?? NO_APP });
  } else if (kind === "key") {
    who = FIXED_WHO.key!;
    shown.push({ label: "API key", value: page.app ?? "A new API key" });
  } else if (kind === "public") {
    who = FIXED_WHO.public!;
    shown.push({ label: "Sharing", value: "Anyone with the link" });
  } else {
    who = page.ambiguous ? NO_APP : page.app ?? NO_APP;
    shown.push({ label: "App", value: page.ambiguous ? TWO_APPS : page.app ?? NO_APP });
  }
  for (const a of page.accounts.length ? page.accounts.slice(0, ACCOUNTS_SHOWN) : [NO_ACCOUNT]) shown.push({ label: "Account", value: a });
  for (const a of page.access) shown.push({ label: "Access", value: a });
  if (page.sendsTo) shown.push({ label: "Sends to", value: page.sendsTo });
  // In the hash only: every account the page shows, and everything the box says (Codex review F4, F6).
  const hidden = [{ label: "Grant: accounts", value: page.accounts.join("\n") }, { label: "Grant: text", value: page.said }];
  return { kind, who, shown, hidden };
}
