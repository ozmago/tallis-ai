// The one-page result of a site check, phone first: what was found, one line on what Tallis could do about each, and
// the invite at the end. Everything taken from the site (titles, link words, addresses) is escaped: it is a stranger's
// page. Also a plain-text form for a chat or an email.
//
// Each "Tallis can" line names only what Tallis does today (AGENTS.md, marketing copy): a weekly routine that opens
// pages in its own browser and tells the customer in the chat (routines, merged b529b3b2 and live).
import type { CheckReport } from "./check.ts";

export type Lang = "en" | "es";
export interface ReportOptions {
  inviteUrl: string;           // where the button goes (an invite or the sign-up)
  inviteLabel?: string;        // default TEXT[lang].invite
  lang?: Lang;
  maxItems?: number;           // rows shown per finding (default 5), the rest counted
}

export const TEXT = {
  en: {
    title: "Site check",
    fixes: (n: number) => (n === 1 ? "1 thing to fix" : `${n} things to fix`),
    clean: "Nothing in the way",
    broken: "Broken links",
    brokenLine: (n: number) => (n === 1 ? "1 link leads to a page that does not open." : `${n} links lead to a page that does not open.`),
    brokenCan: "Tallis can check your links every week and tell you when one breaks.",
    noPrice: "Products without a price",
    noPriceLine: (n: number) => (n === 1 ? "1 product page shows no price." : `${n} product pages show no price.`),
    noPriceCan: "Tallis can read your product pages every week and list any without a price.",
    slow: "Slow pages",
    slowLine: (n: number, s: string) => (n === 1 ? `1 page took over ${s} to load.` : `${n} pages took over ${s} to load.`),
    slowCan: "Tallis can open these pages every week and tell you if they are still slow.",
    contact: "No clear way to reach you",
    contactLine: "No email, phone, contact page or form found.",
    contactCan: "Tallis can check every week that visitors can still find a way to reach you.",
    cleanLine: (n: number) => `Tallis read ${n} ${n === 1 ? "page" : "pages"} and found nothing in a buyer's way.`,
    cleanCan: "Tallis can run this check every week and tell you when something changes.",
    more: (n: number) => `and ${n} more`,
    from: "from",
    noAnswer: "no answer",
    checked: (n: number, host: string, day: string) => `Checked ${n} ${n === 1 ? "page" : "pages"} of ${host} on ${day}.`,
    readOnly: "Read-only: public pages only, nothing sent.",
    early: "Stopped at the page limit; some pages were not read.",
    robotsSkipped: (n: number) => `${n} ${n === 1 ? "page was" : "pages were"} left out because the site asks robots not to read them.`,
    robots: "This site asks robots not to look, so Tallis did not check it.",
    unreachable: "Tallis could not open this site.",
    refused: "Tallis checks public web addresses only.",
    moved: (host: string) => `This address leads to ${host}. Check that one instead.`,
    invite: "Try Tallis",
    home: "home page",
  },
  es: {
    title: "Revisión del sitio",
    fixes: (n: number) => (n === 1 ? "1 cosa que arreglar" : `${n} cosas que arreglar`),
    clean: "Nada en el camino",
    broken: "Enlaces rotos",
    brokenLine: (n: number) => (n === 1 ? "1 enlace lleva a una página que no abre." : `${n} enlaces llevan a una página que no abre.`),
    brokenCan: "Tallis puede revisar tus enlaces cada semana y avisarte cuando uno se rompa.",
    noPrice: "Productos sin precio",
    noPriceLine: (n: number) => (n === 1 ? "1 página de producto no muestra precio." : `${n} páginas de producto no muestran precio.`),
    noPriceCan: "Tallis puede leer tus páginas de producto cada semana y listar las que no tengan precio.",
    slow: "Páginas lentas",
    slowLine: (n: number, s: string) => (n === 1 ? `1 página tardó más de ${s} en cargar.` : `${n} páginas tardaron más de ${s} en cargar.`),
    slowCan: "Tallis puede abrir estas páginas cada semana y avisarte si siguen lentas.",
    contact: "No queda claro cómo contactarte",
    contactLine: "No hay email, teléfono, página de contacto ni formulario.",
    contactCan: "Tallis puede comprobar cada semana que tus visitas encuentran cómo contactarte.",
    cleanLine: (n: number) => `Tallis leyó ${n} ${n === 1 ? "página" : "páginas"} y no encontró nada que frene a un comprador.`,
    cleanCan: "Tallis puede repetir esta revisión cada semana y avisarte cuando algo cambie.",
    more: (n: number) => `y ${n} más`,
    from: "desde",
    noAnswer: "sin respuesta",
    checked: (n: number, host: string, day: string) => `Revisadas ${n} ${n === 1 ? "página" : "páginas"} de ${host} el ${day}.`,
    readOnly: "Solo lectura: páginas públicas, sin enviar nada.",
    early: "Parada en el límite de páginas; algunas no se leyeron.",
    robotsSkipped: (n: number) => `${n} ${n === 1 ? "página quedó" : "páginas quedaron"} fuera porque el sitio pide a los robots no leerlas.`,
    robots: "Este sitio pide a los robots no mirar, así que Tallis no lo revisó.",
    unreachable: "Tallis no pudo abrir este sitio.",
    refused: "Tallis solo revisa direcciones web públicas.",
    moved: (host: string) => `Esta dirección lleva a ${host}. Revisa esa en su lugar.`,
    invite: "Prueba Tallis",
    home: "página de inicio",
  },
} as const;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

