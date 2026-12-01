// Reading Playwright's accessibility snapshot (locator.ariaSnapshotJSON({ mode: "ai" }), the tree
// Playwright MCP shows). Pure: no page access. From one snapshot of the body it keeps the main content
// plus open dialogs and menus outside it, drops side landmarks and the sections the site names, and
// returns the elements (with Playwright's refs), the text lines, the dialogs and the facts the safety
// frame needs: the person's heading and their card. [round 3]

// One node of Playwright's JSON tree. Text next to elements comes as plain strings among the children.
export interface AriaNode {
  role: string;
  name?: string;
  ref?: string;
  text?: string;
  url?: string;
  level?: number;
  disabled?: boolean;
  checked?: boolean | "mixed";
  pressed?: boolean | "mixed";
  selected?: boolean;
  ariaHidden?: boolean;
  children?: (AriaNode | string)[];
}

export interface AriaElement {
  ariaRef: string;                  // Playwright's ref; act on page.locator(`aria-ref=${ariaRef}`)
  role: string;
  name: string;
  href?: string;                    // absolute
  disabled?: true;
  state?: string;                   // "checked", "not checked", "mixed", "pressed" [action-first item 2]; a list's choice [item B]
  options?: string[];               // a drop-down list's options, every one (its state shows the first 25) [action-first item B]
  landmark: string;                // "main>dialog:Add a note to your invitation?"
  inDialog: boolean;
  dialogIndex?: number;             // the innermost dialog it is in: its index in dialogs [live 1 review f2]
  textbox: boolean;
  inCard: boolean;                  // between the person's heading and the next level-2 heading
  recipientField?: number;          // the compose recipient field it is in (its index), if any [live test 3]
  inList?: boolean;                 // inside a list (for example a conversation's messages) [live test 3]
  focusBox?: true;                  // a focusable box with no role of its own (role "generic") [open-conversation]
  enterOpens?: true;                // a focusable box whose own text says to press return or enter [round 2]
}

export interface AriaRead {
  mainFound: boolean;
  elements: AriaElement[];
  lines: string[];
  dialogs: string[];
  dialogLines: string[][];          // the text lines inside each dialog, parallel to dialogs [live 1]
  identity?: string;                // the person's heading (it equals the page title's name)
  cardLines: string[];              // text of the card, the heading excluded
  // How many compose recipient fields the page has (their controls carry recipientField), and the text lines
  // each holds outside its controls (review r2: plain text there may name another recipient). [live test 3]
  recipientFields: number;
  recipientFieldText: number[];
  capped: boolean;
  // The nodes that would be focusable boxes if the page says so (read without `boxes`): Playwright's ref and their first
  // text pieces (for the page filter). [open-conversation]
  boxCandidates: { ref: string; texts: string[] }[];
}

export interface AriaReadOptions {
  url: string;                      // the page URL, to make hrefs absolute
  titleName?: string;               // the name the page title gives ("Jun Gong" from "Jun Gong | LinkedIn")
  excludeHeadings: RegExp;          // sections headed like this are cut (Featured, Activity, sidebars)
  maxElements: number;
  maxLines: number;
  // A compose page's recipient field: the node that directly holds the typeahead (a combobox, text box or
  // search box) named like this, or a node itself named like this. [live test 3, review f4]
  recipientArea?: RegExp;
  // The candidates the page says are boxes (facts.ts boxFacts: they take focus and hold no control the page shows), by
  // Playwright ref, each with its own text's key (textKey: its text without labels and controls). [round 3]
  boxes?: ReadonlyMap<string, string>;
  // action-first item A: how many elements of the page's menus to keep, first (SiteProfile.menuElements); none if unset.
  menuElements?: number;
}

// action-first item 2: a box, switch or radio says if it is on, and a toggle button if it is pressed (a model could
// not tell a setting's state). Playwright's flags; it leaves out checked when a box is off, so a box with no flag is
// "not checked". It leaves out pressed=false too, and a plain button has no flag either, so a toggle that is off shows
// nothing (Codex review: never "not pressed"). Any other control has none.
const CHECKABLE = new Set(["checkbox", "radio", "switch", "menuitemcheckbox", "menuitemradio"]);
function stateOf(node: AriaNode): string | undefined {
  if (CHECKABLE.has(node.role)) return node.checked === "mixed" ? "mixed" : node.checked === true ? "checked" : "not checked";
  if (node.role === "option" && node.selected === true) return "selected";       // action-first item B
  return node.pressed === "mixed" ? "mixed" : node.pressed === true ? "pressed" : undefined;
}

