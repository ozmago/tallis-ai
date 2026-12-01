// The customer's orders (shopping lane slice 2, 2026-10-02), in the tenant's own cell at /data/orders/orders.json: one
// record per order the customer confirmed, so the next buy card on the same site shows what was ordered there
// (the 2026-07-28 failure: a second order of an item already paid for). Integrator limits:
//   - written only from a receipt the customer settled done, for a web.other buy card (its price lines, read from the
//     page by the browser), with page evidence: the verifier's snapshot after the click, on the same site, not a
//     sign-in or check page. Never from the agent's words.
//   - page text kept as plain text: at most 5 lines of 200 characters and a total; never a secret field (the card
//     never holds one), never a link.
//   - per tenant, 90 days, same site only on a card (5 orders at most), never in Jev, RiskInput text or mail.
// Written whole (a temporary file, fsync, rename), mode 600 in a 700 folder, like memory (memory.mjs diskFiles).
import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { registrableDomain } from "../../packages/browser/src/site-target.ts";
import { buysOrPays } from "../../packages/browser/src/web-change.ts";
import { diskFiles } from "./memory.mjs";

export const ORDERS_DIR = "/data/orders";
export const KEEP_DAYS = 90;
export const MAX_ORDERS = 500;
export const CARD_ORDERS = 5;
export const ORDER_LINES = 5;
export const LINE_MAX = 200;
const DAY_MS = 86_400_000;
const NOT_A_RESULT_PAGE = new Set(["sign_in", "checkpoint", "restriction", "rate_limit"]);

const wordsOf = (text) => String(text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length >= 3);
const clip = (value, max) => { const chars = Array.from(String(value ?? "").replace(/\s+/g, " ").trim()); return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join(""); };

// The site an order belongs to: the registrable domain (www.shop.example and pay.shop.example are one site), else the
// host with its port (a loopback fixture).
export function siteOf(url) {
  try {
    const u = new URL(url);
    return registrableDomain(u.hostname) ?? u.host;
  } catch { return null; }
}

// The price lines of a buy card (the browser's "Total: <label>" and "Price: <label>" fields), or null when the card is
// not a buy card or found no price. Only the leading run counts: the browser puts its own price lines first and marks a
// form field with such a label "Field: " (review f1), so nothing after the first other field is a price line.
export function priceLines(fields) {
  if (!Array.isArray(fields)) return null;
  // The browser's own lines lead: totals, delivery addresses ("Deliver to"), price lines. Addresses are never stored.
  const isOwn = (f) => typeof f?.label === "string" && typeof f.value === "string" && /^(?:Total: |Price: |Deliver to(?:: |$))/.test(f.label);
  const lead = [];
  for (const f of fields) { if (!isOwn(f)) break; lead.push(f); }
  const total = lead.find((f) => f.label.startsWith("Total: "));
  const prices = lead.filter((f) => f.label.startsWith("Price: "));
  if (!total && !prices.length) return null;
  // Never personal data (review f10): a label that shares a word with a delivery address on the card ("Total for
  // delivery to <name>") keeps only its amount; the total keeps only "Total" and its amount.
  const personal = new Set(lead.filter((f) => f.label.startsWith("Deliver to")).flatMap((f) => wordsOf(f.value)));
  const label = (l) => (wordsOf(l).some((w) => personal.has(w)) ? "Item" : l);
  return {
    ...(total ? { total: clip(`Total ${total.value}`, LINE_MAX) } : {}),
    lines: prices.slice(0, ORDER_LINES).map((f) => clip(`${label(f.label.slice(7))} ${f.value}`, LINE_MAX)),
  };
}

