// save-files F2: the document a tab shows now, as a PDF. Generic: no site is named; the page prints as it is, with what
// it already loaded (a page that only opens from the cell's address prints as the person sees it). Nothing is clicked,
// typed or reloaded. In order (integrator's live lesson, 2026-10-16: the whole tab gave 17 pages of a portal's header,
// nav and search, the document alone gave 4):
//   1. The site's own PDF: exactly one PDF link in the document part (or on the page, when there is no part) is fetched
//      as a read from the page itself, and kept when the answer really is a PDF within the size cap.
//   2. Else the document part alone: an open dialog or lightbox holding the document (text, or a large image or frame),
//      else the largest main or article holding most of the page's text. For the print only, every element beside the
//      part and its ancestors is hidden and the part's ancestors stop clipping it (a fixed, scrolling dialog prints
//      whole); the page's own stylesheets and print media stay. The marks are taken out again after.
//   3. Else the whole page, in print media.
// Chromium's own Page.printToPDF does the print (print media, A4 or Letter with margins, backgrounds). The work runs in
// an isolated world (the page's own scripts cannot change what it reads).
//   - Limits: SAVE_PDF_MAX_PAGES pages and SAVE_PDF_MAX_BYTES bytes; work over SAVE_PDF_TIMEOUT_MS is given up. A save
//     that fails says so in one line (SavePdfError.line), and nothing is saved.
import type { Page } from "playwright-core";

export const SAVE_PDF_MAX_PAGES = 100;
export const SAVE_PDF_MAX_BYTES = 20 * 1024 * 1024;
export const SAVE_PDF_TIMEOUT_MS = 30_000;
export type Paper = "A4" | "Letter";
export type SavedHow = "site_pdf" | "part" | "page";
// Inches, as printToPDF takes them.
const SIZES: Record<Paper, { paperWidth: number; paperHeight: number }> = { A4: { paperWidth: 8.27, paperHeight: 11.69 }, Letter: { paperWidth: 8.5, paperHeight: 11 } };
const MARGIN = 0.4;
const WORLD = "tallis-save-pdf";

export class SavePdfError extends Error {
  readonly code: "print_failed" | "timeout" | "too_big" | "too_long";
  readonly line: string;
  constructor(code: SavePdfError["code"], line: string) { super(line); this.code = code; this.line = line; }
}

// A CDP call on the tab's own session.
export type TabSend = (method: string, params?: Record<string, unknown>) => Promise<unknown>;
export interface SavePdfOptions { paper?: Paper; timeoutMs?: number; maxBytes?: number; maxPages?: number; beforeCapture?: () => Promise<void>; allowSitePdf?: boolean }
export interface SavedPdf { pdf: Buffer; pages: number; how: SavedHow }

