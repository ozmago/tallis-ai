import { personLookupEvidence, type PersonLookupEvidence } from "./person-lookup-evidence.ts";
import { profileCardName, compositeProfileLabel } from "./profile-card-name.ts";
// Page reads: identity, refs, the safety frame, on-disk artifacts, measured tokens, diffs. [F04, F12]
// Round 3: the page is read through Playwright's accessibility snapshot (aria.ts); refs the model sees
// are ours (unique in the run, invalid after a new generation) and map to Playwright's aria-ref.
import type { Locator, Page } from "playwright-core";
import type { ArtifactRef, DiffSnapshot, FullSnapshot, PageElement, ReadFailureCode, SafetyFrame, Snapshot } from "@tallis/contracts";
import { join } from "node:path";
import { profilePageUrl } from "./read-scope.ts";
import { readAria, type AriaElement, type AriaNode } from "./aria.ts";
import { interstitialInPage } from "./page-walls.ts";
import { boxFacts, domFacts, pageFacts, type DomFacts, type ElementMeta, type FactOptions, type PageFacts, type RawPage } from "./facts.ts";
import { cardProfileUrns, sameName, type SiteProfile } from "./site.ts";
import { PAGE_SOURCE_LIMITS, pageDataLines, pageDataOf, pageFactsLine, pageSourcesInPage, type PageData } from "./item-page.ts";
import { applyTextDelta, fitView, renderDiff, renderFull, renderHeader, textDelta } from "./render.ts";
import { findLines, scoreOf, wordMatchers } from "./find.ts";
import { DETAILS_MAX, LIST_ROWS_MAX, readListInPage, renderRows } from "./list-read.ts";
import { TOKENIZER, tokens } from "./tokens.ts";
import { hashObject, newId, nowIso, sha256, writeFileDurable, writeJsonDurable, readJson } from "./util.ts";

export class ReadFailure extends Error {
  readonly code: ReadFailureCode;
  // Our own page read ran out of time (the page answered late; nothing says it is stuck): the tools' capture reads it
  // again with a longer read (tools.ts capture). A page load that times out is not this. [gate flakes 2026-10-11]
  late?: true;
  constructor(code: ReadFailureCode, message: string) {
    super(message);
    this.code = code;
  }
}

export class DiffBaseError extends Error {}

export interface TargetConnection { canonicalUrl: string; name: string; state: 'pending' | 'connected' }

export interface Reading {
  personLookupEvidence?: PersonLookupEvidence;
  profileCandidates?: { name: string; url: string; headline: string; sourceLabel?: string; sourceText?: string }[];
  profileIdentity?: { name: string; canonicalUrl: string; headline?: string };
  targetConnection?: TargetConnection;
  raw: RawPage;
  elements: PageElement[];              // every element of the main content, with refs
  meta: Map<string, ElementMeta>;       // by our ref: the tree's facts and Playwright's ref
  lines: string[];
  safety: SafetyFrame;
  generation: number;
  artifact?: ArtifactRef;
  snapshotId?: string;
  composerSends?: string[];             // the Send controls paired with the composer (review r3)
  sendsAtOnce?: ReadonlySet<string>;    // act-connect: this person's Connect controls proven to send at once (tools.ts)
  pageData?: PageData;                 // an item page's own data, read with no request (item-pages lane; site jobs only)
}

// The full read kept on disk (the artifact). Verifiers load it; the model never sees it whole.
export interface StoredReading {
  targetConnection?: TargetConnection;
  snapshotId: string;
  capturedAt: string;
  generation: number;
  url: string;
  title: string;
  safety: SafetyFrame;
  elements: PageElement[];
  lines: string[];
  messageBodies: string[];
  messages: { text: string; author: string; incoming: boolean }[];
  capped: boolean;
  live?: string[];                      // the live regions' texts (facts.ts), for the web.other verifier [verifier-status]
  liveCut?: boolean;                    // ...and whether a region or a text was left out
}

export interface SnapshotBuilderOptions {
  site: SiteProfile;
  stateRoot: string;                    // tenant state root; artifact paths are relative to it
  runDir: string;                       // relative to stateRoot
  runId: string;                        // saved identity data counts only for this run id [URN review f4]
  maxTokens: number;
  onArtifact?: () => void;
}

const READ_LIMITS = { maxElements: 400, maxLines: 600 };
const PAGE_DATA_MS = 1500;                  // item-pages lane: the page's own data, read after the page (site jobs only)
export const READ_TIMEOUT_MS = 5000;
// Focusable boxes (aria.ts): at most this many candidates asked in the page per read, within this time. [open-conversation]
const MAX_BOX_CHECKS = 200;
const BOX_CHECK_MS = 2500;
const SEND = /^send$/i;

// The one normalisation of a typed or sent text (the composer's hash, outwardAction's comparison, the
// message verifier): line breaks as \n, trailing spaces and tabs of each line trimmed, the whole text's
// edges trimmed. Nothing else changes: a no-break space inside the text stays one (review f4; a composer's
// read turns an editor's no-break spaces into spaces itself, see facts.ts). [multi-line message]
export function composerHashInput(value: string | undefined): string {
  return (value ?? "").replace(/\r\n?/g, "\n").split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n").trim();
}

export class SnapshotBuilder {
  generation = 0;
  latest?: Reading;
  // How long one read may take (READ_TIMEOUT_MS). The tools' capture gives the read after a late one longer (retry.ts
  // readTimeoutFor): a page on a loaded machine answers late, it is not stuck. [gate flakes 2026-10-11]
  readTimeoutMs = READ_TIMEOUT_MS;
  lastView?: FullSnapshot;              // what the model was last given (materialized)
  shown?: Reading;                      // the read behind the last snapshot the model was given
  private navSeen = 0;
  private navAtLastRead = -1;
  private forceBump = false;
  private refMap = new Map<string, string>();
  private counter = 0;
  private lastUrl?: string;
  private lastIdentityKey?: string;
  private readonly page: Page;
  private readonly opts: SnapshotBuilderOptions;
  // The name each profile showed in this run (its heading equal to the title), by canonical URL. An
  // invite page's person counts only when its window names the same person. Kept in the run's state, so
  // a resumed run keeps it. [live 1 review f1] With it, the profile URNs of the person's own card: the
  // invite page has no card, and the live send names the person only by URN. [live 1, the URN fix]
  // Each record carries the run id and counts only for that run id: another run using the same folder
  // gets nothing, and a record without a run id (written before) counts for no run. [URN review f4]
  private readonly profileNames = new Map<string, string>();
  private readonly profileUrns = new Map<string, string[]>();
  // Off from the broker's claim to the record: no URN is collected on a read during a claim. [URN review f5]
  collectUrns = true;
  // item-pages lane: a site job's reads also read the page's own data (structured data, state objects, spec rows); an
  // item page's text then starts with it, and a full snapshot carries its main facts (pageFacts).
  readPageData = false;