// The order a settled receipt proves, or null. `approval`: the approval_needed event the customer approved; `verified`:
// the verifier's receipt for the same proposal (its evidence holds the page after the click); `receipt`: the
// customer's settlement.
export function orderFrom({ approval, verified, receipt }) {
  if (!receipt || receipt.kind !== "web.other" || receipt.state !== "done" || receipt.settledBy !== "customer") return null;
  if (!approval || approval.type !== "approval_needed" || approval.proposalId !== receipt.proposalId) return null;
  if (!verified || verified.proposalId !== receipt.proposalId || !String(verified.verifier ?? "").startsWith("web.other@")) return null;
  const site = siteOf(approval.target);
  if (!site || siteOf(receipt.target) !== site) return null;
  const pages = (verified.evidence ?? []).map((e) => e?.facts ?? {}).filter((f) => typeof f.canonicalUrl === "string");
  if (!pages.some((f) => siteOf(f.canonicalUrl) === site && !NOT_A_RESULT_PAGE.has(f.pageKind))) return null;
  if (typeof approval.control !== "string" || !buysOrPays(approval.control)) return null;
  const prices = priceLines(approval.fields);
  if (!prices) return null;
  return { proposalId: receipt.proposalId, site, at: receipt.at, ...prices };
}

export class OrdersStore {
  constructor({ dir = ORDERS_DIR, files = diskFiles(dir), now = () => Date.now() } = {}) {
    this.files = files;
    this.now = now;
    this.files.cleanup?.();
    this.prune();
  }

  // Expired orders leave the file, not only the lists (review f3): at start and every hour (the cell's timer).
  prune() {
    const stored = this.files.read("orders.json");
    if (!Array.isArray(stored?.orders)) return;
    const kept = this.all();
    if (kept.length !== stored.orders.length) this.files.write("orders.json", { version: 1, orders: kept });
  }

  all() {
    const stored = this.files.read("orders.json");
    const cutoff = this.now() - KEEP_DAYS * DAY_MS;
    return (Array.isArray(stored?.orders) ? stored.orders : []).filter((o) => o && typeof o.id === "string" && Date.parse(o.at) > cutoff);
  }

  // Newest first.
  list() {
    return this.all().sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).map((o) => ({ id: o.id, site: o.site, at: o.at, ...(o.total ? { total: o.total } : {}), lines: o.lines }));
  }

  // At most once per proposal; the oldest go first past MAX_ORDERS; expired ones are dropped on each write.
  add(order) {
    const orders = this.all();
    if (orders.some((o) => o.proposalId === order.proposalId)) return null;
    const record = { id: `ord_${randomUUID().replace(/-/g, "")}`, proposalId: order.proposalId, site: order.site, at: order.at,
      ...(order.total ? { total: clip(order.total, LINE_MAX) } : {}), lines: (order.lines ?? []).slice(0, ORDER_LINES).map((l) => clip(l, LINE_MAX)) };
    this.files.write("orders.json", { version: 1, orders: [...orders, record].slice(-MAX_ORDERS) });
    return record;
  }

  // The removed order and its place (lane undo keeps that copy, 7l), or null when there is no such order.
  delete(id) {
    const orders = this.all();
    const index = orders.findIndex((o) => o.id === id);
    if (index < 0) return null;
    const [order] = orders.splice(index, 1);
    this.files.write("orders.json", { version: 1, orders });
    return { order, index };
  }

  // Undo of a delete (7l): the same record in its place (an order past its 90 days stays gone).
  restore({ order, index } = {}) {
    if (!order || typeof order.id !== "string") return false;
    const orders = this.all();
    if (orders.some((o) => o.id === order.id)) return true;
    if (Date.parse(order.at) <= this.now() - KEEP_DAYS * DAY_MS) return false;
    orders.splice(Math.max(0, Math.min(Number.isInteger(index) ? index : orders.length, orders.length)), 0, order);
    this.files.write("orders.json", { version: 1, orders: orders.slice(-MAX_ORDERS) });
    return true;
  }

  // What a buy card on `url` shows: the orders on the same site, newest first, as plain text.
  recentFor(url) {
    const site = siteOf(url);
    if (!site) return [];
    return this.list().filter((o) => o.site === site).slice(0, CARD_ORDERS).map((o) => ({ date: o.at, ...(o.total ? { total: o.total } : {}), lines: o.lines }));
  }
}

export const ordersPath = (stateRoot) => join(stateRoot, "orders");