// action-first item B: a drop-down list (a combobox whose children are options, as Playwright gives a <select>) says
// what is chosen and what it offers, so a model can choose one with type. A list the page draws itself (no option
// children) has none. A list box's options are elements of their own (as before); a chosen one says "selected".
const LIST_OPTIONS_SHOWN = 25;
function listOf(node: AriaNode): { options: string[]; state: string } | undefined {
  if (node.role !== "combobox") return undefined;
  const items: AriaNode[] = [];
  const walk = (n: AriaNode) => { for (const c of nodes(n)) { if (c.role === "option") items.push(c); else if (c.role === "group") walk(c); } };
  walk(node);
  if (!items.length) return undefined;
  // Codex review: each option's whole text, to choose it; only the read clips it.
  const options = items.map((o) => norm(o.name ?? o.text));
  const chosen = items.flatMap((o, i) => (o.selected ? [clip(options[i]!, 120)] : []));
  const shown = options.slice(0, LIST_OPTIONS_SHOWN).map((o) => clip(o, 120)).join(" | ") + (options.length > LIST_OPTIONS_SHOWN ? ` | … ${options.length - LIST_OPTIONS_SHOWN} more` : "");
  return { options, state: chosen.length ? `${chosen.join(", ")} (options: ${shown})` : `nothing chosen (options: ${shown})` };
}

const INTERACTIVE = new Set(["link", "button", "textbox", "searchbox", "combobox", "checkbox", "radio", "switch", "tab",
  "menuitem", "menuitemcheckbox", "menuitemradio", "option", "slider", "spinbutton", "treeitem"]);
const TEXTBOX = new Set(["textbox", "searchbox"]);
// Controls whose accessible name may come from their content when Playwright gives none (live LinkedIn
// menu items: `menuitem` > `generic "Invite Henry Purchase to connect"` > `paragraph: Connect`). Never a
// field: a text box, search box, combo box, slider or spin button's content is a value. [live 2]
const NAMED_BY_CONTENT = new Set(["link", "button", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "option", "treeitem"]);
const VALUE_ROLES = new Set(["textbox", "searchbox", "combobox", "slider", "spinbutton"]);
function contentName(node: AriaNode): string {
  const text: string[] = [];
  let named = "";
  const walk = (n: AriaNode | string, depth: number): void => {
    if (named || depth > 4 || text.join(" ").length > 160) return;
    if (typeof n === "string") { text.push(n); return; }
    if (n.ariaHidden) return;                                   // hidden content can mirror a secret
    if (depth > 0 && INTERACTIVE.has(n.role)) return;           // a nested control is its own element
    if (VALUE_ROLES.has(n.role)) return;                        // never read a field's value
    if (depth > 0 && norm(n.name)) { named = norm(n.name); return; }
    if (n.text) text.push(n.text);
    for (const c of n.children ?? []) walk(c, depth + 1);
  };
  walk(node, 0);
  return named || norm(text.join(" "));
}

