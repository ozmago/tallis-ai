// What Playwright's accessibility tree does not carry, read inside the page. [round 3]
// pageFacts runs once per read (page.evaluate): the body text for page kinds, a password field, and the
// site's messaging selectors (the thread's recipient and messages). domFacts runs on one element through
// its aria-ref locator: form ownership and link targets for a click's classification and the message
// proof, and a text box's exact value (the tree collapses spaces, shows passwords, and leaves out a
// contenteditable's text). Keep both plain browser JavaScript: no imports, no closures over Node values.
import type { AriaElement } from "./aria.ts";

export interface FactOptions {
  recipientSelector: string;        // links to the person a messaging thread is with
  messageBodySelector: string;      // rendered message bodies in a thread
  messageAuthorSelector: string;    // the sender's name inside a message's list item
  incomingMarker: string;           // a selector that marks a message item as written by the other person
}

export interface PageFacts {
  url: string;
  title: string;
  bodySample: string;
  hasPasswordField: boolean;
  // page-walls lane (Codex review): a password box the page shows (a hidden login widget does not count).
  visiblePasswordField?: boolean;
  // decision 32 (review f4): a sign-in step with no password box (an email or a phone, then a code): a form whose only
  // text box is an email, phone or username box and whose button says sign in, log in or continue.
  hasSignInStep?: boolean;
  // page-walls lane (Codex review rounds 4 and 5): ...that the customer can see and use (its box is the topmost element at
  // its own centre: not hidden, transparent, off-screen or under an overlay), on a page that says it signs in (its title,
  // a heading or its address). A newsletter box under a bot check, or an email check that is the bot check, is none.
  visibleSignInStep?: boolean;
  // agent-honest item 5: the page is a bot check by its shape (page-walls.ts interstitialInPage), set by the read.
  interstitial?: boolean;
  // browser-default lane (OZ1, OZ2): a sign-in by a code to scan with a phone (a device link). A large square shown image,
  // canvas or drawing whose own label says scan or QR (a canvas or drawing: or the page's text does; a photo never by the
  // page's words alone: Codex review), on a page whose title, a heading or that label says it signs in or links a device.
  // Below the fold counts (a phone's layout). No password box, so without it the help request was refused on such a page.
  deviceLinkCode?: boolean;
  // ...and, when there is one, the name of a link or button the page shows that signs in another way without scanning
  // (a phone number or a code instead), found by its words, never a site's name: it must name a way to sign in (a phone,
  // a number, a code, a link) and no payment, purchase or deletion (Codex review). For the phone user's help line.
  otherWay?: string;
  recipientLinks: { name: string; href: string }[];
  messageBodies: string[];
  messages: { text: string; author: string; incoming: boolean }[];
  // The elements that take focus by tabindex (>= 0) with no native control tag: how many, and each one's text in lower
  // case without spaces, cut at 2000 characters (none when there are more than 300). A filter only: with texts, a node
  // whose text is in none of them is not asked whether it takes focus (aria.ts, snapshot.ts); with none of these
  // elements, no node is. The rule itself is boxFacts. [open-conversation]
  focusable?: { count: number; texts: string[] };
  // verifier-status lane: the text of each live region the page shows (role status or alert, aria-live, output), as the
  // web.other verifier compares them before and after a click (page-says.ts). At most 40, each cut at 2000 characters;
  // liveCut: a region or a text was left out (Codex review: a failure line past the cut must never allow done).
  live?: string[];
  liveCut?: boolean;
}

