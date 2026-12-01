// The short, fixed field set each siteRead resource returns (wp-skills slice 1). Everything else the
// site sends is dropped here. A buyer's name, address, email and phone appear only for one order read by
// its id (own call: Jev 0.65 was not sure). Text fields are stripped of markup and clipped.
type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const s = (v: unknown, max = 200): string => clip(typeof v === "string" ? v : typeof v === "number" ? String(v) : "", max);

export const TEXT_MAX = 300;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", "#8217": "'", "#8216": "'", "#8220": "\"", "#8221": "\"", "#8211": "-", "#8212": "-", "#038": "&", "#039": "'", hellip: "..." };
// Markup out, entities in, whitespace folded, clipped.
export function plain(v: unknown, max = TEXT_MAX): string {
  const raw = typeof v === "string" ? v : typeof obj(v).rendered === "string" ? (obj(v).rendered as string) : "";
  const text = raw
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&([a-z]+|#\d+);/gi, (m, e: string) => ENTITIES[e.toLowerCase()] ?? m)
    .replace(/\s+/g, " ")
    .trim();
  return clip(text, max);
}
export function clip(t: string, max: number): string {
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

// WooCommerce's *_gmt fields carry no zone; they are UTC.
export const utc = (v: unknown): string | null => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(v) ? `${v.slice(0, 19)}Z` : null);
export const ageDays = (created: string | null, now: number): number | null => {
  if (!created) return null;
  const t = Date.parse(created);
  return Number.isFinite(t) ? Math.round(((now - t) / 86_400_000) * 10) / 10 : null;
};

export function orderSummary(o: J, now: number) {
  const created = utc(o.date_created_gmt);
  const items = arr(o.line_items).map((i) => ({ name: s(obj(i).name, 120), quantity: num(obj(i).quantity) ?? 0 }));
  return {
    id: num(o.id), number: s(o.number, 40), status: s(o.status, 40), created, ageDays: ageDays(created, now),
    total: s(o.total, 40), currency: s(o.currency, 8),
    itemCount: items.reduce((n, i) => n + i.quantity, 0), items: items.slice(0, 5),
    ...(plain(o.customer_note) ? { customerNote: plain(o.customer_note) } : {}),
  };
}

const address = (a: unknown) => {
  const x = obj(a);
  const out: J = {};
  for (const k of ["first_name", "last_name", "company", "address_1", "address_2", "city", "state", "postcode", "country", "email", "phone"]) {
    const v = s(x[k], 120);
    if (v) out[k] = v;
  }
  return out;
};

export function orderDetail(o: J, notes: unknown[], now: number) {
  return {
    ...orderSummary(o, now),
    paid: utc(o.date_paid_gmt), completed: utc(o.date_completed_gmt),
    paymentMethod: s(o.payment_method_title, 80),
    shippingMethods: arr(o.shipping_lines).map((l) => s(obj(l).method_title, 80)).filter(Boolean),
    items: arr(o.line_items).slice(0, 30).map((i) => ({ name: s(obj(i).name, 120), sku: s(obj(i).sku, 60), quantity: num(obj(i).quantity) ?? 0, total: s(obj(i).total, 40) })),
    billing: address(o.billing), shipping: address(o.shipping),
    notes: notes.slice(0, 20).map((n) => ({ created: utc(obj(n).date_created_gmt), toBuyer: obj(n).customer_note === true, text: plain(obj(n).note, 500) })),
  };
}

export function product(p: J, storeLowStock: number | null) {
  const own = num(p.low_stock_amount);
  const threshold = own ?? storeLowStock;
  const qty = num(p.stock_quantity);
  return {
    id: num(p.id), name: s(p.name, 120), sku: s(p.sku, 60), type: s(p.type, 20), status: s(p.status, 20),
    price: s(p.price, 40), regularPrice: s(p.regular_price, 40), salePrice: s(p.sale_price, 40),
    stockStatus: s(p.stock_status, 20), manageStock: p.manage_stock === true, stockQuantity: qty,
    ...(p.manage_stock === true && threshold !== null ? { lowStockThreshold: threshold } : {}),
  };
}

export function variation(v: J) {
  return {
    id: num(v.id), sku: s(v.sku, 60), price: s(v.price, 40), status: s(v.status, 20),
    attributes: arr(v.attributes).map((a) => `${s(obj(a).name, 40)}: ${s(obj(a).option, 60)}`),
    stockStatus: s(v.stock_status, 20), manageStock: v.manage_stock === true, stockQuantity: num(v.stock_quantity),
  };
}

export function review(r: J) {
  return {
    id: num(r.id), productId: num(r.product_id), productName: s(r.product_name, 120), status: s(r.status, 20),
    reviewer: s(r.reviewer, 80), rating: num(r.rating), created: utc(r.date_created_gmt), text: plain(r.review),
  };
}

export function coupon(c: J) {
  return {
    id: num(c.id), code: s(c.code, 60), discountType: s(c.discount_type, 30), amount: s(c.amount, 30),
    expires: utc(c.date_expires_gmt), usageCount: num(c.usage_count), usageLimit: num(c.usage_limit), status: s(c.status, 20),
  };
}

export function sales(r: J, from: string, to: string) {
  return {
    from, to, totalSales: s(r.total_sales, 40), netSales: s(r.net_sales, 40), orders: num(r.total_orders), items: num(r.total_items),
    refunds: s(r.total_refunds, 40), discount: s(r.total_discount, 40), shipping: s(r.total_shipping, 40),
  };
}

export const topSeller = (t: J) => ({ name: s(t.name, 120), productId: num(t.product_id), quantity: num(t.quantity) });

export function systemStatus(r: J) {
  const env = obj(r.environment);
  const theme = obj(r.theme);
  return {
    wooCommerceVersion: s(env.version, 30), wordPressVersion: s(env.wp_version, 30), phpVersion: s(env.php_version, 30),
    https: obj(r.security).secure_connection === true, currency: s(obj(r.settings).currency, 8),
    theme: { name: s(theme.name, 80), version: s(theme.version, 30), latest: s(theme.version_latest, 30) },
    activePlugins: arr(r.active_plugins).slice(0, 40).map((p) => ({ name: s(obj(p).name, 80), version: s(obj(p).version, 30), latest: s(obj(p).version_latest, 30) })),
  };
}

export function content(p: J) {
  return { id: num(p.id), title: plain(p.title, 160), ...(p.status && p.status !== "publish" ? { status: s(p.status, 20) } : {}), published: utc(p.date_gmt), modified: utc(p.modified_gmt), link: s(p.link, 300) };
}

// A comment on a post (slice 2, with the content password): who wrote it, when, its status and its text.
// The commenter's email and address are not read.
export function comment(c: J) {
  return { id: num(c.id), postId: num(c.post), author: s(c.author_name, 80), created: utc(c.date_gmt), status: s(c.status, 20), text: plain(c.content), link: s(c.link, 300) };
}