// A focusable box (open-conversation lane, real failure 2026-10-04, end code stuck): a live conversation list item is a
// `<div tabindex="0">` with no role, no href and no label, opened by a click or Enter. Playwright lists it as a plain
// generic, so it had no ref. Rule (agent-browser's cursor-interactive rule, its tabindex part only; Jev 0.82): a node of
// one of these roles with its own text that the page says is a box (facts.ts boxFacts, asked by snapshot.ts): it takes
// focus (tabindex >= 0), is no label and sits in none, and holds no control the page shows (a container's controls are
// the way in: review f1, Jev 1.0). A control the page does not show does not count (round 2, live 2026-10-05: a hidden
// selection checkbox in every conversation box; round 3: Playwright gives that checkbox no ref at all), with or without
// a ref. The box is opened by an event on its own node or by Enter, never by a hit test (tools.ts), so an inner control
// is never activated. Its name is its own text: a piece the page does not find in the box's text without its labels and
// controls (a hidden control's label, split or not: round 3 review f2) is left out. A focusable box inside another counts
// as a control of the outer one, so only the inner gets a ref (my call, Jev 0.24).
const BOX_ROLES = new Set(["generic", "listitem", "article", "group", "row", "cell", "gridcell"]);
const CELL_ROLES = new Set(["cell", "gridcell", "columnheader", "rowheader"]);
// A box's own text saying how to open it by keyboard (live: ". Press return to go to conversation details"): a piece of
// its own text that starts so, after at most one ". " (round 3 review f4). Enter then goes to the box itself (tools.ts).
const PRESS_ENTER = /^\s*(?:\.\s*)?press (?:return|enter) to\b/i;
// How a piece of text is compared with the box's own text: letters and digits only, lower case (facts.ts boxFacts gives
// the own text the same way).
export const textKey = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
// Its name, and its first text pieces (text nodes, never names: a name may not be in the page's text) for the page
// filter (snapshot.ts). `own`: the page's key of the box's own text (a second read); without it every piece counts.
function boxName(node: AriaNode, isBox: (n: AriaNode) => boolean, own?: string): { name: string; texts: string[]; enterOpens: boolean } {
  const none = { name: "", texts: [], enterOpens: false };
  const pieces: string[] = [];
  const texts: string[] = [];
  let nested = false;                                          // a box inside: only the inner one is a box
  let size = 0;
  const add = (s: string) => { if (size < 2000) { pieces.push(s); size += s.length; } };
  const walk = (n: AriaNode | string, depth: number, collect: boolean): void => {
    if (typeof n === "string") { if (texts.length < 5) texts.push(n); if (collect) add(n); return; }
    if (n.ariaHidden) return;                                   // hidden content can mirror a secret
    if (depth > 0 && isBox(n)) { nested = true; return; }
    if (depth > 0 && INTERACTIVE.has(n.role)) return;           // a control's name is never the box's (the page judges it)
    if (VALUE_ROLES.has(n.role)) return;                        // never read a field's value
    let inner = collect;
    if (depth > 0 && norm(n.name)) {                            // a heading or an image: its name is its text
      if (collect) add(n.name!);
      inner = false;
    } else if (n.text) {
      if (texts.length < 5) texts.push(n.text);
      if (collect) add(n.text);
    }
    for (const c of n.children ?? []) walk(c, depth + 1, inner);
  };
  walk(node, 0, true);
  if (nested) return none;
  const ownPieces = own === undefined ? pieces : pieces.filter((p) => { const k = textKey(p); return !k || own.includes(k); });
  // The name: its own text up to about 160 characters.
  const text: string[] = [];
  let kept = 0;
  for (const p of ownPieces) {
    if (kept >= 160) break;
    text.push(p); kept += p.length;
  }
  const name = norm(node.name) || norm(text.join(" "));
  return name ? { name, texts, enterOpens: own !== undefined && ownPieces.some((p) => PRESS_ENTER.test(p)) } : none;
}

// Side landmarks and frames are never read (sidebars, global navigation, footers, sensor and ad frames).
const DROPPED = new Set(["navigation", "complementary", "banner", "contentinfo", "iframe"]);
const EXTRA_ROOTS = new Set(["dialog", "alertdialog", "menu"]);
const IN_DIALOG_KEPT = new Set(["banner", "contentinfo"]);

