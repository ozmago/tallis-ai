// item-pages lane (2026-10-12, live test round 4, s03: a shop's item pages read nearly blank): what an item page already
// holds, read with no new request. Its structured data (JSON-LD, meta tags, microdata), the state its scripts carry
// (inline JSON, and object literals assigned in inline scripts), and the spec rows it shows (two-cell table rows, dt/dd).
// Generic: no site is named here.
// Codex review 1: the page's live objects are never touched. The function that runs in the page (pageSourcesInPage) only
// copies strings out of the DOM, as facts.ts does; everything is parsed and walked here, in Node, as plain JSON, so no
// getter, Proxy trap or coercion of the page's runs. And only the item's own data counts: the JSON-LD product and the
// state object whose title is the page's (not a recommendation's), else none.

export interface PageSources {
  url: string;
  title: string;                    // document.title
  h1: string;
  ld: string[];                     // JSON-LD script texts
  json: string[];                   // inline application/json script texts
  inline: string[];                 // inline script texts (no src, a JavaScript type)
  meta: Record<string, string>;     // og:*, product:*, description
  micro: { scopes: number; prices: string[]; currency?: string };
  rows: [string, string][];         // shown two-cell rows and dt/dd pairs
}

export interface PageData {
  product: boolean;                 // the page shows one item (its JSON-LD product, og:type product, a price tag, its state)
  title?: string;
  price?: string;
  brand?: string;
  rating?: string;
  availability?: string;
  specs: [string, string][];        // name, value (structured data first, then the item's state, then the shown rows)
  description?: string;
  sources: string[];                // which kinds of data gave something: json-ld, meta, microdata, state, rows
}

export const PAGE_SOURCE_LIMITS = { scripts: 40, scriptMax: 2_000_000, totalMax: 6_000_000, rows: 300, cellMax: 300 };
const LITERAL_TRIES = 400;                  // literalsIn: matches tried per script
const LITERAL_SCAN = 30_000_000;            // ...and characters scanned for one page, all its scripts together
const LIMITS = { specs: 40, nameMax: 60, valueMax: 200, descMax: 600, nodes: 30000, depth: 16, literals: 60 };