export interface Finding { key: "broken" | "noPrice" | "slow" | "contact"; title: string; line: string; can: string; rows: { label: string; detail: string }[] }

// The findings in the order a buyer meets them, each with its rows.
export function findings(r: CheckReport, lang: Lang = "en"): Finding[] {
  const t = TEXT[lang];
  const path = (u: string) => {
    try {
      const x = new URL(u);
      const p = (x.origin === r.site ? "" : x.host) + x.pathname + x.search;
      return p === "/" ? t.home : p.length > 60 ? `${p.slice(0, 57)}…` : p;
    } catch { return u; }
  };
  const out: Finding[] = [];
  if (r.outcome !== "checked") return out;
  if (r.broken.length) out.push({ key: "broken", title: t.broken, line: t.brokenLine(r.broken.length), can: t.brokenCan,
    rows: r.broken.map((b) => ({ label: path(b.url), detail: `${b.error || !b.status ? t.noAnswer : b.status} · ${t.from} ${path(b.from)}` })) });
  if (r.noPrice.length) out.push({ key: "noPrice", title: t.noPrice, line: t.noPriceLine(r.noPrice.length), can: t.noPriceCan,
    rows: r.noPrice.map((p) => ({ label: p.title || path(p.url), detail: p.title ? path(p.url) : "" })) });
  if (r.slow.length) out.push({ key: "slow", title: t.slow, line: t.slowLine(r.slow.length, seconds(r.slowMs)), can: t.slowCan,
    rows: r.slow.map((s) => ({ label: path(s.url), detail: seconds(s.ms) })) });
  if (!r.contactWays.length) out.push({ key: "contact", title: t.contact, line: t.contactLine, can: t.contactCan, rows: [] });
  return out;
}