  constructor(page: Page, opts: SnapshotBuilderOptions) {
    this.page = page;
    this.opts = opts;
    const saved = readJson<Record<string, { name?: unknown; urns?: unknown; runId?: unknown }>>(this.profileNamesPath()) ?? {};
    for (const [url, v] of Object.entries(saved)) {
      if (!v || typeof v !== "object" || v.runId !== opts.runId || typeof v.name !== "string") continue;
      this.profileNames.set(url, v.name);
      const urns = Array.isArray(v.urns) ? v.urns.filter((u): u is string => typeof u === "string") : [];
      if (urns.length) this.profileUrns.set(url, urns);
    }
    page.on("framenavigated", this.onNavigated);
  }

  private readonly onNavigated = (frame: import("playwright-core").Frame): void => { if (frame === this.page.mainFrame()) this.navSeen++; };
  // A builder used for one read only (point.ts) stops listening to the page.
  dispose(): void { this.page.off("framenavigated", this.onNavigated); }

  // Live view opened or closed: every ref is invalid from here on. [F06]
  bump(): void { this.generation += 1; this.refMap.clear(); this.forceBump = false; }

  async read(): Promise<Reading> {
    const url = this.page.url();
    let path = "/";
    try { path = new URL(url).pathname; } catch { /* about:blank */ }
    const site = this.opts.site;
    const factOpts: FactOptions = {
      recipientSelector: site.recipientSelector,
      messageBodySelector: site.messageBodySelector,
      messageAuthorSelector: site.messageAuthorSelector,
      incomingMarker: site.incomingMarker,
    };
    let facts: PageFacts;
    let tree: AriaNode[];
    let pageData: PageData | undefined;
    try {
      // One accessibility snapshot of the body (only the last snapshot's refs resolve), and the page's
      // own facts. A read never waits long: a page stuck in a navigation is a timeout, not a hang.
      let timer: NodeJS.Timeout | undefined;
      const reading = Promise.all([
        this.page.evaluate(pageFacts, factOpts),
        this.page.locator("body").ariaSnapshotJSON({ mode: "ai", timeout: this.readTimeoutMs }) as Promise<AriaNode[]>,
        this.page.evaluate(interstitialInPage),
      ]);
      reading.catch(() => {});
      let interstitial: boolean;
      [facts, tree, interstitial] = await Promise.race([
        reading,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ReadFailure("timeout", `the page did not answer a read within ${this.readTimeoutMs / 1000} s`)), this.readTimeoutMs); }),
      ]).finally(() => clearTimeout(timer));
      facts = { ...facts, interstitial };
    } catch (error) {
      const failure = asReadFailure(error);
      if (failure instanceof ReadFailure && failure.code === "timeout") failure.late = true;
      throw failure;
    }
    // item-pages lane: the page's own data, after the read and on a deadline of its own (Codex review 1: a slow one never
    // fails the page's read). The page gives strings only; they are parsed here (item-page.ts).
    if (this.readPageData) {
      let dataTimer: NodeJS.Timeout | undefined;
      const sources = await Promise.race([
        this.page.evaluate(pageSourcesInPage, PAGE_SOURCE_LIMITS).catch(() => undefined),
        new Promise<undefined>((resolve) => { dataTimer = setTimeout(() => resolve(undefined), PAGE_DATA_MS); }),
      ]).finally(() => clearTimeout(dataTimer));
      try { pageData = sources ? pageDataOf(sources) : undefined; } catch { pageData = undefined; }
    }
    const ariaOpts = { url: facts.url, titleName: site.titleName(facts.title), excludeHeadings: site.excludeHeadings, recipientArea: site.recipientArea, ...(site.menuElements ? { menuElements: site.menuElements } : {}), ...READ_LIMITS };
    const nodes = Array.isArray(tree) ? tree : [];
    let aria = readAria(nodes, ariaOpts);
    // Focusable boxes (aria.ts): only on a page with an element that takes focus by tabindex. A candidate whose text
    // pieces all have a start that is in no such element's text is not one; a candidate with no text piece is asked
    // anyway (review f3). Each other candidate is asked in the page (at most MAX_BOX_CHECKS, within BOX_CHECK_MS; more
    // marks the read capped: review f4), then the tree is read again with the ones that take focus. A page with none
    // reads as before. [open-conversation] Round 3: one page check per candidate (boxFacts) says whether it is a box (takes
    // focus, holds no shown control, ref or not) and gives its own text.
    let boxesCapped = false;
    if (facts.focusable?.count && aria.boxCandidates.length) {
      const texts = facts.focusable.texts;
      const key = (t: string) => t.toLowerCase().replace(/\s+/g, "").slice(0, 40);
      const inPage = (c: { texts: string[] }) => {
        const keys = c.texts.map(key).filter(Boolean);
        return !keys.length || keys.some((k) => texts.some((x) => x.includes(k)));
      };
      let asked = texts.length ? aria.boxCandidates.filter(inPage) : aria.boxCandidates;
      if (asked.length > MAX_BOX_CHECKS) { asked = asked.slice(0, MAX_BOX_CHECKS); boxesCapped = true; }
      const checked = asked.length ? await this.focusableBoxes(asked.map((c) => c.ref)) : { boxes: new Map<string, string>(), complete: true };
      if (!checked.complete) boxesCapped = true;
      if (checked.boxes.size) aria = readAria(nodes, { ...ariaOpts, boxes: checked.boxes });
    }
    if (aria.elements.length === 0 && aria.lines.length === 0) throw new ReadFailure("blank_page", `nothing to read at ${url}`);
    // Text box values come from the page itself, redacted on sign-in and security pages. [F04]
    const redact = site.sensitivePath.test(path);
    // Also read: each Send button (the composer is the one paired with it: review f5) and every control of a
    // compose recipient field (its typeahead must be empty: review f4).
    // action-first item B: a drop-down list, to know if it holds a payment detail (its choice is then not read).
    // ...and a number field (its value; a code typed as a number stays redacted by the same rules).
    const needsDom = (a: AriaElement) => a.textbox || (a.role === "button" && SEND.test(a.name)) || a.recipientField !== undefined || a.options !== undefined || a.role === "spinbutton";
    const doms = await Promise.all(aria.elements.map((a) => needsDom(a) ? this.domOf(a.ariaRef, redact) : Promise.resolve(undefined)));
    const raw: RawPage = {
      ...facts, mainFound: aria.mainFound, dialogs: aria.dialogs, dialogLines: aria.dialogLines, lines: aria.lines, cardLines: aria.cardLines,
      cardText: aria.cardLines.join(" "), recipientFields: aria.recipientFields, capped: aria.capped || boxesCapped,
    };
    if (aria.identity) raw.identity = aria.identity;

    const canonicalUrl = site.canonicalUrl(raw.url);
    let pageKind: SafetyFrame["pageKind"] = "other";
    try { pageKind = site.pageKind(new URL(raw.url), raw); } catch { /* keep other */ }
    let identity = site.identity(pageKind, raw, canonicalUrl);
    if (identity && pageKind === "profile") {
      if (site.invitePage(raw.url)) {
        // The window's name alone is not the vanityName's person: it must be the name that profile showed.
        const seen = this.profileNames.get(identity.canonicalUrl);
        if (!seen || !sameName(seen, identity.name)) identity = undefined;
      } else {
        // The profile's own read: keep its name, and its card's URN while none is kept yet (Jev
        // name_or_missing 0.91). A new name for the URL replaces its URNs. Read from the tree the read
        // already has (no page script), never during a claim. [URN review f3, f5]
        const renamed = this.profileNames.get(identity.canonicalUrl) !== identity.name;
        if (this.collectUrns && (renamed || !this.profileUrns.get(identity.canonicalUrl)?.length)) {
          const urns = cardProfileUrns(aria.elements);
          if (renamed || urns.length) {
            this.profileNames.set(identity.canonicalUrl, identity.name);
            if (urns.length) this.profileUrns.set(identity.canonicalUrl, urns); else this.profileUrns.delete(identity.canonicalUrl);
            this.saveProfiles();
          }
        }
      }
    }
    // The compose page (live test 3): its person is the one its URL writes to (profileUrn and recipient the
    // same id) when this run read that person's own profile (its card showed that URN) and the recipient
    // field's one selected recipient is exactly that profile's name. Anything else: no identity, and every
    // send is refused. [review f4]
    if (pageKind === "messaging") {
      const compose = site.composePage(raw.url);
      if (compose) identity = this.composeIdentity(compose.urn, aria.elements, doms, aria.recipientFields, aria.recipientFieldText[0] ?? 0, site.canonicalUrl);
    }
    const identityKey = identity ? `${identity.canonicalUrl}|${identity.name}` : "";
    if (this.navSeen !== this.navAtLastRead || canonicalUrl !== this.lastUrl || identityKey !== this.lastIdentityKey || this.forceBump) {
      this.generation += 1;
      this.refMap.clear();
      this.forceBump = false;
    }
    this.navAtLastRead = this.navSeen;
    this.lastUrl = canonicalUrl;
    this.lastIdentityKey = identityKey;

    const elements: PageElement[] = [];
    const meta = new Map<string, ElementMeta>();
    const keys = elementKeys(aria.elements);
    aria.elements.forEach((a, i) => {
      const { fingerprint, occurrence } = keys[i]!;
      const key = `${fingerprint}#${occurrence}`;
      let ref = this.refMap.get(key);
      if (!ref) { ref = `e${++this.counter}`; this.refMap.set(key, ref); }
      const el: PageElement = { ref, fingerprint, role: a.role, name: a.name };
      const dom = doms[i];
      if (dom?.value !== undefined) el.value = dom.value;
      // action-first items 2 and B: checked, pressed, a list's choice. A list's choice is never read on a sign-in or
      // security page, whatever its address (Codex review: a sign-in form at "/").
      else if (a.state && !dom?.secret && !(a.options && (pageKind === "sign_in" || pageKind === "checkpoint"))) el.value = a.state;
      if (a.href) el.href = a.href;
      if (a.disabled) el.disabled = true;
      elements.push(el);
      meta.set(ref, dom ? { ...a, dom } : { ...a });
    });

    const warning = pageKind === "checkpoint" || pageKind === "restriction" || pageKind === "sign_in" || pageKind === "rate_limit";
    let composer: SafetyFrame["activeComposer"];
    // A composer is a text box that takes several lines (a textarea or a contenteditable), never a search
    // box, a combo box (a compose page's recipient field) or a single-line input, on any page. [live test 3:
    // the compose page's "Search messages" came before "Write a message…"]
    // And it is the one such box paired with a Send control (the same form, or with neither in a form the same
    // dialog and landmark), not the first one: a decoy before it or in an unrelated dialog is never picked.
    // On a messaging page only outside dialogs (Jev main_only 0.9); elsewhere only in an open dialog (the
    // invitation's note). Two or none: no composer. [review f5]
    const textboxes = elements.filter((e) => e.role === "textbox" && meta.get(e.ref)?.textbox && meta.get(e.ref)?.dom?.multiline === true);
    const sends = elements.filter((e) => e.role === "button" && SEND.test(e.name));
    // Paired (review r3): the same dialog, both in one form or neither, and in the page their nearest common
    // container is not the page or main itself and holds exactly this one multi-line box and this one Send.
    const paired = async (c: PageElement, b: PageElement): Promise<boolean> => {
      const x = meta.get(c.ref)!, y = meta.get(b.ref)!;
      if (x.inDialog !== y.inDialog || x.dialogIndex !== y.dialogIndex) return false;
      if ((x.dom?.formOwner ?? "") !== (y.dom?.formOwner ?? "")) return false;
      return this.closePair(x.ariaRef, y.ariaRef);
    };
    const pool = pageKind === "messaging" ? textboxes.filter((e) => !meta.get(e.ref)?.inDialog)
      : raw.dialogs.length ? textboxes.filter((e) => meta.get(e.ref)?.inDialog) : [];
    const pairs: { c: PageElement; sends: string[] }[] = [];
    for (const c of pool) {
      const with_: string[] = [];
      for (const b of sends) if (await paired(c, b)) with_.push(b.ref);
      if (with_.length) pairs.push({ c, sends: with_ });
    }
    const pick = pairs.length === 1 ? pairs[0]!.c : undefined;
    if (pick) {
      composer = { ref: pick.ref, valueSha256: sha256(composerHashInput(pick.value)) };
      if (identity && (pageKind === "messaging" || raw.dialogs.length)) composer.recipient = identity.name;
    }
    const connectionState = site.connectionState(pageKind, raw, elements, meta, identity?.name);
    const frameBody: Omit<SafetyFrame, "sha256"> = {
      canonicalUrl,
      pageKind,
      dialogs: raw.dialogs,
      warning,
    };
    if (identity) frameBody.primaryIdentity = identity;
    if (composer) frameBody.activeComposer = composer;
    if (connectionState) frameBody.connectionState = connectionState;
    // The hash leaves out refs (they change with the generation) and anything that only ticks.
    const hashable = { ...frameBody, activeComposer: composer ? { recipient: composer.recipient, valueSha256: composer.valueSha256 } : undefined };
    const safety: SafetyFrame = { ...frameBody, sha256: hashObject(hashable) };

    // all-rows: linked cards can hide fields behind clipped accessible names. Reuse the
    // existing DOM list reader, only for ordinary site-job pages; never read a form's values.
    let rowLines: string[] = [];
    if (this.readPageData && !warning && !redact && pageKind === "other") {
      let rowTimer: NodeJS.Timeout | undefined;
      const list = await Promise.race([
        this.page.evaluate(readListInPage, { maxRows: LIST_ROWS_MAX, detailsMax: DETAILS_MAX }).catch(() => undefined),
        new Promise<undefined>((resolve) => { rowTimer = setTimeout(() => resolve(undefined), PAGE_DATA_MS); }),
      ]).finally(() => clearTimeout(rowTimer));
      if (list?.rows.length && list.rows.every((row) => row.price)) {
        rowLines = [`List rows: ${list.rows.length} rows read of ${list.shownRows ?? list.rows.length} shown in the loaded page; more may load on scroll.`,
          ...renderRows([{ url: raw.url, rows: list.rows }]).split("\n")];
      }
    }
    // Keep the ordinary read first: supplemental rows must not displace late qualifying
    // facts or turn profile/company directories into a lossy single-link row view.
    const dataLines = pageDataLines(pageData);
    const reading: Reading = { raw, elements, meta, lines: [...dataLines, ...raw.lines, ...rowLines], safety, generation: this.generation };
    // Use the same accessibility tree as the returned text; a later DOM read can name
    // a different revision and must never authorize this snapshot.
    const mains: AriaNode[] = [];
    const findMains = (nodes: (AriaNode | string)[]) => { for (const node of nodes) {
      if (typeof node === "string" || node.ariaHidden) continue;
      if (node.role === "main") mains.push(node); else findMains(node.children ?? []);
    } };
    findMains(nodes);
    if (mains.length === 1) {
      const names: { name: string; headline?: string }[] = [];
      const textOf = (node: AriaNode | string): string => typeof node === "string" ? node : node.ariaHidden ? "" : node.name || node.text || (node.children ?? []).map(textOf).join(" ");
      const plainTextOf = (node: AriaNode | string): string => typeof node === "string" ? node : node.ariaHidden ? "" : node.name ?? node.text ?? (node.children ?? []).map(plainTextOf).join(" ");
      const plain = (node: AriaNode | string): boolean => typeof node === "string" || !["link", "heading", "list", "article", "dialog"].includes(node.role) && (node.children ?? []).every(plain);
      const candidates: NonNullable<Reading["profileCandidates"]> = [];
      const profileLink = (value: string): string | undefined => {
        try { const parsed = new URL(value, raw.url), url = parsed.href; return profilePageUrl(url) || site.profileRoute?.(parsed) === true ? url : undefined; }
        catch { return undefined; } // A relative link on an opaque or malformed base is not a usable candidate.
      };
      const profileLinksIn = (node: AriaNode): AriaNode[] => {
        const links: AriaNode[] = [];
        const collect = (items: (AriaNode | string)[]) => { for (const item of items) { if (typeof item === "string" || item.ariaHidden || ["navigation", "dialog", "complementary"].includes(item.role)) continue; if (item.role === "link" && item.url && profileLink(item.url)) links.push(item); else collect(item.children ?? []); } };
        collect(node.children ?? []);
        return links;
      };
      const addRow = (node: AriaNode, link: AriaNode) => {
        const sourceLabel = link.name!, sourceText = textOf(node).slice(0, 4000);
        if (!compositeProfileLabel(sourceLabel)) {
          candidates.push({ name: sourceLabel, url: profileLink(link.url!)!, headline: plainTextOf(node).slice(0, 500) });
        } else {
          const person = profileCardName(sourceLabel, sourceText);
          if (person) candidates.push({ name: person.name, url: profileLink(link.url!)!,
            headline: person.headline || sourceText.replace(person.name, "").trim().slice(0, 500), sourceLabel, sourceText });
        }
      };
      // result-rows: a results page may list people as plain repeated blocks (paragraphs, divs, sections, grid cells)
      // rather than list items or articles. A block is a row only when it starts with its one profile link (a citation
      // inside prose is not a row) and at least two such blocks sit side by side; never inside an article, list item or
      // row (that element's own rule decides), nor in navigation, dialog or complementary areas (skipped below).
      const BLOCK_ROLES = new Set(["paragraph", "generic", "group", "region", "gridcell", "cell"]);
      const BLOCK_ROW_TEXT_MAX = 300;
      const firstContent = (node: AriaNode): AriaNode | string | undefined => {
        for (const item of node.children ?? []) {
          if (typeof item === "string") { if (item.trim()) return item; continue; }
          if (item.ariaHidden) continue;
          if (item.role === "link") return item;
          const inner = firstContent(item);
          if (inner !== undefined) return inner;
          if ((item.name ?? item.text ?? "").trim()) return item;
        }
        return undefined;
      };
      // Codex: a row set is repeated result markup, not any two link-first paragraphs. Each block is short like a result
      // line, holds no article/list item/row of its own (that element's rule counts it), and the set shares one shape
      // (role and child-role sequence) and names different profiles.
      const hasRowInside = (node: AriaNode): boolean => (node.children ?? []).some((c) => typeof c !== "string" && !c.ariaHidden && (["article", "listitem", "row"].includes(c.role) || hasRowInside(c)));
      const shapeOf = (node: AriaNode): string => `${node.role}(${(node.children ?? []).map((c) => typeof c === "string" ? (c.trim() ? "text" : "") : c.ariaHidden ? "" : shapeOf(c)).filter(Boolean).join(",")})`;
      const blockRows = (nodes: (AriaNode | string)[]) => {
        const blocks = nodes.flatMap((node) => {
          if (typeof node === "string" || node.ariaHidden || !BLOCK_ROLES.has(node.role) || hasRowInside(node)) return [];
          const links = profileLinksIn(node);
          return links.length === 1 && links[0]!.name && firstContent(node) === links[0] && textOf(node).length <= BLOCK_ROW_TEXT_MAX
            ? [{ node, link: links[0]!, shape: shapeOf(node), url: profileLink(links[0]!.url!)! }] : [];
        });
        const groups = new Map<string, typeof blocks>();
        for (const block of blocks) groups.set(block.shape, [...(groups.get(block.shape) ?? []), block]);
        for (const group of groups.values()) {
          if (group.length < 2 || new Set(group.map((b) => b.url)).size !== group.length) continue;
          for (const { node, link } of group) addRow(node, link);
        }
      };
      const rows = (nodes: (AriaNode | string)[], inRow = false) => {
        if (!inRow) blockRows(nodes);
        for (const node of nodes) {
          if (typeof node === "string" || node.ariaHidden || ["navigation", "dialog", "complementary"].includes(node.role)) continue;
          const row = ["article", "listitem", "row"].includes(node.role);
          if (row) {
            const links = profileLinksIn(node);
            if (links.length === 1 && links[0]!.name) addRow(node, links[0]!);
          }
          rows(node.children ?? [], inRow || row);
        }
      };
      rows(mains[0]!.children ?? []);
      // A profile is one row however many rules found it (Codex: a wrapper and its article).
      reading.profileCandidates = candidates.filter((row, i) => candidates.findIndex((other) => other.url === row.url) === i);
      const headings = (nodes: (AriaNode | string)[]) => { for (const [i, node] of nodes.entries()) {
        if (typeof node === "string" || node.ariaHidden || ["navigation", "dialog", "list", "complementary"].includes(node.role)) continue;
        if (node.role === "heading" && node.level === 1) { const name = (node.name ?? node.text ?? "").trim(); if (name) { const next = nodes[i + 1]; names.push({ name, ...(next && plain(next) ? { headline: textOf(next).slice(0, 500) } : {}) }); } }
        else headings(node.children ?? []);
      } };
      headings(mains[0]!.children ?? []);
      const identity = names.length === 1 && names[0]!.name.length <= 200 ? names[0] : undefined;
      const name = identity?.name;
      const at = name ? aria.lines.indexOf(name) : -1;
      if (name && at >= 0) reading.profileIdentity = { name, canonicalUrl: raw.url, headline: identity?.headline };
    }
    reading.personLookupEvidence = personLookupEvidence(nodes, raw.url, {
      capped: aria.capped || boxesCapped, warning: !!warning,
      profile: reading.safety.primaryIdentity || reading.profileIdentity,
    });
    if (pageData) reading.pageData = pageData;
    if (pick) reading.composerSends = pairs[0]!.sends;
    this.latest = reading;
    return reading;
  }

  // The compose page's person (see read()): the one profile this run read whose card showed this URN, when the
  // page has exactly one recipient field whose selected recipients (chips: a button "Remove <Name>" or an option)
  // are exactly one, that profile's name. The field may also hold only its empty typeahead (a combo box) and
  // the suggestions button; any other control there (my call: Jev no_identity 0.16) or text in the typeahead
  // gives none. The profile links between the field and the composer (the compose header), when there are any,
  // must all be that profile (Jev optional_must_match 0.96). [review f4]
  // Any text in the field outside its controls gives none too (review r2), and the chip must be the saved name in
  // its order, spaces and case aside, never its tokens reordered (review r4).
  private composeIdentity(urn: string, aria: AriaElement[], doms: (DomFacts | undefined)[], fields: number, fieldText: number, canonical: (url: string) => string): SafetyFrame["primaryIdentity"] {
    const profiles = [...this.profileUrns].filter(([, urns]) => urns.includes(urn)).map(([url]) => url);
    const saved = profiles.length === 1 ? this.profileNames.get(profiles[0]!) : undefined;
    if (!saved || fields !== 1 || fieldText !== 0) return undefined;
    const chips: string[] = [];
    let last = -1;
    for (const [i, a] of aria.entries()) {
      if (a.recipientField === undefined) continue;
      last = i;
      const removes = a.role === "button" ? a.name.match(/^remove (.+)$/i)?.[1] : undefined;
      if (removes) chips.push(removes);
      else if (a.role === "option") chips.push(a.name);
      else if (a.role === "combobox" || a.role === "textbox" || a.role === "searchbox") { if ((doms[i]?.value ?? "").trim()) return undefined; }
      else if (!(a.role === "button" && /^show suggested recipients\b/i.test(a.name))) return undefined;
    }
    const exact = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
    if (chips.length !== 1 || exact(saved) !== exact(chips[0]!)) return undefined;
    const memberId = urn.replace(/^urn:li:fsd_profile:/, "");
    const targetOrigin = new URL(profiles[0]!).origin;
    for (const a of aria.slice(last + 1)) {
      if (a.textbox || (a.role === "button" && SEND.test(a.name))) break;
      // An old conversation (a list of messages, each sender linked, the founder's own included; live
      // 2026-09-25) is not the header: links inside a list are skipped, by structure, never by name. [live test 3]
      if (a.inList) continue;
      if (a.role !== "link" || !a.href) continue;
      let u: URL | undefined;
      try { u = new URL(a.href); } catch { /* not a URL */ }
      if (!u || !/^\/in\//i.test(u.pathname)) continue;
      // The target's own link: its canonical URL, or /in/<member id> on the same site. [live test 3]
      const byId = u.origin === targetOrigin && u.pathname.replace(/\/+$/, "") === `/in/${memberId}`;
      if (canonical(a.href) !== profiles[0] && !byId) return undefined;
    }
    return { name: saved, canonicalUrl: profiles[0]! };
  }

  // In the page: the nearest element holding both a text box and a Send control is neither the document, its
  // body nor main, and holds exactly one multi-line text box (a textarea or a contenteditable root, not a search
  // box) and exactly one control named Send. [review r3]
  private async closePair(boxRef: string, sendRef: string): Promise<boolean> {
    try {
      const send = await this.page.locator(`aria-ref=${sendRef}`).elementHandle({ timeout: 1500 });
      if (!send) return false;
      return await this.page.locator(`aria-ref=${boxRef}`).evaluate((box, other) => {
        let lca: Element | null = box.parentElement;
        while (lca && !lca.contains(other as Node)) lca = lca.parentElement;
        if (!lca || lca === document.body || lca === document.documentElement || lca.matches("main,[role=main]")) return false;
        const multi = Array.from(lca.querySelectorAll("textarea,[contenteditable]")).filter((e) => {
          if (e.getAttribute("role") === "searchbox" || e.getAttribute("aria-multiline") === "false") return false;
          if (e.tagName === "TEXTAREA") return true;
          return (e as HTMLElement).isContentEditable && !(e.parentElement as HTMLElement | null)?.isContentEditable;
        });
        const name = (e: Element) => (e.getAttribute("aria-label") ?? e.textContent ?? "").replace(/\s+/g, " ").trim();
        const sends = Array.from(lca.querySelectorAll("button,[role=button],input[type=submit]")).filter((e) => /^send$/i.test(e instanceof HTMLInputElement ? e.value : name(e)));
        return multi.length === 1 && multi[0] === box && sends.length === 1 && sends[0] === other;
      }, send, { timeout: 1500 });
    } catch { return false; }
  }

  private profileNamesPath(): string { return join(this.opts.stateRoot, this.opts.runDir, "profile-names.json"); }

  private saveProfiles(): void {
    const out: Record<string, { name: string; urns: string[]; runId: string }> = {};
    for (const [url, name] of this.profileNames) out[url] = { name, urns: this.profileUrns.get(url) ?? [], runId: this.opts.runId };
    writeJsonDurable(this.profileNamesPath(), out);
  }

  // The profile URN the person's own card showed in this run (kept on disk), by canonical URL.
  savedUrns(canonicalUrl: string): string[] { return [...(this.profileUrns.get(canonicalUrl) ?? [])]; }

  // The element behind one of our refs in a read, through Playwright's aria-ref. It resolves only
  // against the last accessibility snapshot, and never to another element.
  locator(reading: Reading, ref: string): Locator | undefined {
    const m = reading.meta.get(ref);
    return m ? this.page.locator(`aria-ref=${m.ariaRef}`) : undefined;
  }

  // The page's facts about one element (form, target, value), read once per read and kept in meta.
  async dom(reading: Reading, ref: string): Promise<DomFacts | undefined> {
    const m = reading.meta.get(ref);
    if (!m) return undefined;
    m.dom ??= await this.domOf(m.ariaRef, this.opts.site.sensitivePath.test(safePath(reading.raw.url)));
    return m.dom;
  }

  // A text box's facts read through a locator now, never cached (type's read-back of the composer).
  async domAt(target: Locator): Promise<DomFacts> {
    try {
      return await target.evaluate(domFacts, { redact: false }, { timeout: 1500 });
    } catch (error) {
      const failure = asReadFailure(error);
      if (failure instanceof ReadFailure && failure.code === "timeout") throw new ReadFailure("element_gone", "the text box is no longer on the page");
      throw failure;
    }
  }

  // The candidates the page says are boxes (boxFacts), with their own text, through Playwright's aria-ref (only its own
  // locator reaches its refs). One that cannot be read in time is not a box; then the check is not complete.
  private async focusableBoxes(refs: string[]): Promise<{ boxes: Map<string, string>; complete: boolean }> {
    const got: ({ box: boolean; own: string } | null)[] = refs.map(() => null);
    let timer: NodeJS.Timeout | undefined;
    const done = Promise.all(refs.map((ref, i) => this.page.locator(`aria-ref=${ref}`).evaluate(boxFacts, undefined, { timeout: BOX_CHECK_MS })
      .then((v) => { got[i] = v; }, () => {})));
    await Promise.race([done, new Promise<void>((r) => { timer = setTimeout(r, BOX_CHECK_MS); })]).finally(() => clearTimeout(timer));
    const answered = [...got];                                  // later answers do not count
    const boxes = new Map<string, string>();
    answered.forEach((a, i) => { if (a?.box) boxes.set(refs[i]!, a.own); });
    return { boxes, complete: answered.every((a) => a !== null) };
  }

  private async domOf(ariaRef: string, redact: boolean): Promise<DomFacts> {
    try {
      return await this.page.locator(`aria-ref=${ariaRef}`).evaluate(domFacts, { redact }, { timeout: 1500 });
    } catch (error) {
      const failure = asReadFailure(error);
      if (failure instanceof ReadFailure && failure.code === "timeout") throw new ReadFailure("element_gone", `element ${ariaRef} is no longer on the page`);
      throw failure;
    }
  }

  // A fresh safety frame only (for retries and "did the page change?").
  async safetyHash(): Promise<string> {
    try {
      const r = await this.read();
      return r.safety.sha256;
    } catch {
      return sha256(`unreadable:${this.page.url()}`);
    }
  }

  // Set only by the claimed connect executor, never from model/page instructions.
  connectionTarget?: { canonicalUrl: string; name: string };
  private async connectionRow(expectedUrl: string): Promise<TargetConnection | undefined> {
    const target = this.connectionTarget;
    if (!target || new URL(this.page.url()).origin !== new URL(target.canonicalUrl).origin) return undefined;
    return this.page.evaluate(({ canonicalUrl, name, expectedUrl }) => {
      if (location.href !== expectedUrl || location.origin !== new URL(canonicalUrl).origin) return undefined;
      const norm = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
      const key = (s: string) => { const u = new URL(s, location.href); u.hash = ''; return u.href.replace(/\/$/, ''); };
      const wanted = key(canonicalUrl), prefix = new URL(canonicalUrl).pathname.replace(/[^/]+\/?$/, '');
      const rows = new Set<Element>();
      for (const a of document.querySelectorAll<HTMLAnchorElement>('a[href]')) if (key(a.href) === wanted && norm(a.innerText) === norm(name)) {
        const row = a.closest('li,article,[role=listitem],[role=row],[role=dialog],dialog');
        if (row && a.getBoundingClientRect().width) rows.add(row);
      }
      const found: ('pending' | 'connected')[] = [];
      for (const row of rows) {
        const profiles = new Set([...row.querySelectorAll<HTMLAnchorElement>('a[href]')].filter(a => new URL(a.href).origin === new URL(canonicalUrl).origin && new URL(a.href).pathname.startsWith(prefix)).map(a => key(a.href)));
        if (profiles.size !== 1 || !profiles.has(wanted)) continue;
        const states = new Set<'pending' | 'connected'>();
        for (const e of row.querySelectorAll<HTMLElement>('button,[role=button],[role=status]')) {
          if (!e.getBoundingClientRect().width) continue;
          const text = norm(e.getAttribute('aria-label') ?? e.innerText);
          if (/^(?:pending|invitation sent|withdraw invitation|cancel invitation)$/.test(text)) states.add('pending');
          if (/^connected$/.test(text)) states.add('connected');
        }
        if (states.size === 1) found.push([...states][0]!);
      }
      return found.length === 1 ? { canonicalUrl, name, state: found[0]! } : undefined;
    }, { ...target, expectedUrl }).catch(() => undefined);
  }

  private writeArtifact(snapshotId: string, reading: Reading, capturedAt: string): ArtifactRef {
    const rel = join(this.opts.runDir, "snapshots", `${snapshotId}.json`);
    const stored: StoredReading = {
      ...(reading.targetConnection ? { targetConnection: reading.targetConnection } : {}),
      snapshotId, capturedAt, generation: reading.generation, url: reading.raw.url, title: reading.raw.title,
      safety: reading.safety, elements: reading.elements, lines: reading.lines, messageBodies: reading.raw.messageBodies, messages: reading.raw.messages, capped: reading.raw.capped,
      ...(reading.raw.live ? { live: reading.raw.live } : {}), ...(reading.raw.liveCut ? { liveCut: true } : {}),
    };
    const body = JSON.stringify(stored);
    writeFileDurable(join(this.opts.stateRoot, rel), body);
    this.opts.onArtifact?.();
    return { id: snapshotId, path: rel, sha256: sha256(body), bytes: Buffer.byteLength(body) };
  }

  loadStored(artifact: ArtifactRef): StoredReading | null {
    return readJson<StoredReading>(join(this.opts.stateRoot, artifact.path));
  }

  // Build the snapshot for the model. "auto" returns a diff against the last view when that is
  // valid and smaller; a new URL, generation or identity always gives a full snapshot. `given`: a read
  // just taken (the latest), used instead of reading again. [round 4]
  async capture(mode: "full" | "auto" = "auto", cursor?: string, maxTokens = this.opts.maxTokens, given?: Reading, find?: string): Promise<Snapshot> {
    const reading = cursor ? this.latest : given && given === this.latest ? given : await this.read();
    if (!reading) throw new ReadFailure("element_gone", "no page read yet for the cursor");
    reading.targetConnection = await this.connectionRow(reading.raw.url);
    const snapshotId = newId("snap");
    const capturedAt = nowIso();
    const artifact = this.writeArtifact(snapshotId, reading, capturedAt);
    reading.snapshotId = snapshotId;
    reading.artifact = artifact;
    this.shown = reading;
    let startEl = 0, startLine = 0;
    if (cursor) {
      const m = cursor.match(/^g(\d+):(\d+):(\d+)$/);
      if (!m || Number(m[1]) !== reading.generation) throw new ReadFailure("element_gone", "cursor is from an older page; take a new snapshot");
      startEl = Number(m[2]); startLine = Number(m[3]);
    }
    const contentSha256 = hashObject({ e: reading.elements.map((e) => [e.fingerprint, e.value, e.disabled]), l: reading.lines });
    const base = {
      snapshotId, capturedAt, generation: reading.generation, url: reading.raw.url, title: reading.raw.title,
      contentSha256, artifact, tokenizer: TOKENIZER, maxTokens, safety: reading.safety,
    };
    const header = renderHeader({ ...base, mode: "full" });
    // codex-gap (item 2): a find shows only the lines and elements that hold the words (lines with one line of context),
    // with a note; it has no cursor and is never a diff base.
    if (find !== undefined) {
      const hit = findLines(reading.lines, find);
      const matchers = wordMatchers(hit.words);
      const els = reading.elements.filter((e) => scoreOf(`${e.name} ${e.value ?? ""}`, matchers) > 0);
      const lines = hit.keep.map((i) => reading.lines[i]!);
      const NARROW = " Not all of them fit: add a word to narrow the find.";
      const note = (more: boolean) => hit.matches || els.length
        ? `(found ${hit.matches} line(s) holding some of: ${hit.words.join(", ")}; only those are shown, with their neighbours.${more ? NARROW : ""} Call snapshot without find to read the page in order.)`
        : `(no line holds any of: ${hit.words.join(", ") || "(no words)"}. Call snapshot without find to read the page in order.)`;
      const fit = fitView(header, els, lines, reading.raw.url, maxTokens, note(true));
      const view: FullSnapshot = { ...base, mode: "full", tokens: fit.tokens, elements: els.slice(0, fit.elementsIncluded), text: [note(!fit.complete), ...lines.slice(0, fit.linesIncluded)].join("\n") };
      const facts = pageFactsLine(reading.pageData);
      if (facts) view.pageFacts = facts;
      view.tokens = tokens(renderFull(view));
      return view;
    }
    const els = reading.elements.slice(startEl);
    const lines = reading.lines.slice(startLine);
    const fit = fitView(header, els, lines, reading.raw.url, maxTokens, cursor ? `(continued from cursor ${cursor})` : undefined);
    const full: FullSnapshot = {
      ...base,
      mode: "full",
      tokens: fit.tokens,
      elements: els.slice(0, fit.elementsIncluded),
      text: lines.slice(0, fit.linesIncluded).join("\n"),
    };
    // item-pages lane: an item page's main facts, whatever part of the page this view shows.
    const facts = pageFactsLine(reading.pageData);
    if (facts) full.pageFacts = facts;
    if (!fit.complete) full.truncated = { reason: `over ${maxTokens} tokens`, cursor: `g${reading.generation}:${startEl + fit.elementsIncluded}:${startLine + fit.linesIncluded}` };

    const prev = this.lastView;
    if (mode === "auto" && !cursor && prev && prev.generation === full.generation && prev.safety.canonicalUrl === full.safety.canonicalUrl
      && (prev.safety.primaryIdentity?.canonicalUrl ?? "") === (full.safety.primaryIdentity?.canonicalUrl ?? "")
      && (prev.safety.primaryIdentity?.name ?? "") === (full.safety.primaryIdentity?.name ?? "") && !prev.truncated && !full.truncated) {
      const diff = diffSnapshots(prev, full);
      diff.tokens = tokens(renderDiff(diff));
      if (diff.tokens < full.tokens) {
        this.lastView = full;
        return diff;
      }
    }
    this.lastView = full;
    return full;
  }
}