// In the page: strings only, bounded. Never a page object's property other than the DOM's own.
export function pageSourcesInPage(limits: typeof PAGE_SOURCE_LIMITS): PageSources {
  let total = 0;
  const take = (t: string) => { if (t.length > limits.scriptMax || total + t.length > limits.totalMax) return false; total += t.length; return true; };
  const texts = (sel: string) => Array.from(document.querySelectorAll(sel)).slice(0, limits.scripts).map((s) => s.textContent ?? "").filter(take);
  const ld = texts('script[type="application/ld+json"]');
  const json = texts('script[type="application/json"], script[type="application/x-json"]');
  const inline = Array.from(document.querySelectorAll("script:not([src])"))
    .filter((s) => { const t = (s.getAttribute("type") ?? "").trim().toLowerCase(); return !t || t === "text/javascript" || t === "application/javascript" || t === "module"; })
    .slice(0, limits.scripts).map((s) => s.textContent ?? "").filter((t) => /[=:(]\s*[{[]/.test(t) && take(t));
  const meta: Record<string, string> = {};
  for (const m of Array.from(document.querySelectorAll("meta[property], meta[name]")).slice(0, 300)) {
    const k = (m.getAttribute("property") ?? m.getAttribute("name") ?? "").toLowerCase();
    if (/^(?:og:|product:|description$)/.test(k) && !(k in meta)) meta[k] = (m.getAttribute("content") ?? "").slice(0, 2000);
  }
  const cell = (el: Element | null | undefined) => ((el as HTMLElement | null)?.innerText ?? "").slice(0, limits.cellMax);
  const shown = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
  // Codex review 2: never a row of another item's card (inside a link, or a part named for other items).
  const OTHER = /recommend|related|similar|also|suggest|bundle|upsell|cross.?sell|carousel|sponsor|\bads?\b/i;
  const others = (el: Element) => {
    if (el.closest("a[href]")) return true;
    for (let n: Element | null = el, d = 0; n && d < 30; n = n.parentElement, d++) {
      if (OTHER.test(`${n.id} ${typeof n.className === "string" ? n.className : ""} ${n.getAttribute("aria-label") ?? ""}`)) return true;
    }
    return false;
  };
  const rows: [string, string][] = [];
  for (const tr of Array.from(document.querySelectorAll("tr")).slice(0, limits.rows)) {
    const cells = Array.from(tr.children).filter((c) => c.tagName === "TH" || c.tagName === "TD");
    if (cells.length === 2 && shown(tr) && !others(tr)) rows.push([cell(cells[0]), cell(cells[1])]);
  }
  for (const dt of Array.from(document.querySelectorAll("dt")).slice(0, limits.rows)) {
    const dd = dt.nextElementSibling;
    if (dd?.tagName === "DD" && shown(dt) && !others(dt)) rows.push([cell(dt), cell(dd)]);
  }
  const prices = Array.from(document.querySelectorAll('[itemprop="price"]')).slice(0, 5).map((e) => (e.getAttribute("content") ?? cell(e)).slice(0, 60));
  const currency = document.querySelector('[itemprop="priceCurrency"]')?.getAttribute("content") ?? undefined;
  return {
    url: location.href, title: document.title.slice(0, 300), h1: cell(document.querySelector("h1")).slice(0, 300), ld, json, inline, meta,
    micro: { scopes: document.querySelectorAll('[itemtype*="schema.org/Product" i], [itemtype*="schema.org/Offer" i]').length, prices, ...(currency ? { currency } : {}) },
    rows,
  };
}

// --------------------------------------------------------------------------------------------- in Node, plain JSON only
type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
type Obj = { [k: string]: Json };
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const clean = (s: unknown) => (typeof s === "string" || typeof s === "number" ? String(s) : "")
  .replace(/<[^>]{0,400}>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const URLISH = /^(?:https?:)?\/\/|^data:|^\/[\w-]+\/[\w./-]*$/i;
const PRODUCT_TYPE = /^(?:Product|ProductGroup|IndividualProduct|ProductModel|SomeProducts|Vehicle|Book|Offer|AggregateOffer)$/i;
const TITLE_KEY = /^(?:title|name|subject|productTitle|product_title|productName|product_name|itemTitle|item_title|displayName|display_name)$/i;
const NAME_KEY = /^(?:name|attrName|attr_name|attributeName|attribute_name|propertyName|property_name|specName|spec_name|label|key|title)$/i;
const VALUE_KEY = /^(?:value|values|attrValue|attr_value|attributeValue|attribute_value|propertyValue|property_value|specValue|spec_value|val|text|content|displayValue|display_value)$/i;
const DESC_KEY = /desc/i;

// Inside the item's state, parts that hold other items: named for them, or an object titled as another item that holds
// more data (a spec row, {name, value} with flat values, is not one). Codex review 2: each one alone, not only in lists.
const OTHER_ITEMS_KEY = /recommend|related|similar|also|suggest|bundle|upsell|cross.?sell|carousel|sponsor|^ads?$|others|more.?items|store.?items|accessor|variant|compatible/i;
function otherItem(v: Json, titles: string[]): boolean {
  if (!isObj(v)) return false;
  const t = Object.entries(v).find(([k, y]) => TITLE_KEY.test(k) && typeof y === "string");
  if (!t || sameItem(t[1] as string, titles)) return false;
  return Object.values(v).some((y) => isObj(y) || (Array.isArray(y) && y.some((z) => z !== null && typeof z === "object")));
}

// The page's titles to compare with: the h1, og:title and the document title, each whole and in the parts a title is
// decorated with (" | Shop", " - Shop"), normalised.
function titlesOf(raw: string[]): string[] {
  const out = new Set<string>();
  for (const r of raw) {
    if (!r) continue;
    out.add(norm(r));
    for (const part of r.split(/\s+[|\-–—:·•]\s+|\s*\|\s*/)) out.add(norm(part));
  }
  return [...out].filter((t) => t.length >= 4);
}

// Does `name` name the page's item? Equal to one of its titles, once normalised (Codex review 2: never a part of one, so
// "Chair cover" is not "Chair").
function sameItem(name: string, titles: string[]): boolean {
  const n = norm(name);
  return n.length >= 4 && titles.includes(n);
}

function parse(text: string): Json | undefined {
  try { return JSON.parse(text) as Json; } catch { return undefined; }
}

// Object and array literals an inline script assigns or passes (x = {...}, x: {...}, f({...})), cut out by matching
// brackets outside strings, kept when they parse as JSON. A script's text is never run.
export function literalsIn(script: string, max = LIMITS.literals, budget = { scan: LITERAL_SCAN }): Json[] {
  const out: Json[] = [];
  const re = /[=:(]\s*([{[])/g;
  let m: RegExpExecArray | null;
  // Bounded work: a script whose brackets never close (a regular expression holding a quote, a template) would otherwise
  // be scanned to its end once per match.
  let tries = 0;
  while ((m = re.exec(script)) && out.length < max && tries++ < LITERAL_TRIES && budget.scan > 0) {
    const start = m.index + m[0].length - 1;
    let depth = 0, end = -1, quote = "";
    for (let i = start; i < script.length && budget.scan-- > 0; i++) {
      const c = script[i]!;
      if (quote) { if (c === "\\") i++; else if (c === quote) quote = ""; continue; }
      if (c === '"' || c === "'" || c === "`") quote = c;
      else if (c === "{" || c === "[") depth++;
      else if (c === "}" || c === "]") { depth--; if (depth === 0) { end = i; break; } }
    }
    if (end < 0) continue;
    const text = script.slice(start, end + 1);
    if (text.length < 20) continue;
    const v = parse(text);
    if (v !== undefined && typeof v === "object" && v !== null) { out.push(v); re.lastIndex = end + 1; }
  }
  return out;
}

export function pageDataOf(src: PageSources): PageData {
  const out: PageData = { product: false, specs: [], sources: [] };
  const seen = new Set<string>();
  const source = (s: string) => { if (!out.sources.includes(s)) out.sources.push(s); };
  const addSpec = (name: unknown, value: unknown, from: string): void => {
    if (out.specs.length >= LIMITS.specs) return;
    const n = clean(name).replace(/[:：]\s*$/, "");
    const v = Array.isArray(value) ? value.filter((x) => typeof x === "string" || typeof x === "number").map(clean).join(", ") : clean(value);
    if (!n || !v || n.length > LIMITS.nameMax || v.length > LIMITS.valueMax || n.toLowerCase() === v.toLowerCase()) return;
    if (URLISH.test(v) || URLISH.test(n) || /^[\d\s.,:_-]+$/.test(n) || /^(?:true|false|null|undefined)$/i.test(v)) return;
    const key = n.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    out.specs.push([n, v]);
    source(from);
  };
  const setOnce = (k: "title" | "price" | "brand" | "rating" | "availability" | "description", v: unknown, from: string, max = 200) => {
    const s = clean(v);
    if (!s || out[k]) return;
    out[k] = s.length > max ? `${s.slice(0, max - 1)}…` : s;
    source(from);
  };
  const unit = (q: Json | undefined): string => isObj(q) ? clean(`${clean(q.value)} ${clean(q.unitText ?? q.unitCode)}`) : clean(q);
  const titles = titlesOf([src.h1, src.meta["og:title"] ?? "", src.title]);
  let pageUrl = "";
  try { const u = new URL(src.url); pageUrl = `${u.origin}${u.pathname}`; } catch { /* keep none */ }

  // 1. JSON-LD: the page's own product. Products inside a list (ItemList, related or similar items) are other items. With
  // several, the one whose name or address is the page's; with none of them, no product.
  const products: Obj[] = [];
  const collect = (v: Json | undefined, depth: number, inList: boolean) => {
    if (depth > 8 || !v || typeof v !== "object") return;
    if (Array.isArray(v)) { for (const x of v.slice(0, 100)) collect(x, depth + 1, inList); return; }
    const types = ([] as Json[]).concat(v["@type"] ?? []).map(String);
    const list = inList || types.some((t) => /ItemList|OfferCatalog|SearchResultsPage|CollectionPage/i.test(t));
    if (!list && types.some((t) => PRODUCT_TYPE.test(t))) products.push(v);
    for (const k of ["@graph", "mainEntity", "mainEntityOfPage", "itemListElement", "item"]) if (v[k] !== undefined) collect(v[k], depth + 1, list || k === "itemListElement");
  };
  for (const t of src.ld) collect(parse(t), 0, false);
  // Its address: "same", "other" (it names another page), or "none" (no address, or only a fragment of this one).
  const address = (p: Obj): "same" | "other" | "none" => {
    const url = (typeof p.url === "string" ? p.url : typeof p["@id"] === "string" ? p["@id"] : "").trim();
    if (!url || url.startsWith("#")) return "none";
    try { const u = new URL(url, src.url); return pageUrl && `${u.origin}${u.pathname}` === pageUrl ? "same" : "other"; } catch { return "none"; }
  };
  // Codex review 2: positive evidence. The product at this page's address, else the one named as the page; a lone product
  // outside any list counts unless its address names another page (pages often name their item a little differently).
  const named = (p: Obj) => typeof p.name === "string" && sameItem(p.name, titles);
  const main = products.find((p) => address(p) === "same") ?? products.find((p) => address(p) !== "other" && named(p))
    ?? (products.length === 1 && address(products[0]!) === "none" ? products[0] : undefined);
  if (main) {
    out.product = true;
    const types = ([] as Json[]).concat(main["@type"] ?? []).map(String).join(" ");
    setOnce("title", main.name, "json-ld");
    setOnce("brand", isObj(main.brand) ? main.brand.name : main.brand, "json-ld");
    const offers = ([] as Json[]).concat(main.offers ?? (/Offer/i.test(types) ? main : [])).filter(isObj);
    for (const of of offers.slice(0, 3)) {
      const spec = isObj(of.priceSpecification) ? of.priceSpecification : undefined;
      const amount = of.price ?? of.lowPrice ?? spec?.price;
      if (amount !== undefined) setOnce("price", `${clean(amount)}${of.highPrice ? ` to ${clean(of.highPrice)}` : ""} ${clean(of.priceCurrency ?? spec?.priceCurrency)}`, "json-ld");
      if (of.availability) setOnce("availability", clean(of.availability).replace(/^https?:\/\/schema\.org\//i, ""), "json-ld");
    }
    const r = isObj(main.aggregateRating) ? main.aggregateRating : undefined;
    if (r && r.ratingValue !== undefined) setOnce("rating", `${clean(r.ratingValue)}${r.bestRating ? ` of ${clean(r.bestRating)}` : ""}${r.reviewCount ?? r.ratingCount ? ` (${clean(r.reviewCount ?? r.ratingCount)} reviews)` : ""}`, "json-ld");
    for (const k of ["sku", "gtin", "gtin13", "gtin12", "gtin8", "mpn", "model", "material", "color", "size", "pattern", "weight", "width", "height", "depth", "audience", "countryOfOrigin", "category"]) {
      const v = main[k];
      if (v === undefined || v === null) continue;
      addSpec(k, isObj(v) ? v.name ?? v.suggestedMinAge ?? unit(v) : v, "json-ld");
    }
    for (const p of ([] as Json[]).concat(main.additionalProperty ?? []).slice(0, 60)) if (isObj(p)) addSpec(p.name ?? p.propertyID, p.value ?? unit(p), "json-ld");
    setOnce("description", main.description, "json-ld", LIMITS.descMax);
  }

  // 2. Meta tags and microdata (a microdata price only when the page has one: a list page has one per item).
  const meta = src.meta;
  if (/product/i.test(meta["og:type"] ?? "")) out.product = true;
  const metaPrice = meta["product:price:amount"] ?? meta["og:price:amount"];
  if (metaPrice) { out.product = true; setOnce("price", `${metaPrice} ${meta["product:price:currency"] ?? meta["og:price:currency"] ?? ""}`, "meta"); }
  setOnce("brand", meta["product:brand"] ?? meta["og:brand"], "meta");
  setOnce("availability", meta["product:availability"] ?? meta["og:availability"], "meta");
  // Codex review 2: one product scope (or none) and one price on the page, else the price may be another item's.
  if (src.micro.scopes <= 1 && src.micro.prices.length === 1) {
    out.product = true;
    setOnce("price", `${src.micro.prices[0]} ${src.micro.currency ?? ""}`, "microdata");
  } else if (src.micro.scopes === 1) out.product = true;

  // 3. The item's state: in inline JSON and object literals of inline scripts, the object (shallowest first) whose title
  // is the page's; its spec rows and description, nothing from elsewhere in the state (a recommendation's rows).
  const roots: Json[] = [];
  for (const t of src.json) { const v = parse(t); if (v !== undefined) roots.push(v); }
  const budget = { scan: LITERAL_SCAN };
  for (const t of src.inline) roots.push(...literalsIn(t, LIMITS.literals, budget));
  let item: Obj | undefined;
  let nodes = 0;
  const queue: [Json, number][] = roots.map((r) => [r, 0]);
  for (let qi = 0; qi < queue.length && nodes < LIMITS.nodes && !item; qi++) {
    const [v, depth] = queue[qi]!;
    if (!v || typeof v !== "object" || depth > LIMITS.depth) continue;
    nodes++;
    if (Array.isArray(v)) { for (const x of v.slice(0, 200)) queue.push([x, depth + 1]); continue; }
    if (Object.entries(v).some(([k, x]) => TITLE_KEY.test(k) && typeof x === "string" && sameItem(x, titles))
      && Object.values(v).some((x) => x !== null && typeof x === "object")) { item = v; break; }
    for (const x of Object.values(v).slice(0, 200)) if (x && typeof x === "object") queue.push([x, depth + 1]);
  }
  if (item) {
    out.product = true;
    let desc = "";
    const stack: [Json, number][] = [[item, 0]];
    let walked = 0;
    while (stack.length && walked < LIMITS.nodes) {
      const [v, depth] = stack.pop()!;
      if (!v || typeof v !== "object" || depth > LIMITS.depth || (v !== item && otherItem(v, titles))) continue;
      walked++;
      if (Array.isArray(v)) { for (let i = Math.min(v.length, 200) - 1; i >= 0; i--) stack.push([v[i]!, depth + 1]); continue; }
      const entries = Object.entries(v).slice(0, 200);
      const nameE = entries.find(([k, x]) => NAME_KEY.test(k) && (typeof x === "string" || typeof x === "number"));
      const valueE = entries.find(([k, x]) => VALUE_KEY.test(k) && (typeof x === "string" || typeof x === "number" || (Array.isArray(x) && x.length > 0 && x.length <= 20 && x.every((y) => typeof y === "string" || typeof y === "number"))));
      if (nameE && valueE && nameE[0] !== valueE[0] && v !== item) addSpec(nameE[1], valueE[1], "state");
      for (const [k, x] of entries) {
        if (typeof x === "string" && DESC_KEY.test(k) && x.length >= 40 && x.length > desc.length && !URLISH.test(x)) desc = x.slice(0, 20000);
        else if (x && typeof x === "object" && !OTHER_ITEMS_KEY.test(k)) stack.push([x, depth + 1]);
      }
    }
    if (desc) setOnce("description", desc, "state", LIMITS.descMax);
  }

  // 4. The spec rows the page shows, and the meta description and title last.
  if (out.product) for (const [n, v] of src.rows.slice(0, 300)) addSpec(n, v, "rows");
  setOnce("description", meta["og:description"] ?? meta.description, "meta", LIMITS.descMax);
  setOnce("title", meta["og:title"], "meta");
  if (!out.title && src.h1) setOnce("title", src.h1, "rows");
  return out;
}

// The lines a site job's snapshot text starts with when the page shows an item: its own data, quoted as page data.
export function pageDataLines(d: PageData | undefined): string[] {
  if (!d || !d.product) return [];
  const lines: string[] = [];
  for (const [k, v] of [["title", d.title], ["price", d.price], ["brand", d.brand], ["rating", d.rating], ["availability", d.availability]] as const) {
    if (v) lines.push(`${k}: ${v}`);
  }
  for (const [n, v] of d.specs) lines.push(`${n}: ${v}`);
  if (d.description) lines.push(`description: ${d.description}`);
  if (!lines.length) return [];
  return [`page data (this item page's own structured data and spec rows, ${d.sources.join(", ")}):`, ...lines, "(end of page data)"];
}

// Whether a page may hold more than it drew yet: it says it shows one item (in short: JSON-LD naming a product type, an
// og:type product, a price tag), or it reads thin; and it is taller than the window, so blocks below may draw only when
// scrolled to. DOM strings only.
export interface ItemLook { product: boolean; thin: boolean; tall: boolean }
export function itemLookInPage(): ItemLook {
  const meta = (n: string) => (document.querySelector(`meta[property="${n}"], meta[name="${n}"]`) as HTMLMetaElement | null)?.content ?? "";
  const ld = Array.from(document.querySelectorAll('script[type="application/ld+json"]')).some((s) => /"@type"\s*:\s*\[?\s*"(?:Product|ProductGroup|IndividualProduct|ProductModel|Offer|AggregateOffer)"/i.test((s.textContent ?? "").slice(0, 200000)));
  const product = ld || /product/i.test(meta("og:type")) || !!meta("product:price:amount") || !!meta("og:price:amount")
    || document.querySelectorAll('[itemprop="price"]').length === 1;
  const text = (document.body?.innerText ?? "").replace(/\s+/g, " ").trim().length;
  return { product, thin: text < 1500, tall: document.documentElement.scrollHeight > window.innerHeight * 1.5 };
}

export const PAGE_FACTS_MAX = 600;

// The page's main facts in one line, at most PAGE_FACTS_MAX characters (FullSnapshot.pageFacts): title, price, brand,
// rating, then as many spec rows as fit. Undefined when the page shows no item.
export function pageFactsLine(d: PageData | undefined): string | undefined {
  if (!d || !d.product) return undefined;
  const parts: string[] = [];
  for (const [k, v] of [["title", d.title], ["price", d.price], ["brand", d.brand], ["rating", d.rating]] as const) if (v) parts.push(`${k}: ${v}`);
  for (const [n, v] of d.specs) parts.push(`${n}: ${v}`);
  let line = "";
  for (const p of parts) {
    const next = line ? `${line}; ${p}` : p;
    if (next.length > PAGE_FACTS_MAX) {
      if (!line) line = `${p.slice(0, PAGE_FACTS_MAX - 1)}…`;
      break;
    }
    line = next;
  }
  return line || undefined;
}