// A PDF's page count, from its page objects.
export const pdfPageCount = (pdf: Buffer): number => (pdf.toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;

// Runs in the page's isolated world: finds the document part, marks it for print, and answers what it found. Marks are
// data-tallis-print attributes and one print-only style element; UNMARK takes them out.
const MARK = `(() => {
  const ATTR = "data-tallis-print";
  const textOf = (el) => (el.innerText || "").replace(/\\s+/g, " ").trim().length;
  const area = (el) => { const r = el.getBoundingClientRect(); return Math.max(0, r.width) * Math.max(0, r.height); };
  const shown = (el) => { const s = getComputedStyle(el); return area(el) > 0 && s.visibility !== "hidden" && s.display !== "none" && Number(s.opacity) > 0; };
  const view = innerWidth * innerHeight;
  const media = (el) => [...el.querySelectorAll("img, canvas, svg, embed, object, iframe, video")].some((m) => shown(m) && area(m) >= 0.25 * Math.max(1, area(el)));
  const holdsDocument = (el) => textOf(el) >= 200 || media(el);
  // Open dialogs and lightboxes (a fixed box over at least a fifth of the screen), shown and holding the document.
  const overlays = new Set(document.querySelectorAll("dialog[open], [role=dialog], [role=alertdialog], [aria-modal=true]"));
  let seen = 0;
  for (const el of document.body ? document.body.getElementsByTagName("*") : []) {
    if (++seen > 20000) break;
    if (getComputedStyle(el).position === "fixed" && area(el) >= 0.2 * view) overlays.add(el);
  }
  const open = [...overlays].filter((el) => shown(el) && holdsDocument(el));
  // The outermost: a dialog inside a lightbox counts once (the narrowing below finds it).
  const outer = open.filter((el) => !open.some((other) => other !== el && other.contains(el)));
  let part = outer.sort((a, b) => textOf(b) - textOf(a) || area(b) - area(a))[0] ?? null;
  if (!part) {
    const total = document.body ? textOf(document.body) : 0;
    const mains = [...document.querySelectorAll("main, [role=main], article")].filter(shown).sort((a, b) => textOf(b) - textOf(a));
    if (mains[0] && total > 0 && textOf(mains[0]) >= 0.4 * total && textOf(mains[0]) < total) part = mains[0];
  }
  // A wrapper (a backdrop, a frame) with one child holding nearly all of it gives way to that child.
  while (part) {
    const kids = [...part.children].filter(shown);
    const inner = kids.length === 1 ? kids[0] : null;
    if (!inner || textOf(inner) < 0.9 * textOf(part) || (media(part) && !media(inner))) break;
    part = inner;
  }
  // The site's own PDF: one PDF link in the part (or on the page without a part).
  const scope = part ?? document;
  const isPdf = (a) => { try { const u = new URL(a.href, location.href); if (!/^https?:$/.test(u.protocol)) return false; if (/\\.pdf$/i.test(u.pathname)) return true; } catch { return false; }
    return /\\bpdf\\b/i.test([a.textContent, a.getAttribute("aria-label"), a.getAttribute("title")].join(" ")); };
  const links = [...new Set([...scope.querySelectorAll("a[href]")].filter((a) => shown(a) && isPdf(a)).map((a) => new URL(a.href, location.href).href))];
  if (!part) return { part: false, pdfLink: links.length === 1 ? links[0] : null };
  part.setAttribute(ATTR, "part");
  for (let el = part; el && el !== document.documentElement; el = el.parentElement) {
    if (el !== part) el.setAttribute(ATTR, "path");
    for (const sibling of el.parentElement ? el.parentElement.children : []) {
      if (sibling !== el && !/^(SCRIPT|STYLE|LINK|META|TEMPLATE)$/.test(sibling.tagName)) sibling.setAttribute(ATTR, "hide");
    }
  }
  const style = document.createElement("style");
  style.setAttribute(ATTR, "style");
  style.textContent = "@media print {"
    + "[" + ATTR + "=hide]{display:none!important}"
    + "html,body{overflow:visible!important;height:auto!important;max-height:none!important}"
    + "[" + ATTR + "=path],[" + ATTR + "=part]{position:static!important;inset:auto!important;transform:none!important;overflow:visible!important;max-height:none!important;height:auto!important;margin:0!important;box-shadow:none!important}"
    + "[" + ATTR + "=path]{padding:0!important;border:0!important;background:none!important}"
    + "[" + ATTR + "]::backdrop{display:none!important}"
    + "}";
  (document.head || document.documentElement).appendChild(style);
  return { part: true, pdfLink: links.length === 1 ? links[0] : null };
})()`;
const UNMARK = `(() => { for (const el of document.querySelectorAll("[data-tallis-print]")) { if (el.getAttribute("data-tallis-print") === "style") el.remove(); else el.removeAttribute("data-tallis-print"); } return true; })()`;
// The site's own PDF, fetched as a read from the page (its own cookies); base64, or null when it is not a PDF, over the
// size cap (read in chunks and cut off there, whatever the answer's header says) or slower than `ms`.
const FETCH_PDF = (href: string, maxBytes: number, ms: number) => `(async () => {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ${ms});
  try {
    const response = await fetch(${JSON.stringify(href)}, { credentials: "include", redirect: "follow", signal: stop.signal });
    if (!response.ok || !response.body || Number(response.headers.get("content-length") || 0) > ${maxBytes}) { stop.abort(); return null; }
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > ${maxBytes}) { stop.abort(); return null; }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    if (String.fromCharCode(...bytes.slice(0, 5)) !== "%PDF-") return null;
    let text = "";
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  } catch { return null; } finally { clearTimeout(timer); }
})()`;

async function inWorld(send: TabSend, contextId: number, expression: string): Promise<unknown> {
  const answer = await send("Runtime.evaluate", { expression, contextId, returnByValue: true, awaitPromise: true }) as { result?: { value?: unknown }; exceptionDetails?: unknown } | null;
  if (!answer || answer.exceptionDetails) throw new Error("the page's script failed");
  return answer.result?.value;
}

// Saves the tab `send` talks to (see the head of this file). Throws SavePdfError.
export async function printTab(send: TabSend, { paper = "A4", timeoutMs = SAVE_PDF_TIMEOUT_MS, maxBytes = SAVE_PDF_MAX_BYTES, maxPages = SAVE_PDF_MAX_PAGES, beforeCapture, allowSitePdf = true }: SavePdfOptions = {}): Promise<SavedPdf> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const watchdog = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new SavePdfError("timeout", "The PDF could not be made: the page took too long.")), timeoutMs); });
  let contextId: number | null = null;
  let marked = false;
  // Set when the save is given up or over: work still on its way does nothing more (no marks, no print).
  let stopped = false;
  const goOn = () => { if (stopped) throw new Error("stopped"); };
  const work = (async (): Promise<{ data: string; how: SavedHow }> => {
    // The document part, when the page's main frame answers (a PDF viewer tab or a page without a body prints whole).
    let found = null as { part?: unknown; pdfLink?: unknown } | null;
    try {
      const tree = await send("Page.getFrameTree") as { frameTree?: { frame?: { id?: string } } };
      goOn();
      const frameId = tree?.frameTree?.frame?.id;
      if (frameId) {
        contextId = ((await send("Page.createIsolatedWorld", { frameId, worldName: WORLD, grantUniveralAccess: false })) as { executionContextId?: number }).executionContextId ?? null;
        goOn();
        if (contextId !== null) { found = await inWorld(send, contextId, MARK) as typeof found; marked = found?.part === true; }
      }
    } catch { if (stopped) throw new Error("stopped"); found = null; }
    goOn();
    if (allowSitePdf && contextId !== null && typeof found?.pdfLink === "string") {
      const data = await inWorld(send, contextId, FETCH_PDF(found.pdfLink, maxBytes, Math.max(1000, timeoutMs - 2000))).catch(() => null);
      goOn();
      if (typeof data === "string" && data) return { data, how: "site_pdf" };
    }
    // The page's own scripts are off for the print (Codex review: a page's beforeprint handler must not change what
    // is printed, navigate or send anything meanwhile), and on again right after.
    await send("Emulation.setScriptExecutionDisabled", { value: true }).catch(() => {});
    try {
      goOn();
      await beforeCapture?.();
      const printed = await send("Page.printToPDF", { ...SIZES[paper], marginTop: MARGIN, marginBottom: MARGIN, marginLeft: MARGIN, marginRight: MARGIN, printBackground: true }) as { data?: unknown } | null;
      await beforeCapture?.();
      if (typeof printed?.data !== "string" || !printed.data) throw new Error("no PDF");
      return { data: printed.data, how: marked ? "part" : "page" };
    } finally {
      await send("Emulation.setScriptExecutionDisabled", { value: false }).catch(() => {});
    }
  })();
  work.catch(() => {});
  let out: { data: string; how: SavedHow };
  try {
    out = await Promise.race([work, watchdog]);
  } catch (error) {
    if (error instanceof SavePdfError) throw error;
    throw new SavePdfError("print_failed", "The PDF could not be made.");
  } finally {
    stopped = true;
    clearTimeout(timer);
    // The marks come out whatever happened: once the work has ended (or after 2 s), and again when it ends later.
    const unmark = () => { if (contextId !== null) return inWorld(send, contextId, UNMARK).catch(() => {}); };
    const ended = work.then(() => {}, () => {});
    await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 2_000))]);
    await unmark();
    void ended.then(unmark);
  }
  const pdf = Buffer.from(out.data, "base64");
  if (pdf.length > maxBytes) throw new SavePdfError("too_big", `The PDF could not be made: it is over ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  const pages = pdfPageCount(pdf);
  if (out.how !== "site_pdf" && pages > maxPages) throw new SavePdfError("too_long", `The PDF could not be made: it has ${pages} pages, more than ${maxPages}.`);
  return { pdf, pages, how: out.how };
}

// The file's name: the page's title, else its site, else "Page"; always ending in .pdf. The file store makes it safe.
export function pdfName(title: string, url: string): string {
  let base = title.replace(/\s+/g, " ").trim().replace(/\.pdf$/i, "").slice(0, 100).trim();
  if (!base) { try { base = new URL(url).hostname.replace(/^www\./, ""); } catch { base = ""; } }
  return `${base || "Page"}.pdf`;
}

// The same for a Playwright page (the agent's tab): its own CDP session, closed after.
export async function savePagePdf(page: Page, options: SavePdfOptions = {}): Promise<SavedPdf & { name: string; url: string }> {
  // A fresh job tab is not the web page the customer asked to keep (PF1).
  if (!/^https?:\/\//.test(page.url())) throw new SavePdfError("print_failed", "Open a page in the browser, then ask me to save it.");
  const session = await page.context().newCDPSession(page);
  try {
    const saved = await printTab((method, params) => session.send(method as "Page.printToPDF", params), options);
    const url = page.url();
    const title = await page.title().catch(() => "");
    return { ...saved, name: pdfName(title, url), url };
  } finally {
    await session.detach().catch(() => {});
  }
}
