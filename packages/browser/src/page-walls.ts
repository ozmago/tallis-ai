// page-walls lane (2026-10-11, live test round 3): what stands between a public page and its reading. A cookie or
// consent box over the page, content that comes after load, a page that needs its scripts, and a bot check. Generic:
// no site is named here; the words are the ones such boxes and checks show, in the languages the fixtures cover.
// Every function that runs in the page (page.evaluate) is self-contained and only reads the DOM.

// A cookie or consent box's controls, in the order they are best clicked: the box's own reject or necessary-only
// buttons first, then accept (lane: reject when there is one, else accept). A control counts only inside a box that
// talks about cookies or consent and covers the page (fixed or sticky, a dialog, or named for cookies or consent).
// A link that leads to another page is never one (a click must not navigate; a javascript: link neither), nor a control
// of a form, nor a
// control in a box that also asks for input (a text field, a choice list, a password: Codex review, a purchase or
// account dialog that only mentions privacy is no consent box). "Privacy" alone does not make a box one.
export function consentControlsInPage(): Element[] {
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const WORDS = /cookie|consent|gdpr|rgpd|dsgvo|consentimiento|consentement|einwilligung|consenso/i;
  const NAMED = /cookie|consent|gdpr|cmp/i;
  const GRANT_ASK = /wants? to access|would like to access|requests? access|is requesting|will be able to|on your behalf|access to your (?:account|data|contacts|files|email|repositor)|permissions|webhook|api key|access token|quiere acceder|solicita acceso|permisos|en tu nombre|souhaite acceder|autorisations|en votre nom|mochte auf|berechtigungen|in ihrem namen|vuole accedere|autorizzazioni|per tuo conto|deseja acessar|permissoes|em seu nome|wil toegang|machtigingen|namens jou|vol accedir/;
  const REJECT = /^(?:reject|reject all|reject cookies|reject all cookies|reject optional cookies|decline|decline all|decline cookies|deny|deny all|refuse|refuse all|necessary only|necessary cookies only|only necessary|only necessary cookies|use necessary cookies only|accept necessary|accept only necessary|accept necessary cookies|accept only necessary cookies|accept essential cookies|essential only|essential cookies only|only essential|only essential cookies|strictly necessary only|continue without accepting|rechazar|rechazar todo|rechazar todas|rechazar cookies|rechazar todas las cookies|solo necesarias|solo las necesarias|aceptar solo necesarias|aceptar solo las necesarias|tout refuser|refuser|refuser tout|continuer sans accepter|alle ablehnen|ablehnen|nur notwendige|nur notwendige cookies|nur erforderliche|nur erforderliche cookies|nur essenzielle cookies|rifiuta|rifiuta tutto|rifiuta tutti|rejeitar|rejeitar tudo|recusar|recusar tudo|weigeren|alles weigeren|odrzuć|odrzuć wszystkie)$/i;
  const ACCEPT = /^(?:accept|accept all|accept cookies|accept all cookies|allow|allow all|allow cookies|allow all cookies|agree|i agree|agree and close|ok|okay|got it|i understand|aceptar|aceptar todo|aceptar todas|aceptar cookies|aceptar todas las cookies|accepter|accepter tout|tout accepter|accepter les cookies|j'accepte|akzeptieren|alle akzeptieren|zustimmen|alle zulassen|accetta|accetta tutto|accetta tutti|aceitar|aceitar tudo|accepteren|alles accepteren|akceptuj|akceptuj wszystkie)$/i;
  const shown = (el: Element) => {
    const r = el.getBoundingClientRect();
    const st = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const parentOf = (el: Element): Element | null => el.parentElement ?? ((el.getRootNode() as ShadowRoot).host ?? null);
  const covers = (el: Element) => {
    const st = getComputedStyle(el);
    const role = el.getAttribute("role") ?? "";
    return st.position === "fixed" || st.position === "sticky" || /^(?:alert)?dialog$/.test(role) || el.getAttribute("aria-modal") === "true"
      || el.tagName === "DIALOG" || NAMED.test(`${el.id} ${typeof el.className === "string" ? el.className : ""}`);
  };
  // The box is the outermost element around the control that covers the page (fixed or sticky, a dialog); only when there
  // is none, the nearest one named for cookies or consent. Never the control itself (Codex review: a button named
  // "cookie-consent" inside a purchase dialog). The box must talk about cookies or consent and ask for no input (its
  // checkboxes are the cookie choices and may stay).
  const overlays = (el: Element) => {
    const st = getComputedStyle(el);
    const role = el.getAttribute("role") ?? "";
    return st.position === "fixed" || st.position === "sticky" || /^(?:alert)?dialog$/.test(role) || el.getAttribute("aria-modal") === "true" || el.tagName === "DIALOG";
  };
  const inBox = (control: Element, name = "") => {
    let outer: Element | null = null;
    let named: Element | null = null;
    let node = parentOf(control);
    for (let depth = 0; node && depth < 25 && node !== document.body && node !== document.documentElement; depth++, node = parentOf(node)) {
      if (overlays(node)) outer = node;
      else if (!named && covers(node)) named = node;
    }
    const box = outer ?? named;
    if (!box) return false;
    const text = clean((box as HTMLElement).innerText ?? box.textContent);
    if (text.length > 6000 || !WORDS.test(`${text} ${box.id} ${typeof box.className === "string" ? box.className : ""}`)) return false;
    // consent-gate lane: a box that asks to give an app or a person access (it "wants to access", lists permissions,
    // names a webhook or an API key) is never a cookie box, whatever else it says: its Allow grants access (grant.ts).
    if (GRANT_ASK.test(text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase())) return false;
    // An "Allow" (or "Allow all") in a box that never says cookies is no cookie choice: it may grant access (Codex review F3).
    if (/^allow(?: all)?$/i.test(name) && !/cookie|galleta|galeta/i.test(text)) return false;
    return !box.querySelector("input:not([type=checkbox]):not([type=hidden]):not([type=button]):not([type=submit]), select, textarea, [contenteditable=true]");
  };
  const all: Element[] = [];
  const collect = (root: Document | ShadowRoot) => {
    for (const el of Array.from(root.querySelectorAll("button, [role=button], a, input[type=button], input[type=submit]"))) all.push(el);
    for (const el of Array.from(root.querySelectorAll("*"))) if (el.shadowRoot) collect(el.shadowRoot);
  };
  collect(document);
  const rejects: Element[] = [];
  const accepts: Element[] = [];
  for (const el of all) {
    if (!shown(el) || (el as HTMLButtonElement).disabled) continue;
    // Never a control of a form (integrator's Codex round 3: an "Accept" type=button in a real form), never a link that
    // goes anywhere, a javascript: one too (it can navigate away); a link only to a fragment, or with no address.
    if ((el as HTMLButtonElement).form || el.closest("form")) continue;
    if (el.tagName === "A") {
      const href = (el.getAttribute("href") ?? "").trim();
      if (href && !href.startsWith("#")) continue;
    }
    const name = clean((el as HTMLElement).innerText || (el as HTMLInputElement).value || el.getAttribute("aria-label") || el.getAttribute("title"))
      .replace(/[.!]+$/, "");
    const list = REJECT.test(name) ? rejects : ACCEPT.test(name) ? accepts : null;
    if (list && inBox(el, name)) list.push(el);
  }
  return [...rejects, ...accepts];
}

// How finished the page looks after load: a needs-JavaScript shell, a table with headings and no rows, a region that
// says it is busy or still loading, or very little text. `size` changes as content comes (text and items).
export interface PageState { size: number; text: number; controls: number; needsJs: boolean; emptyTable: boolean; busy: boolean; challenge: boolean; title: string; scripts: boolean; passwordField: boolean }
export function pageStateInPage(): PageState {
  const body = document.body;
  const text = ((body?.innerText ?? "").replace(/\s+/g, " ").trim());
  const NEEDS_JS = /(?:enable|turn on|activate|switch on) javascript|javascript (?:is )?(?:required|disabled|needed|must be enabled)|(?:requires?|needs?) javascript|activa(?:r)? javascript|javascript (?:est )?(?:désactivé|requis)|activez javascript|javascript aktivieren|aktivieren sie javascript|abilita javascript|ative o javascript/i;
  const emptyTable = Array.from(document.querySelectorAll("table")).some((t) => !!t.querySelector("th") && !Array.from(t.querySelectorAll("tr")).some((tr) => !!tr.querySelector("td")));
  // item-pages lane (live test round 4, s07: a table a script builds after load, on a page with enough other text): a
  // shown placeholder that says it is loading is busy too.
  const LOADING = /^(?:loading|cargando|chargement|wird geladen|caricamento|carregando|a carregar|laden)\b[^]{0,40}$/i;
  const loading = Array.from(document.querySelectorAll("p, div, span, td, li, section")).slice(0, 3000).some((el) => {
    if (el.children.length > 2) return false;
    const t = ((el as HTMLElement).innerText ?? "").trim();
    return t.length > 0 && t.length <= 60 && LOADING.test(t) && el.getClientRects().length > 0;
  });
  const busy = loading || !!document.querySelector("[aria-busy=true], [class*=skeleton i]");
  const shownPassword = Array.from(document.querySelectorAll("input[type=password]")).some((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden");
  return {
    size: text.length + document.querySelectorAll("a, li, tr, img, article").length * 10,
    text: text.length,
    controls: document.querySelectorAll("a[href], button, input, select, textarea").length,
    needsJs: NEEDS_JS.test(text) && text.length < 600,
    emptyTable,
    busy,
    // The bot-check sign is interstitialInPage's alone; readPageState sets it (false when this function runs alone).
    challenge: false,
    passwordField: shownPassword,
    title: document.title.slice(0, 200),
    scripts: document.scripts.length > 0,
  };
}

// agent-honest item 5 (decision 50; harness audit C1; Jev shape_only at 1.0): a bot check is known by its shape, never
// by its words. A check is a shown challenge widget: a frame, form, field or box (a div or span, not a heading or text)
// whose own address, name or id says captcha or challenge, or a widget's site key; one marked invisible (size=invisible,
// data-size=invisible) is none. It is an interstitial (Codex review 2, 3) when it covers the page (a fixed overlay over
// most of the window, whatever stands under it), or when it stands where the requested page should be: little text (at
// most 1200 characters), few shown links (at most 12), at most one shown text box (a contact form with a captcha is a
// form), no shown password box (a sign-in with a robot check on it is the customer's own). A document the site refused
// (403, 429, 503) is one too when, thin, it loads a script whose address says captcha or challenge (Codex review 4: a
// refused page that only runs analytics is a refusal, not a check). A script file alone on a page answered 200 is none
// (many pages load a captcha script for a later form). A page that only talks about a check is none; a check in any
// language is one. Self-contained: it runs in the page, so its numbers are written in it.
export function interstitialInPage(): boolean {
  const SIGN = /captcha|challenge/i;
  const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const invisible = (el: Element) => el.closest("[data-size=invisible]") !== null || (el.tagName === "IFRAME" && /[?&#]size=invisible\b/i.test(el.getAttribute("src") ?? ""));
  const widgets = Array.from(document.querySelectorAll("[data-sitekey], iframe, form, input, textarea, div[id], span[id]")).slice(0, 2000).filter((el) => {
    if (!shown(el) || invisible(el)) return false;
    return el.hasAttribute("data-sitekey") || SIGN.test([el.getAttribute("src"), el.getAttribute("action"), el.getAttribute("name"), el.id].filter(Boolean).join(" "));
  });
  // A widget in a fixed layer that covers most of the window blocks the page, however long the page under it is.
  const covers = (el: Element) => {
    for (let n: Element | null = el; n && n !== document.body; n = n.parentElement) {
      if (getComputedStyle(n).position !== "fixed") continue;
      const r = n.getBoundingClientRect();
      if (r.width * r.height >= 0.6 * window.innerWidth * window.innerHeight) return true;
    }
    return false;
  };
  if (Array.from(document.querySelectorAll("input[type=password]")).some(shown)) return false;
  if (widgets.some(covers)) return true;
  const text = (document.body?.innerText ?? "").replace(/\s+/g, " ").trim();
  if (text.length > 1200 || Array.from(document.querySelectorAll("a[href]")).filter(shown).length > 12) return false;
  const boxes = Array.from(document.querySelectorAll("input, textarea, select"))
    .filter((e) => !["hidden", "submit", "button", "reset", "image", "checkbox", "radio"].includes(((e as HTMLInputElement).type ?? "").toLowerCase()) && shown(e));
  if (boxes.length > 1) return false;
  if (widgets.length) return true;
  const nav = performance.getEntriesByType("navigation")[0] as (PerformanceEntry & { responseStatus?: number }) | undefined;
  return [403, 429, 503].includes(nav?.responseStatus ?? 0) && Array.from(document.scripts).some((s) => SIGN.test(s.getAttribute("src") ?? ""));
}

// The page's state with the one bot-check sign, as every caller reads it.
export async function readPageState(page: { evaluate<R>(fn: () => R): Promise<R> }): Promise<PageState> {
  const [state, challenge] = await Promise.all([page.evaluate(pageStateInPage), page.evaluate(interstitialInPage)]);
  return { ...state, challenge };
}

// The page looks unfinished: wait for what comes after load. Only a page with scripts can still draw something; a short
// page only when it is nearly empty too (an app's shell: few links or controls), not a short page that is complete.
export const unfinished = (s: PageState): boolean => s.scripts && (s.needsJs || s.emptyTable || s.busy || (s.text < SHORT_TEXT && s.controls < SHELL_CONTROLS));
const SHELL_CONTROLS = 5;
const SHORT_TEXT = 200;