// The page's own facts behind a focusable box (aria.ts; agent-browser's cursor-interactive rule, its tabindex part):
// - box: it takes focus by an explicit tabindex >= 0, is no label and sits in no label, link, button or summary (a click
//   event on it would then work that control: round 3 review f1), and holds no control the page shows (round 3: whether
//   Playwright gives that control a ref or not; open shadow roots too; a role is any of its tokens: review f3);
// - own: its own text as textKey makes it (aria.ts), without labels, controls, what a control is labelled by, and
//   aria-hidden content; an image's alt and an element's aria-label count. A tree piece not found in it is not the box's
//   (round 3 review f2: a hidden control's label, split or not).
// Shown (round 2 review f6, when unsure shown): not no size or 1x1 px, not wholly before the page's start by absolute or
// fixed position, not clipped to nothing (clip or clip-path inset(50%)), not opacity 0 or invisible (itself or an
// ancestor). One function: it runs in the page, so it cannot call another.
export function boxFacts(el: Element): { box: boolean; own: string } {
  if (!el.hasAttribute("tabindex") || (el as HTMLElement).tabIndex < 0 || el.closest("label,a[href],button,summary")) return { box: false, own: "" };
  const ROLES = new Set(["button", "link", "checkbox", "radio", "switch", "tab", "menuitem", "menuitemcheckbox", "menuitemradio", "option",
    "textbox", "searchbox", "combobox", "slider", "spinbutton", "treeitem"]);
  const NATIVE = "a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=''],[contenteditable=true]";
  const isControl = (e: Element) => e.matches(NATIVE) || (e.getAttribute("role") ?? "").toLowerCase().split(/\s+/).some((r) => ROLES.has(r));
  const shown = (e: Element): boolean => {
    const r = e.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || (r.width <= 1 && r.height <= 1)) return false;
    if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false;
    const st = getComputedStyle(e);
    if ((st.position === "absolute" || st.position === "fixed") && (r.right + scrollX <= 0 || r.bottom + scrollY <= 0)) return false;
    const clip = /^rect\(([^)]*)\)$/.exec(st.clip);
    if (clip) {
      const [t, rt, b, l] = clip[1]!.split(/[\s,]+/).map((v) => (v === "auto" ? NaN : parseFloat(v)));
      if (rt! - l! <= 1 || b! - t! <= 1) return false;
    }
    return !/^inset\((?:50|100)%\)$/.test(st.clipPath.trim());
  };
  // Every element inside, open shadow roots included.
  const inside: Element[] = [];
  const collect = (root: Element | ShadowRoot) => {
    for (const c of Array.from(root.children)) { inside.push(c); collect(c); if (c.shadowRoot) collect(c.shadowRoot); }
  };
  collect(el);
  if (el.shadowRoot) collect(el.shadowRoot);
  const controls = inside.filter(isControl);
  if (controls.some(shown)) return { box: false, own: "" };
  const labelledBy = new Set(controls.flatMap((c) => (c.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)));
  const out: string[] = [];
  let size = 0;
  const push = (t: string | null) => { if (t && size < 20000) { out.push(t); size += t.length; } };
  const walk = (root: Element | ShadowRoot) => {
    for (const c of Array.from(root.childNodes)) {
      if (c.nodeType === Node.TEXT_NODE) { push(c.textContent); continue; }
      if (!(c instanceof Element)) continue;
      if (c.getAttribute("aria-hidden") === "true" || isControl(c) || c.matches("label") || (c.id && labelledBy.has(c.id))) continue;
      if (c.matches("img")) push(c.getAttribute("alt"));
      push(c.getAttribute("aria-label"));
      walk(c);
      if (c.shadowRoot) walk(c.shadowRoot);
    }
  };
  walk(el);
  if (el.shadowRoot) walk(el.shadowRoot);
  return { box: true, own: out.join(" ").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "") };
}

// The box takes the focus and keeps it (open-conversation round 2, review f2): focused, it is the page's active element,
// through open shadow roots. A page whose focus handler moves the focus elsewhere (a hidden field) gives false.
export function focusHeld(el: Element): boolean {
  (el as HTMLElement).focus();
  let active: Element | null = document.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active === el;
}

// A click dispatched on the node itself (open-conversation round 2, review f3 to f5): the event's target is that node, so
// nothing inside it is hit-tested or activated. (Playwright's locator.dispatchEvent does not reach aria refs.)
export function clickOnNode(el: Element): void {
  const init = { bubbles: true, cancelable: true, composed: true, view: window, button: 0 };
  el.dispatchEvent(new PointerEvent("pointerdown", { ...init, isPrimary: true, pointerType: "mouse" }));
  el.dispatchEvent(new MouseEvent("mousedown", { ...init, detail: 1 }));
  el.dispatchEvent(new PointerEvent("pointerup", { ...init, isPrimary: true, pointerType: "mouse" }));
  el.dispatchEvent(new MouseEvent("mouseup", { ...init, detail: 1 }));
  el.dispatchEvent(new MouseEvent("click", { ...init, detail: 1 }));
}