const norm = (s: string | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// How a dialog appears in an element's landmark ("main>dialog:<name>").
export const dialogLandmarkName = (title: string) => clip(title, 60);

const nodes = (n: AriaNode): AriaNode[] => (n.children ?? []).filter((c): c is AriaNode => typeof c !== "string");

function firstHeading(node: AriaNode): string {
  for (const c of nodes(node)) {
    if (c.role === "heading") return norm(c.name ?? c.text);
    const h = firstHeading(c);
    if (h) return h;
  }
  return "";
}

// Playwright leaves out a dialog's name when a heading inside it gives it (aria-labelledby).
function dialogTitle(node: AriaNode): string {
  return norm(node.name) || firstHeading(node) || "dialog";
}

// True when a heading names the person the page title names: "Jun Gong" for "Jun Gong", and for a
// title that goes on with a headline ("Jun Gong - Staff Engineer").
export function headingIsTitle(heading: string, titleName: string | undefined): boolean {
  if (!titleName || !heading) return false;
  return heading === titleName || titleName.startsWith(`${heading} - `);
}

// True when a link points to the page itself: same origin and path, trailing slashes ignored.
function samePage(href: string | undefined, pageUrl: string): boolean {
  if (!href) return false;
  try {
    const a = new URL(href, pageUrl), b = new URL(pageUrl);
    const path = (u: URL) => decodeURIComponent(u.pathname).replace(/\/+$/, "").toLowerCase();
    return a.origin === b.origin && path(a) === path(b);
  } catch { return false; }
}

// action-first item A (the action eval: on a generic site the model saw only the site's title on its home page): the
// links of the page's menus (navigation areas, in main too) and of its header (banner), the header's search box, and
// the controls of a search area there, in page order, at most `cap`. Never a sidebar, a footer, a frame or a dialog. The
// rest of the read drops these areas as before (no element twice). Codex review: two look-alike links stay two (a
// merged pair would hide that a later step's fingerprint matches two nodes); a list there has its options.
const MENU_AREAS = new Set(["navigation", "banner"]);
const MENU_SKIPPED = new Set(["complementary", "contentinfo", "iframe", "dialog", "alertdialog"]);
function menuElements(tree: AriaNode[], cap: number, url: string): AriaElement[] {
  const out: AriaElement[] = [];
  const walk = (list: (AriaNode | string)[], path: string[], inSearch: boolean) => {
    for (const node of list) {
      if (out.length >= cap) return;
      if (typeof node === "string" || node.ariaHidden || MENU_SKIPPED.has(node.role)) continue;
      const area = MENU_AREAS.has(node.role);
      const here = area ? [...path, node.role] : path;
      if (path.length && node.ref && INTERACTIVE.has(node.role)) {
        const keep = node.role === "link" || node.role === "searchbox" || (inSearch && ["button", "textbox", "combobox"].includes(node.role));
        if (keep) {
          let href: string | undefined;
          if (node.role === "link" && node.url) { try { href = new URL(node.url, url).href; } catch { /* not a URL */ } }
          const name = clip(norm(node.name) || (NAMED_BY_CONTENT.has(node.role) ? contentName(node) : ""), 200);
          if (name || href) {
            const el: AriaElement = { ariaRef: node.ref, role: node.role, name, landmark: path.join(">"), inDialog: false, textbox: TEXTBOX.has(node.role), inCard: false };
            if (href) el.href = href;
            if (node.disabled) el.disabled = true;
            const list = listOf(node);
            if (list) { el.options = list.options; el.state = list.state; }
            out.push(el);
          }
        }
        continue;                                             // text inside a control is its name
      }
      walk(node.children ?? [], here, inSearch || (here.length > 0 && node.role === "search"));
    }
  };
  walk(tree, [], false);
  return out;
}

export function readAria(tree: AriaNode[], o: AriaReadOptions): AriaRead {
  // Roots: the first main landmark, plus dialogs and menus outside it. Without main, the whole page.
  let main: AriaNode | undefined;
  const extras: AriaNode[] = [];
  const find = (list: (AriaNode | string)[], inDropped: boolean) => {
    for (const n of list) {
      if (typeof n === "string" || n.ariaHidden) continue;
      if (n.role === "main") { main ??= n; continue; }        // main's own dialogs and menus are walked with it
      // A dialog anywhere; a menu unless it belongs to the global navigation or a sidebar.
      if (EXTRA_ROOTS.has(n.role) && (n.role !== "menu" || !inDropped)) { extras.push(n); continue; }
      find(nodes(n), inDropped || DROPPED.has(n.role));
    }
  };
  find(tree, false);
  const roots: AriaNode[] = main ? [main, ...extras] : [{ role: "document", children: tree }];

  const elements: AriaElement[] = o.menuElements ? menuElements(tree, Math.min(o.menuElements, o.maxElements), o.url) : [];
  const lines: string[] = [];
  const cardLines: string[] = [];
  const dialogs: string[] = [];
  const dialogLines: string[][] = [];
  let recipientFields = 0;
  const recipientFieldText: number[] = [];
  let area = -1;                                             // the recipient field being read, or -1
  let lists = 0;                                             // how many lists the node being read is in
  // The recording of 2026-09-25: a generic holds button "Remove <Name>" (the selected recipient), combobox
  // "Enter message recipients" (the typeahead) and a suggestions button; the label is a sibling text.
  const isField = (n: AriaNode): boolean => !!o.recipientArea && !INTERACTIVE.has(n.role)
    && (o.recipientArea.test(norm(n.name)) || nodes(n).some((c) => ["combobox", "textbox", "searchbox"].includes(c.role) && o.recipientArea!.test(norm(c.name))));
  let capped = false;
  const boxCandidates: { ref: string; texts: string[] }[] = [];
  const isBox = (n: AriaNode): boolean => !!o.boxes && !!n.ref && BOX_ROLES.has(n.role) && o.boxes.has(n.ref);
  let identity: string | undefined;
  let card: "before" | "in" | "after" = "before";
  let cut: number | undefined;                               // cutting until a heading of this level or higher

  const pushLine = (text: string, dlg: number) => {
    const line = norm(text);
    if (!line) return;
    if (dlg >= 0 && dialogLines[dlg]!.length < 200) dialogLines[dlg]!.push(clip(line, 500));
    if (area >= 0) recipientFieldText[area] = (recipientFieldText[area] ?? 0) + 1;
    if (card === "in") cardLines.push(clip(line, 500));
    if (lines.length >= o.maxLines) { capped = true; return; }
    if (lines[lines.length - 1] !== line) lines.push(clip(line, 500));
  };

  // dlg: the index of the innermost dialog this node is in, or -1.
  const visit = (node: AriaNode | string, path: string[], inDialog: boolean, isMainRoot: boolean, isRoot: boolean, dlg: number) => {
    if (typeof node === "string") { if (cut === undefined) pushLine(node, dlg); return; }
    if (node.ariaHidden) return;
    // connect-parity: a dialog's own header and footer (a chat bubble's Close, a window's buttons) are the dialog's, not
    // the page's banner or footer.
    if (!isRoot && DROPPED.has(node.role) && !(inDialog && IN_DIALOG_KEPT.has(node.role))) return;
    if (node.role === "heading") {
      const name = norm(node.name ?? node.text);
      const level = node.level ?? 2;
      const excluded = o.excludeHeadings.test(name);
      if (isMainRoot && card === "in" && level <= 2) card = "after";
      if (cut !== undefined && level <= cut && !excluded) cut = undefined;
      if (excluded) cut = cut === undefined ? level : Math.min(cut, level);
      if (cut === undefined && isMainRoot && card === "before" && level <= 2 && headingIsTitle(name, o.titleName)) {
        identity = name;
        card = "in";
        if (lines.length < o.maxLines) lines.push(clip(name, 500)); else capped = true;
      } else if (cut === undefined) pushLine(name, dlg);
      for (const c of nodes(node)) visit(c, path, inDialog, isMainRoot, false, dlg);   // its text is its name
      return;
    }
    if (cut !== undefined) {                                  // inside a cut section: only look for its end
      if (!INTERACTIVE.has(node.role)) for (const c of node.children ?? []) visit(c, path, inDialog, isMainRoot, false, dlg);
      return;
    }
    if (INTERACTIVE.has(node.role)) {
      // A verified profile's name heading sits inside a link (live 2026-09-26: link > generic > heading "Javi Fondevila" [level 2]).
      // Only a link, a heading under plain wrappers at most 3 deep,
      // only in main before the card, and only when it names the title's person: then it starts the card
      // exactly as a plain heading does. Nothing else inside the link is read. [founder test]
      // The link must point to this page's own profile (same origin and path), and sit outside any list and
      // dialog (review f1, f2: another same-named person's row, a post or a dialog linking back).
      if (node.role === "link" && isMainRoot && !inDialog && lists === 0 && card === "before" && cut === undefined
        && samePage(node.url, o.url)) {
        // The heading may sit under plain wrappers (live JSON: link > generic > heading); never inside another control.
        const findHeading = (n: AriaNode, depth: number): AriaNode | undefined => {
          for (const c of nodes(n)) {
            if (c.ariaHidden || INTERACTIVE.has(c.role)) continue;
            if (c.role === "heading") { if ((c.level ?? 2) <= 2) return c; continue; }
            if (depth < 3) { const f = findHeading(c, depth + 1); if (f) return f; }
          }
          return undefined;
        };
        const h = findHeading(node, 1);
        const name = h ? norm(h.name ?? h.text) : "";
        if (h && !o.excludeHeadings.test(name) && headingIsTitle(name, o.titleName)) {
          identity = name;
          card = "in";
          if (lines.length < o.maxLines) lines.push(clip(name, 500)); else capped = true;
        }
      }
      // Never read inside a control, with or without a ref: a text box's value is its text. [r3 review f1]
      if (!node.ref) return;
      if (elements.length >= o.maxElements) { capped = true; return; }
      const el: AriaElement = {
        ariaRef: node.ref,
        role: node.role,
        name: clip(norm(node.name) || (NAMED_BY_CONTENT.has(node.role) ? contentName(node) : ""), 200),
        landmark: path.join(">"),
        inDialog,
        textbox: TEXTBOX.has(node.role),
        inCard: isMainRoot && card === "in",
      };
      if (dlg >= 0) el.dialogIndex = dlg;
      if (area >= 0) el.recipientField = area;
      if (lists > 0) el.inList = true;
      if (node.role === "link" && node.url) { try { el.href = new URL(node.url, o.url).href; } catch { /* not a URL */ } }
      if (node.disabled) el.disabled = true;
      const state = stateOf(node);
      if (state) el.state = state;
      const list = listOf(node);
      if (list) { el.options = list.options; el.state = list.state; }
      elements.push(el);
      return;                                                 // text inside a control is its name
    }
    if (node.role === "text") { pushLine(node.text ?? "", dlg); return; }
    // A focusable box: its own element, then its content is read as usual (its lines, its nested controls).
    if (node.ref && BOX_ROLES.has(node.role)) {
      const { name, texts, enterOpens } = boxName(node, isBox, o.boxes?.get(node.ref));
      if (!name) { /* not a box */ }
      else if (!o.boxes) boxCandidates.push({ ref: node.ref, texts });
      else if (o.boxes.has(node.ref)) {
        if (elements.length >= o.maxElements) capped = true;
        else {
          const el: AriaElement = { ariaRef: node.ref, role: "generic", name: clip(name, 200), landmark: path.join(">"), inDialog, textbox: false, inCard: isMainRoot && card === "in", focusBox: true };
          if (dlg >= 0) el.dialogIndex = dlg;
          if (area >= 0) el.recipientField = area;
          if (lists > 0) el.inList = true;
          if (enterOpens) el.enterOpens = true;
          elements.push(el);
        }
      }
    }
    // page-walls lane (live test round 3, s07: an official warnings table read as its heading only): a table cell's text
    // is its name, with no text child. A row of cells is one line, its plain cells joined ("Coast | Yellow | 18:00"); a
    // cell that holds more (a link, a button) is read as usual. Every cell is still visited (Codex review: a focusable cell
    // keeps its box element and ref; a plain cell adds no line of its own: its text is its name).
    if (node.role === "row") {
      const cells = nodes(node);
      if (cells.length && cells.every((c) => CELL_ROLES.has(c.role))) {
        const plain = cells.filter((c) => !(c.children ?? []).length).map((c) => norm(c.name)).filter(Boolean);
        if (plain.length) pushLine(plain.join(" | "), dlg);
        for (const c of cells) visit(c, path, inDialog, isMainRoot, false, dlg);
        return;
      }
    }
    let next = path;
    let dialog = inDialog;
    let d = dlg;
    if (node.role === "main") next = [...path, "main"];
    else if (node.role === "dialog" || node.role === "alertdialog") {
      const title = dialogTitle(node);
      dialogs.push(title);
      dialogLines.push([]);
      d = dialogs.length - 1;
      next = [...path, `dialog:${dialogLandmarkName(title)}`];
      dialog = true;
    } else if (node.role === "form") next = [...path, "form"];
    else if (node.role === "menu") next = [...path, "menu"];
    else if (node.role === "region" && node.name) next = [...path, `region:${clip(norm(node.name), 40)}`];
    // A recipient field: its own lines, collected while its children are read (not nested fields).
    const outer = area;
    if (area < 0 && isField(node)) { area = recipientFields++; recipientFieldText[area] = 0; }
    if (node.text) pushLine(node.text, d);
    if (node.role === "list") lists++;
    for (const c of node.children ?? []) visit(c, next, dialog, isMainRoot, false, d);
    if (node.role === "list") lists--;
    area = outer;
  };

  roots.forEach((r, i) => {
    cut = undefined;
    visit(r, [], false, i === 0 && !!main, true, -1);
    if (i === 0 && card === "in") card = "after";
  });
  return { mainFound: !!main, elements, lines, dialogs, dialogLines, identity, cardLines, recipientFields, recipientFieldText, capped, boxCandidates };
}