function dayOf(iso: string, lang: Lang): string {
  return new Date(iso).toLocaleDateString(lang === "es" ? "es-ES" : "en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

function headline(r: CheckReport, list: Finding[], lang: Lang): string {
  const t = TEXT[lang];
  if (r.outcome === "robots") return t.robots;
  if (r.outcome === "unreachable") return t.unreachable;
  if (r.outcome === "refused") return t.refused;
  if (r.outcome === "moved") return t.moved(r.movedTo ? new URL(r.movedTo).host : "");
  return list.length ? t.fixes(list.length) : t.clean;
}

function footnotes(r: CheckReport, lang: Lang): string[] {
  const t = TEXT[lang];
  if (r.outcome !== "checked") return [];
  const host = r.site ? new URL(r.site).host : "";
  return [
    t.checked(r.pagesChecked, host, dayOf(r.checkedAt, lang)),
    ...(r.stoppedEarly ? [t.early] : []),
    ...(r.pagesSkippedByRobots ? [t.robotsSkipped(r.pagesSkippedByRobots)] : []),
    t.readOnly,
  ];
}

const STYLE = `*{box-sizing:border-box}body{margin:0;font:16px/1.5 system-ui,sans-serif;color:#1f1e1c;background:#faf9f7}
main{max-width:34rem;margin:0 auto;padding:32px 16px 48px}h1{font-size:1.4rem;line-height:1.3;margin:0 0 4px}
.site{color:#6b6862;font-size:.9rem;margin:0 0 20px;overflow-wrap:anywhere}.sum{font-size:1.15rem;font-weight:600;margin:0 0 8px}
section{margin:16px 0 0;padding:14px 16px;background:#fff;border:1px solid #e6e3de;border-radius:12px}
h2{font-size:1rem;margin:0 0 4px}p{margin:0}ul{margin:8px 0 0;padding:0;list-style:none}
li{display:flex;justify-content:space-between;gap:12px;padding:6px 0;border-top:1px solid #efece7;font-size:.95rem}
li span{overflow-wrap:anywhere;min-width:0}li .d{color:#6b6862;flex:none;max-width:45%;text-align:right}
.can{margin-top:10px;font-weight:600}.more{color:#6b6862;font-size:.9rem;padding-top:6px}
footer{margin-top:32px;padding-top:16px;border-top:1px solid #e6e3de}.note{margin:0 0 6px;color:#6b6862;font-size:.9rem}
.invite{display:flex;align-items:center;justify-content:center;min-height:48px;margin-top:16px;padding:12px 16px;border-radius:12px;background:#1f1e1c;color:#faf9f7;text-decoration:none;text-align:center;font-weight:600}
@media (prefers-color-scheme:dark){body{background:#1c1b19;color:#eeece8}section{background:#262522;border-color:#3a3833}li{border-color:#3a3833}.site,.note,.more,li .d{color:#a8a49c}footer{border-color:#3a3833}.invite{background:#eeece8;color:#1c1b19}}`;

export function renderHtml(r: CheckReport, opts: ReportOptions): string {
  const lang = opts.lang ?? "en";
  const t = TEXT[lang];
  const max = opts.maxItems ?? 5;
  const list = findings(r, lang);
  const sections = list.map((f) => {
    const rows = f.rows.slice(0, max).map((row) => `<li><span>${escapeHtml(row.label)}</span>${row.detail ? `<span class="d">${escapeHtml(row.detail)}</span>` : ""}</li>`).join("");
    const more = f.rows.length > max ? `<li class="more">${escapeHtml(t.more(f.rows.length - max))}</li>` : "";
    return `<section data-finding="${f.key}"><h2>${escapeHtml(f.title)}</h2><p>${escapeHtml(f.line)}</p>${rows || more ? `<ul>${rows}${more}</ul>` : ""}<p class="can">${escapeHtml(f.can)}</p></section>`;
  }).join("\n");
  const clean = r.outcome === "checked" && !list.length
    ? `<section data-finding="none"><p>${escapeHtml(t.cleanLine(r.pagesChecked))}</p><p class="can">${escapeHtml(t.cleanCan)}</p></section>` : "";
  const host = r.site ? new URL(r.site).host : r.startUrl;
  const invite = /^https?:\/\//i.test(opts.inviteUrl) ? opts.inviteUrl : "#";
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${escapeHtml(t.title)}</title><style>${STYLE}</style></head><body><main data-shop-check data-outcome="${r.outcome}">
<h1>${escapeHtml(t.title)}</h1><p class="site">${escapeHtml(host)}</p>
<p class="sum" data-summary>${escapeHtml(headline(r, list, lang))}</p>
${sections}${clean}
<footer>${footnotes(r, lang).map((n) => `<p class="note">${escapeHtml(n)}</p>`).join("")}<a class="invite" href="${escapeHtml(invite)}" rel="noopener" data-invite>${escapeHtml(opts.inviteLabel ?? t.invite)}</a></footer>
</main></body></html>`;
}

export function renderText(r: CheckReport, opts: ReportOptions): string {
  const lang = opts.lang ?? "en";
  const t = TEXT[lang];
  const max = opts.maxItems ?? 5;
  const list = findings(r, lang);
  const host = r.site ? new URL(r.site).host : r.startUrl;
  const lines = [`${t.title}: ${host}`, headline(r, list, lang), ""];
  for (const f of list) {
    lines.push(f.title, f.line);
    for (const row of f.rows.slice(0, max)) lines.push(`- ${row.label}${row.detail ? ` (${row.detail})` : ""}`);
    if (f.rows.length > max) lines.push(`- ${t.more(f.rows.length - max)}`);
    lines.push(f.can, "");
  }
  if (r.outcome === "checked" && !list.length) lines.push(t.cleanLine(r.pagesChecked), t.cleanCan, "");
  lines.push(...footnotes(r, lang), "", `${opts.inviteLabel ?? t.invite}: ${opts.inviteUrl}`);
  return lines.join("\n");
}