// connect-parity: what lies on top of the control at its centre (a chat bubble, a window over the page): the nearest
// window's name (its label, the element it is labelled by, or its first heading), else the top element's own label.
export function coveringName(el: Element): string {
  const r = el.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  if (!top || top === el || el.contains(top)) return "";
  const text = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  for (let n: Element | null = top; n; n = n.parentElement) {
    const role = n.getAttribute("role");
    if (role === "dialog" || role === "alertdialog" || n.tagName === "DIALOG" || n.getAttribute("aria-modal") === "true") {
      const by = n.getAttribute("aria-labelledby");
      return text(n.getAttribute("aria-label")) || text(by ? document.getElementById(by)?.textContent : "") || text(n.querySelector("h1, h2, h3")?.textContent) || "a window";
    }
  }
  return text(top.getAttribute("aria-label")) || text(top.textContent);
}

// Playwright's click that timed out because another element took the pointer at every try: it never pressed (its log
// has no "performing click action").
export function coveredOnly(error: unknown): boolean {
  const message = String((error as Error)?.message ?? error);
  return /intercepts pointer events/.test(message) && !/performing click action|click action done/.test(message);
}

// One read of the page: the page facts plus what the tree reader found.
export interface RawPage extends PageFacts {
  mainFound: boolean;
  identity?: string;                // the person's heading (equal to the title's name)
  dialogs: string[];
  dialogLines: string[][];          // the text lines inside each dialog, parallel to dialogs [live 1]
  lines: string[];
  cardLines: string[];
  cardText: string;
  recipientFields?: number;         // how many compose recipient fields the page has (aria.ts) [live test 3]
  capped: boolean;                  // the reader hit maxElements or maxLines; the read is incomplete
}

export interface DomFacts {
  tag: string;
  type?: string;
  isSubmit: boolean;
  formMethod?: string;              // explicit method attribute of the owning form, lower case, "" if absent
  formAction?: string;
  formOwner?: string;               // id or position of the owning form
  target?: string;                  // an anchor's or form's target (a new window when not _self)
  download: boolean;
  value?: string;                   // text boxes only
  multiline?: boolean;              // a textarea or a contenteditable: takes line breaks [multi-line message]
  textarea?: boolean;               // codex-gaps: a plain <textarea> (its whole value can be set at once, no keys pressed)
  secret?: boolean;                 // a password, a code or a payment field (card number, security code, expiry, IBAN)
}

// An element of a read: the tree's facts, plus the page's once they were read.
export interface ElementMeta extends AriaElement {
  dom?: DomFacts;
}