// Each element's identity across reads: its fingerprint (role, name, href without the fragment, landmark) and how many
// elements before it in the read share that fingerprint. A ref is kept for the same key; point.ts names an element by it.
export function elementKeys(elements: readonly Pick<AriaElement, "role" | "name" | "href" | "landmark">[]): { fingerprint: string; occurrence: number }[] {
  const occurrences = new Map<string, number>();
  return elements.map((a) => {
    const fingerprint = hashObject({ role: a.role, name: a.name, href: a.href?.split("#")[0], landmark: a.landmark });
    const occurrence = occurrences.get(fingerprint) ?? 0;
    occurrences.set(fingerprint, occurrence + 1);
    return { fingerprint, occurrence };
  });
}

function safePath(url: string): string {
  try { return new URL(url).pathname; } catch { return "/"; }
}

function asReadFailure(error: unknown): Error {
  if (error instanceof ReadFailure) return error;
  const msg = String((error as Error).message ?? error);
  if (/timeout/i.test(msg)) return new ReadFailure("timeout", msg);
  if (/detached|Execution context was destroyed|navigat|Target closed/i.test(msg)) return new ReadFailure("detached", msg);
  if (/does not match any element/i.test(msg)) return new ReadFailure("blank_page", msg);   // a document with no body
  return error as Error;
}

