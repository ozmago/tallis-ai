// keep-going lane (item 3, 2026-10-11): read a page's repeated items as rows, as Codex did with a browser eval on a
// listing page (309 results over 3 pages). Neither Playwright MCP (browser_snapshot, browser_evaluate) nor
// agent-browser (snapshot, eval) has a list reader, so this is the eval, written once and generic: it knows no site.
// It runs inside the page and only reads the DOM: no click, no typing, no request. "Next page" is an href only (Jev
// next_page href_only 0.69); PageTools loads it like navigate (the gate, the site guard).

export interface ListRow {
  title: string;                // the item's heading, its main link's text, or its image's alt text
  link: string;                 // the item's main link, absolute
  price?: string;               // the first text that reads as a price
  details: string[];            // the item's other short texts (place, date, size...), at most DETAILS_MAX
}
export interface ListPageRead { rows: ListRow[]; next: string | null; shownRows?: number }

export const LIST_ROWS_MAX = 60;           // rows read from one page
export const LIST_PAGES_MAX = 5;           // pages one readList follows
export const DETAILS_MAX = 5;

// Runs in the page (page.evaluate): self-contained, no closure, no import. Plain DOM reads only.
export function readListInPage(arg: { maxRows: number; detailsMax: number }): ListPageRead {
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const abs = (href: string | null) => { try { const u = new URL(href ?? "", location.href); return /^https?:$/.test(u.protocol) ? u.href : ""; } catch { return ""; } };
  const shown = (el: Element) => {
    const st = getComputedStyle(el);
    let r = el.getBoundingClientRect();
    if (st.display === "contents") {
      const range = document.createRange(); range.selectNodeContents(el); r = range.getBoundingClientRect();
    }
    return r.width > 0 && r.height > 0 && st.visibility !== "hidden" && st.display !== "none";
  };
  const chrome = (el: Element) => !!el.closest("nav, header, footer, [role=navigation], [role=banner], [role=contentinfo], [aria-hidden=true]");
  // Items repeat one shape: the same tag and the same class names without digits (frameworks number their classes).
  const shape = (el: Element) => `${el.tagName}.${[...el.classList].filter((c) => !/\d/.test(c)).sort().join(".")}`;
  const PRICE = /(?:[€$£¥₹]|\b(?:EUR|USD|GBP|CHF|PLN|SEK|NOK|DKK)\b)\s?\d[\d.,\s]*\d|\d(?:[\d.,\s]*\d)?\s?(?:[€$£¥₹]|\b(?:EUR|USD|GBP|CHF|PLN|SEK|NOK|DKK|zł|kr)\b)/i;
  const OMIT = 'script, style, noscript, template, [aria-hidden=true], input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=searchbox], [role=combobox]';
  const piecesOf = (el: Element) => {
    const pieces: string[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      const p = n.parentElement;
      const t = clean(n.nodeValue);
      if (t && p && !p.closest(OMIT) && shown(p)) pieces.push(t);
    }
    return pieces;
  };
  const textOf = (el: Element) => piecesOf(el).join(" ");

  let best: { score: number; items: Element[] } | null = null;
  for (const parent of Array.from(document.querySelectorAll("body *"))) {
    if (parent.children.length < 3 || chrome(parent)) continue;
    const groups = new Map<string, Element[]>();
    for (const c of Array.from(parent.children)) { const k = shape(c); const g = groups.get(k); if (g) g.push(c); else groups.set(k, [c]); }
    for (const items of groups.values()) {
      if (items.length < 3) continue;
      const good = items.filter((i) => (i.matches("a[href]") || !!i.querySelector("a[href]")) && shown(i) && textOf(i).length > 2);
      if (good.length < 3) continue;
      const avg = good.reduce((n, i) => n + Math.min(textOf(i).length, 300), 0) / good.length;
      const priced = good.filter((i) => PRICE.test(textOf(i))).length / good.length;
      const pictured = good.filter((i) => !!i.querySelector("img, picture")).length / good.length;
      // Rich items beat link lists: many items, longer text, prices and pictures.
      const score = good.length * Math.min(avg, 200) * (1 + priced + pictured * 0.5);
      if (!best || score > best.score) best = { score, items: good };
    }
  }

  const rows: ListRow[] = [];
  for (const item of best?.items ?? []) {
    if (rows.length >= arg.maxRows) break;
    const links = (item.matches("a[href]") ? [item] : Array.from(item.querySelectorAll("a[href]")))
      .filter((a) => shown(a) && !a.closest(OMIT));
    const heading = Array.from(item.querySelectorAll("h1, h2, h3, h4, h5, h6, [role=heading]"))
      .find((h) => shown(h) && !h.closest(OMIT));
    const headingLink = heading?.closest("a[href]") ?? heading?.querySelector("a[href]");
    const main = links.map((a) => ({ a, t: clean(a.getAttribute("aria-label")) || textOf(a) || clean(a.getAttribute("title")) }))
      .sort((x, y) => Number(y.a === headingLink) - Number(x.a === headingLink) || y.t.length - x.t.length)[0];
    const link = main ? abs(main.a.getAttribute("href")) : "";
    if (!link) continue;
    const title = clean(heading ? textOf(heading) : "") || main!.t || clean(item.querySelector("img[alt]")?.getAttribute("alt"));
    // Its texts, one per text node that shows (inline pieces stay apart: a price, a place, a date).
    const pieces = piecesOf(item);
    const price = (pieces.map((l) => PRICE.exec(l)?.[0]).find(Boolean) ?? PRICE.exec(pieces.join(" "))?.[0])?.trim();
    const details = [...new Set(pieces.filter((l) => l !== title && (!price || !price.includes(l)) && l.length <= 80))].slice(0, arg.detailsMax);
    rows.push({ title: title.slice(0, 200), link, ...(price ? { price: price.slice(0, 40) } : {}), details });
  }

  // The next page, by an href only: rel=next, a link named "next" (or an arrow), or the number after the current page's.
  const here = location.href.split("#")[0];
  const usable = (href: string) => !!href && href.split("#")[0] !== here;
  let next: string | null = null;
  const rel = document.querySelector("a[rel~=next][href], link[rel~=next][href]");
  if (rel && usable(abs(rel.getAttribute("href")))) next = abs(rel.getAttribute("href"));
  const NEXT = /^(?:next|next page|siguiente|página siguiente|suivant|page suivante|weiter|nächste|nächste seite|avanti|successiva|próxima|seguinte|volgende|następna|›|»|→|>|>>)$/i;
  if (!next) {
    for (const a of Array.from(document.querySelectorAll("a[href]"))) {
      const name = clean(a.getAttribute("aria-label")) || textOf(a) || clean(a.getAttribute("title"));
      if ((NEXT.test(name) || /\bnext\b/i.test(clean(a.getAttribute("aria-label")))) && usable(abs(a.getAttribute("href")))) { next = abs(a.getAttribute("href")); break; }
    }
  }
  if (!next) {
    const current = Number.parseInt(textOf(document.querySelector("[aria-current=page]") ?? document.createElement("i")), 10);
    if (Number.isFinite(current)) {
      const a = Array.from(document.querySelectorAll("a[href]")).find((x) => textOf(x) === String(current + 1) && usable(abs(x.getAttribute("href"))));
      if (a) next = abs(a.getAttribute("href"));
    }
  }
  return { rows, next, shownRows: best?.items.length ?? 0 };
}

// The rows as the model reads them: one compact line each (title | price | details | link). Untrusted page text: the
// runner wraps the whole block in one untrusted-content envelope.
export function renderRows(pages: readonly { url: string; rows: readonly ListRow[] }[]): string {
  const out: string[] = [];
  pages.forEach((p, i) => {
    out.push(`page ${i + 1}: ${p.url} (${p.rows.length} rows)`);
    for (const r of p.rows) out.push(`- ${[r.title, r.price, ...r.details].filter(Boolean).join(" | ")} | ${r.link}`);
  });
  return out.join("\n");
}
