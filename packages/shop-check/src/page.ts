// What one page says, read from its HTML only (no scripts run): its links, whether it sells something, whether it
// shows a price, and the ways it gives to reach the business. Signals are generic: structured data first (schema.org,
// Open Graph, microdata), then a few common words in the languages the app speaks.
import { parseHTML } from "linkedom";

export interface PageFacts {
  title: string;
  links: { url: string; text: string }[];   // absolute, without #fragment, web addresses only
  product: boolean;
  price: boolean;
  contact: string[];                         // kinds: email, phone, form, contact-link
  noindex: boolean;
}

// A price: a currency sign (any Unicode currency symbol), an ISO 4217 code, or a currency written as letters, next to
// a number, on either side.
const CODES = [...Intl.supportedValuesOf("currency"), "Kč", "zł", "kr", "Ft", "lei", "лв", "руб", "грн", "₽"].join("|");
const UNIT = `(?:\\p{Sc}|(?<![\\p{L}])(?:${CODES})(?![\\p{L}]))`;
const CURRENCY = new RegExp(`${UNIT}\\s?\\d|\\d(?:[\\d.,\\s\\u00a0]{0,16}\\d)?\\s?${UNIT}`, "u");
const BUY_WORDS = /\b(add to (cart|basket|bag)|buy now|añadir al (carrito|cesta)|añadir a la cesta|comprar ahora)\b/i;
const CONTACT_WORDS = /\b(contact|contacto|contáctanos|contactar|kontakt|contatto|contato)\b/i;

function jsonLdNodes(doc: Document): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== "object") return;
    const o = v as Record<string, unknown>;
    out.push(o);
    if (o["@graph"]) walk(o["@graph"]);
  };
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try { walk(JSON.parse(s.textContent ?? "")); } catch { /* a broken block says nothing */ }
  }
  return out;
}

const typeIs = (o: Record<string, unknown>, t: string) => [o["@type"]].flat().some((x) => typeof x === "string" && x.toLowerCase() === t);

function offerHasPrice(offers: unknown): boolean {
  return [offers].flat().some((o) => {
    if (!o || typeof o !== "object") return false;
    const r = o as Record<string, unknown>;
    return [r.price, r.lowPrice, r.highPrice].some((p) => p !== undefined && p !== null && String(p).trim() !== "")
      || offerHasPrice(r.priceSpecification) || offerHasPrice(r.offers);
  });
}

export function readPage(html: string, pageUrl: string): PageFacts {
  const { document: doc } = parseHTML(html);
  let base: URL;
  try { base = new URL(doc.querySelector("base[href]")?.getAttribute("href") ?? pageUrl, pageUrl); } catch { base = new URL(pageUrl); }

  const links: PageFacts["links"] = [];
  const contact = new Set<string>();
  for (const a of doc.querySelectorAll("a[href]")) {
    const href = (a.getAttribute("href") ?? "").trim();
    const text = (a.textContent ?? "").replace(/\s+/g, " ").trim();
    if (/^mailto:/i.test(href)) { contact.add("email"); continue; }
    if (/^tel:/i.test(href)) { contact.add("phone"); continue; }
    let url: URL;
    try { url = new URL(href, base); } catch { continue; }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    url.hash = "";
    if (CONTACT_WORDS.test(text) || CONTACT_WORDS.test(url.pathname.replace(/[-_/]/g, " "))) contact.add("contact-link");
    links.push({ url: url.href, text: text.slice(0, 80) });
  }
  for (const f of doc.querySelectorAll("form")) {
    if (f.querySelector('input[type="email"], textarea')) contact.add("form");
  }

  const nodes = jsonLdNodes(doc);
  const products = nodes.filter((o) => typeIs(o, "product") || typeIs(o, "productgroup"));
  for (const o of nodes) {
    if (o.email) contact.add("email");
    if (o.telephone) contact.add("phone");
  }
  const meta = (sel: string) => (doc.querySelector(sel)?.getAttribute("content") ?? "").trim();
  const ogProduct = /^(product|og:product)/i.test(meta('meta[property="og:type"]'));
  const microProduct = !!doc.querySelector('[itemtype$="/Product" i]');
  const body = doc.querySelector("body");
  for (const n of body ? body.querySelectorAll("script, style, noscript, template") : []) n.remove();
  // Text node by text node, with a space between: textContent glues "12 CZK" in one element to "Buy" in the next.
  const parts: string[] = [];
  const walk = (n: Node) => { if (n.nodeType === 3) parts.push(n.nodeValue ?? ""); else n.childNodes.forEach(walk); };
  if (body) walk(body);
  const text = parts.join(" ").replace(/\s+/g, " ");
  const buttons = [...doc.querySelectorAll('button, input[type="submit"], a')].map((b) => (b.textContent || b.getAttribute("value") || "").trim());
  const buy = buttons.some((t) => BUY_WORDS.test(t));

  const product = products.length > 0 || ogProduct || microProduct || buy;
  const price = products.some((p) => offerHasPrice(p.offers))
    || !!meta('meta[property="product:price:amount"]') || !!meta('meta[property="og:price:amount"]')
    || [...doc.querySelectorAll('[itemprop="price"]')].some((e) => (e.getAttribute("content") ?? e.textContent ?? "").trim() !== "")
    || CURRENCY.test(text);

  return {
    title: (doc.querySelector("title")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 120),
    links,
    product,
    price,
    contact: [...contact],
    noindex: /noindex/i.test(meta('meta[name="robots"]')),
  };
}