export function diffSnapshots(base: FullSnapshot, next: FullSnapshot): DiffSnapshot {
  const before = new Map(base.elements.map((e) => [e.ref, e]));
  const after = new Map(next.elements.map((e) => [e.ref, e]));
  const added: PageElement[] = [];
  const changed: PageElement[] = [];
  const removed: string[] = [];
  for (const e of next.elements) {
    const old = before.get(e.ref);
    if (!old) added.push(e);
    else if (old.value !== e.value || old.disabled !== e.disabled || old.name !== e.name || old.href !== e.href) changed.push(e);
  }
  for (const e of base.elements) if (!after.has(e.ref)) removed.push(e.ref);
  const { elements: _e, text: _t, mode: _m, ...rest } = next;
  return {
    ...rest,
    mode: "diff",
    baseSnapshotId: base.snapshotId,
    added, changed, removed,
    textDelta: textDelta(base.text ? base.text.split("\n") : [], next.text ? next.text.split("\n") : []),
  };
}

// Rebuild the full view from its exact base. Any other base is refused. [F12]
export function applyDiff(base: FullSnapshot, diff: DiffSnapshot): FullSnapshot {
  if (diff.baseSnapshotId !== base.snapshotId) {
    throw new DiffBaseError(`diff ${diff.snapshotId} is based on ${diff.baseSnapshotId}, not ${base.snapshotId}`);
  }
  if (diff.generation !== base.generation) throw new DiffBaseError(`diff ${diff.snapshotId} crosses a generation`);
  const removed = new Set(diff.removed);
  const changed = new Map(diff.changed.map((e) => [e.ref, e]));
  const elements = base.elements.filter((e) => !removed.has(e.ref)).map((e) => changed.get(e.ref) ?? e).concat(diff.added);
  const text = applyTextDelta(base.text ? base.text.split("\n") : [], diff.textDelta).join("\n");
  const { added: _a, changed: _c, removed: _r, textDelta: _d, baseSnapshotId: _b, mode: _m, ...rest } = diff;
  return { ...rest, mode: "full", elements, text };
}