export function pageFacts(opts: FactOptions): PageFacts {
  // A sent message's lines: the same walker as in domFacts (see there), kept equal by a test. [multi-line message]
  const textLines = (root: Node, editorSpaces: boolean): string => {
    const out: string[] = [];
    let cur: string | null = null;
    const end = () => { if (cur !== null) { out.push(cur); cur = null; } };
    const walk = (n: Node): void => {
      if (n.nodeType === 3) {
        const parent = n.parentElement;
        const keep = !!parent && /^(pre|pre-wrap|pre-line|break-spaces)$/.test(getComputedStyle(parent).whiteSpace);
        const data = editorSpaces ? (n as Text).data.replace(/\u00a0/g, " ") : (n as Text).data;
        if (keep) {
          data.split("\n").forEach((t, i) => { if (i) { out.push(cur ?? ""); cur = null; } if (t) cur = (cur ?? "") + t; });
        } else {
          const t = data.replace(/[ \t\n\r\f]+/g, " ");
          const add = cur === null || cur === "" || cur.endsWith(" ") ? t.replace(/^ /, "") : t;
          if (add) cur = (cur ?? "") + add;
        }
        return;
      }
      if (n.nodeType !== 1) return;
      const e = n as Element;
      if (e.tagName === "BR") { out.push(cur ?? ""); cur = null; return; }
      const display = getComputedStyle(e).display;
      if (display === "none") return;
      const block = !display.startsWith("inline") && display !== "contents";
      if (block) { if (cur) out.push(cur); cur = ""; }
      e.childNodes.forEach(walk);
      if (block) end();
    };
    root.childNodes.forEach(walk);
    end();
    return out.join("\n");
  };
  const norm = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const visible = (el: Element) => {
    const anyEl = el as Element & { checkVisibility?: (o: object) => boolean };
    if (typeof anyEl.checkVisibility === "function" && !anyEl.checkVisibility({ checkVisibilityCSS: true })) return false;
    return el.getClientRects().length > 0;
  };
  // A link's lines of shown text, block by block, leaving out what is hidden from people and readers (aria-hidden, display
  // none: a badge's text); the first line with two letters or more is the name, else the whole text (review R3-07).
  const personName = (a: Element): string => {
    const lines: string[] = [];
    let cur = "";
    const walk = (n: Node): void => {
      if (n.nodeType === 3) { cur += (n as Text).data; return; }
      if (n.nodeType !== 1) return;
      const e = n as Element;
      if (e.getAttribute("aria-hidden") === "true") return;
      if (e.tagName === "BR") { lines.push(cur); cur = ""; return; }
      const display = getComputedStyle(e).display;
      if (display === "none") return;
      const block = !display.startsWith("inline") && display !== "contents";
      if (block) { lines.push(cur); cur = ""; }
      e.childNodes.forEach(walk);
      if (block) { lines.push(cur); cur = ""; }
    };
    a.childNodes.forEach(walk);
    lines.push(cur);
    return lines.map(norm).find((l) => (l.match(/\p{L}/gu) ?? []).length >= 2) ?? norm(a.textContent);
  };
  const scope = document.querySelector("main,[role=main]") ?? document.body;
  const recipientLinks = scope
    // The person's name only: live's link also holds their headline in a block under the name (drive-it-after-open round 3,
    // run_0f2688df8d1d420f), so the link's first line that holds a name, not all of it (personName).
    ? Array.from(scope.querySelectorAll(opts.recipientSelector)).filter(visible).map((a) => ({ name: personName(a), href: (a as HTMLAnchorElement).href }))
    : [];
  const bodies = scope ? Array.from(scope.querySelectorAll(opts.messageBodySelector)).filter(visible) : [];
  const messageBodies = bodies.map((p) => textLines(p, false).trim());
  const recipientName = norm(recipientLinks[0]?.name);
  // Who wrote each message: the nearest sender name in its list item, or the "--other" marker.
  let lastAuthor = "";
  const messages = bodies.map((p, i) => {
    const item = p.closest("li,[role=listitem]");
    const nameEl = item?.querySelector(opts.messageAuthorSelector);
    const author = nameEl ? norm(nameEl.textContent) : lastAuthor;
    lastAuthor = author;
    const incoming = !!item && (opts.incomingMarker ? item.matches(opts.incomingMarker) : false) || (!!author && !!recipientName && author === recipientName);
    return { text: messageBodies[i]!, author, incoming };
  });
  return {
    url: location.href,
    title: document.title,
    bodySample: norm(document.body?.innerText ?? "").slice(0, 4000),
    hasPasswordField: !!document.querySelector("input[type=password]"),
    visiblePasswordField: Array.from(document.querySelectorAll("input[type=password]")).some((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden"),
    hasSignInStep: Array.from(document.forms).some((form) => {
      const boxes = Array.from(form.querySelectorAll("input,textarea")).filter((e) => !["hidden", "submit", "button", "reset", "image", "checkbox", "radio", "file"].includes(((e as HTMLInputElement).type ?? "").toLowerCase()));
      if (boxes.length !== 1) return false;
      const box = boxes[0] as HTMLInputElement;
      const kind = `${box.type} ${box.autocomplete} ${box.name} ${box.id}`.toLowerCase();
      if (!/email|tel|phone|username|login|user/.test(kind)) return false;
      const buttons = Array.from(form.querySelectorAll("button,input[type=submit],[role=button]")).map((b) => norm((b as HTMLInputElement).value || b.textContent));
      return buttons.some((t) => /^(?:sign ?in|log ?in|continue|next|iniciar sesi[oó]n|continuar|siguiente|se connecter|continuer|anmelden|weiter|accedi|continua|inloggen|doorgaan|entrar)\b/i.test(t));
    }),
    visibleSignInStep: /\b(?:sign ?in|log ?in|iniciar sesi[oó]n|se connecter|connexion|anmelden|accedi|inloggen|entrar)\b/i
      .test(`${document.title} ${Array.from(document.querySelectorAll("h1, h2")).map((h) => h.textContent ?? "").join(" ")}`)
      || /(?:^|[/._-])(?:login|log-in|signin|sign-in|sign_in|auth|sso)(?:[/._?-]|$)/i.test(location.pathname)
      ? Array.from(document.forms).some((form) => {
      const shown = (e: Element) => {
        const r = e.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || getComputedStyle(e).visibility === "hidden") return false;
        for (let n: Element | null = e; n; n = n.parentElement) if (Number(getComputedStyle(n).opacity) < 0.1) return false;
        const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return !!top && (top === e || e.contains(top) || top.contains(e) || (e as HTMLInputElement).labels?.[0]?.contains(top) === true);
      };
      const boxes = Array.from(form.querySelectorAll("input,textarea")).filter((e) => !["hidden", "submit", "button", "reset", "image", "checkbox", "radio", "file"].includes(((e as HTMLInputElement).type ?? "").toLowerCase()));
      if (boxes.length !== 1 || !shown(boxes[0]!)) return false;
      const box = boxes[0] as HTMLInputElement;
      const kind = `${box.type} ${box.autocomplete} ${box.name} ${box.id}`.toLowerCase();
      if (!/email|tel|phone|username|login|user/.test(kind)) return false;
      const buttons = Array.from(form.querySelectorAll("button,input[type=submit],[role=button]")).filter(shown).map((b) => norm((b as HTMLInputElement).value || b.textContent));
      return buttons.some((t) => /^(?:sign ?in|log ?in|continue|next|iniciar sesi[oó]n|continuar|siguiente|se connecter|continuer|anmelden|weiter|accedi|continua|inloggen|doorgaan|entrar)\b/i.test(t));
    }) : false,
    ...(() => {
      const SCAN = /\bqr\b|\bscan|escane|scann|scansion/i;
      const SIGNS = /\b(?:sign ?in|log ?in|link|device|connect|iniciar sesi|vincula|dispositivo|conecta|se connecter|connexion|associer|appareil|anmeld|verkn|ger(?:ä|ae)t|accedi|collega|inloggen|koppel|apparaat|entrar)/i;
      const OTHER = /\binstead\b|\bphone number\b|\bwith (?:a |your )?(?:phone|number|code)\b|\b(?:another|other) way\b|en su lugar|en lugar de|n[uú]mero de tel[eé]fono|con (?:el |tu )?(?:n[uú]mero|c[oó]digo)|[aà] la place|num[eé]ro de t[eé]l[eé]phone|stattdessen|telefonnummer|invece|numero di telefono|in plaats daarvan|telefoonnummer|em vez disso|n[uú]mero de telefone/i;
      const label = (e: Element) => `${e.getAttribute("aria-label") ?? ""} ${e.getAttribute("alt") ?? ""} ${e.getAttribute("title") ?? ""} ${e.closest("[aria-label]")?.getAttribute("aria-label") ?? ""}`;
      const MEANS = /\b(?:phone|number|code|link|log ?in|sign ?in)\b|n[uú]mero|c[oó]digo|t[eé]l[eé]phone|telefon|vincula|associer|verkn/i;
      const RISKY = /\b(?:pay|buy|purchase|order|checkout|delete|remove|cancel|subscribe|download|install)\b|pagar|comprar|eliminar|borrar|payer|acheter|supprimer|kaufen|bezahlen|l[öo]schen/i;
      const square = (e: Element) => {
        const r = e.getBoundingClientRect();
        return r.width >= 120 && r.height >= 120 && Math.min(r.width, r.height) / Math.max(r.width, r.height) >= 0.85
          && visible(e) && getComputedStyle(e).visibility !== "hidden";
      };
      const heads = `${document.title} ${Array.from(document.querySelectorAll("h1, h2")).map((h) => h.textContent ?? "").join(" ")}`;
      const text = (document.body?.innerText ?? "").slice(0, 4000);
      const code = Array.from(document.querySelectorAll("canvas, img, svg, [role=img]")).filter((e) => !e.parentElement?.closest("svg")).some((e) => {
        if (!square(e)) return false;
        const own = label(e);
        const drawn = e.tagName === "CANVAS" || e.tagName.toLowerCase() === "svg";
        return (SCAN.test(own) || (drawn && SCAN.test(text))) && SIGNS.test(`${heads} ${own}`);
      });
      if (!code) return {};
      const other = Array.from(document.querySelectorAll("a[href], button, [role=button], [role=link]")).filter(visible)
        .map((e) => norm((e as HTMLElement).innerText || e.getAttribute("aria-label"))).find((t) => t.length >= 4 && t.length <= 80 && OTHER.test(t) && MEANS.test(t) && !RISKY.test(t));
      return other ? { deviceLinkCode: true, otherWay: other } : { deviceLinkCode: true };
    })(),
    recipientLinks,
    messageBodies,
    messages,
    focusable: (() => {
      const all = Array.from(document.querySelectorAll("[tabindex]")).filter((e) => (e as HTMLElement).tabIndex >= 0
        && !e.matches("a[href],button,input,select,textarea,summary,iframe"));
      return { count: all.length, texts: all.length > 300 ? [] : all.map((e) => (e.textContent ?? "").toLowerCase().replace(/\s+/g, "").slice(0, 2000)) };
    })(),
    ...(() => {
      const texts = Array.from(document.querySelectorAll("[role=status], [role=alert], [aria-live]:not([aria-live=off]), output"))
        .filter((e) => e.getClientRects().length > 0 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !e.closest("[aria-hidden=true]"))
        .map((e) => norm((e as HTMLElement).innerText)).filter(Boolean);
      return { live: texts.slice(0, 40).map((t) => t.slice(0, 2000)), liveCut: texts.length > 40 || texts.some((t) => t.length > 2000) };
    })(),
  };
}

export function domFacts(el: Element, o: { redact: boolean }): DomFacts {
  // The text's lines as the page shows them: a <br> and a new line in pre-like white space each end a line;
  // every block is its own line, an empty block included (review f2), and a block's last <br> (an editor's
  // placeholder) adds none. innerText does not do this (<p>a</p><p>b</p> reads "a\n\nb"). editorSpaces: an
  // editor writes typed spaces as no-break spaces, so a composer's read turns them into spaces; a sent
  // message's body keeps them (review f4). pageFacts has the same walker (functions run in the page cannot
  // share one); a test holds them equal. [multi-line message]
  const textLines = (root: Node, editorSpaces: boolean): string => {
    const out: string[] = [];
    let cur: string | null = null;
    const end = () => { if (cur !== null) { out.push(cur); cur = null; } };
    const walk = (n: Node): void => {
      if (n.nodeType === 3) {
        const parent = n.parentElement;
        const keep = !!parent && /^(pre|pre-wrap|pre-line|break-spaces)$/.test(getComputedStyle(parent).whiteSpace);
        const data = editorSpaces ? (n as Text).data.replace(/\u00a0/g, " ") : (n as Text).data;
        if (keep) {
          data.split("\n").forEach((t, i) => { if (i) { out.push(cur ?? ""); cur = null; } if (t) cur = (cur ?? "") + t; });
        } else {
          const t = data.replace(/[ \t\n\r\f]+/g, " ");
          const add = cur === null || cur === "" || cur.endsWith(" ") ? t.replace(/^ /, "") : t;
          if (add) cur = (cur ?? "") + add;
        }
        return;
      }
      if (n.nodeType !== 1) return;
      const e = n as Element;
      if (e.tagName === "BR") { out.push(cur ?? ""); cur = null; return; }
      const display = getComputedStyle(e).display;
      if (display === "none") return;
      const block = !display.startsWith("inline") && display !== "contents";
      if (block) { if (cur) out.push(cur); cur = ""; }
      e.childNodes.forEach(walk);
      if (block) end();
    };
    root.childNodes.forEach(walk);
    end();
    return out.join("\n");
  };
  const tag = el.tagName.toLowerCase();
  const input = el as HTMLInputElement;
  const type = tag === "input" ? (input.type || "text").toLowerCase() : tag === "button" ? (el.getAttribute("type") ?? "submit").toLowerCase() : undefined;
  const f = ((el as HTMLButtonElement).form ?? el.closest("form")) as HTMLFormElement | null;
  const facts: DomFacts = {
    tag,
    isSubmit: (tag === "button" && type === "submit" && !!f) || (tag === "input" && (type === "submit" || type === "image")),
    download: tag === "a" && el.hasAttribute("download"),
  };
  if (type) facts.type = type;
  if (f) {
    facts.formOwner = f.id ? `form#${f.id}` : `form[${Array.from(document.forms).indexOf(f)}]`;
    facts.formMethod = (f.getAttribute("method") ?? "").toLowerCase();
    facts.formAction = f.getAttribute("action") ?? "";
  }
  const target = el.getAttribute("target") ?? f?.getAttribute("target") ?? undefined;
  if (target) facts.target = target;
  const SENSITIVE_AUTOCOMPLETE = /(one-time-code|current-password|new-password|cc-)/i;
  // shopping lane (decision 32): a field for a password, a one-time code or a payment detail, by its type, autocomplete,
  // name, label (aria-labelledby too) or placeholder. The model never types into one, and its value is never shown.
  // The same words are in web-change.ts readForm (a test keeps them equal).
  const PAYMENT_NAME = /card.?(?:number|num|no\b|code|verification)|\bcc-?(?:num|number|csc|cvc|exp)|\bcvc\b|\bcvv\b|\bcsc\b|security.?code|expir|\biban\b|one.?time|\botp\b|\bpin\b|password|passcode|passwort|contrase[nñ]a|mot de passe|verification.?code|c[oó]digo de (?:verificaci[oó]n|seguridad)|codice di (?:verifica|sicurezza)|n[uú]mero de (?:la )?tarjeta|caducidad|kartennummer|num[ée]ro de carte/i;
  // action-first item B: a drop-down list too (a card's expiry month), now that type can choose its option.
  if (tag === "input" || tag === "textarea" || tag === "select" || (el as HTMLElement).isContentEditable) {
    const labelledBy = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    const named = [el.getAttribute("name"), el.id, el.getAttribute("aria-label"), el.getAttribute("placeholder"), (el as HTMLInputElement).labels?.[0]?.textContent, labelledBy].filter(Boolean).join(" ");
    facts.secret = type === "password" || SENSITIVE_AUTOCOMPLETE.test(el.getAttribute("autocomplete") ?? "") || PAYMENT_NAME.test(named);
  }
  const secret = o.redact || facts.secret === true;
  // Codex review of item B: on a page read with redaction (a sign-in page) a list's choice is hidden too (its value
  // comes from the tree, so the flag says it).
  if (tag === "select" && o.redact) facts.secret = true;
  if (tag === "input" &&!["submit", "button", "reset", "image", "checkbox", "radio", "file"].includes(type ?? "")) {
    facts.value = secret ? (input.value ? "[redacted]" : "") : input.value;
  } else if (tag === "textarea") {
    // A textarea or an editable area marked as a code, a password or a card number is a secret too (review f8).
    const v = (el as HTMLTextAreaElement).value;
    facts.value = secret ? (v ? "[redacted]" : "") : v;
  } else if ((el as HTMLElement).isContentEditable) {
    facts.value = secret ? "[redacted]" : textLines(el, true);
  }
  // A composer takes line breaks (entered with Shift+Enter); a single-line input never does.
  facts.multiline = tag === "textarea" || ((el as HTMLElement).isContentEditable && el.getAttribute("aria-multiline") !== "false");
  if (tag === "textarea") facts.textarea = true;
  return facts;
}
