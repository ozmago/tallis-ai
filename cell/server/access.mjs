// "What Tallis can use" (access lane, decision 23): one true list of where Tallis can act for the customer.
//
// Rows, each from the cell's own evidence, never from chat or model text:
//   - each site where the customer gave Tallis's browser a sign-in: they handed the screen back there after a
//     sign-in request, or Tallis did a verified action there (a receipt "done");
//   - Email: Tallis's own address and who may send it instructions (mail settings, 7d);
//   - WordPress and WooCommerce: the connections-lane cards (site-connect.mjs).
// A browser site's status (review A1: a page's kind or a hand-back alone never proves a sign-in):
//   warning      the broker's site stop holds it, or the last decisive page there was a warning page
//   signed-out   the last decisive page there asked to sign in, or the browser holds nothing of the site now
//   signed-in    Tallis did a verified action there after the last sign-in page
//   kept         the customer signed in there and the browser still holds the site's data; not proven since
// Each row shows its last 3 receipts: kind, state and time only (integrator review). Remove signs Tallis's browser
// out of the site: every cookie of the site and its subdomains, the storage of each of their origins, the session
// storage of open pages there, and those pages leave the site. It asks once (the tab's question; the chat then
// records the question and the yes), holds the browser slot while it runs, never runs while the browser is in use
// (a run, a card, a sign-in request, the customer's live screen), and a failure is said, never reported as done.
//
// Routes (customer, under /site/ so the shared server's route list already passes them):
//   GET  /site/access            the list
//   POST /site/access/sign-out   { site }   sign Tallis's browser out of one site
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { siteKeyOf } from "../../packages/broker/src/site-stop.ts";
import { readJsonFile, writePrivate } from "./site-connect.mjs";
import { localizeBody } from "./i18n.mjs";

const WARNING_KINDS = new Set(["checkpoint", "restriction", "rate_limit"]);
// A site key (siteKeyOf): a registrable domain, or a host with its port (a fixture site on this machine).
const SITE = /^[a-z0-9.-]{1,253}(?::\d{1,5})?$/;
const RECEIPTS_PER_SITE = 3;
// What Remove clears per origin besides the cookies (CDP Storage.StorageType names). Not "all": its cookies part
// reaches past the origin (another site's cookie went with it in a real browser); cookies go by domain only.
const STORAGE_TYPES = "local_storage,indexeddb,cache_storage,service_workers,websql,file_systems,shader_cache";

export class AccessError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const iso = (t) => new Date(t).toISOString();
const later = (a, b) => (a ?? "") > (b ?? "");

// The page evidence, by site: { [site]: { handbackAt?, signInPageAt?, warningAt?, removedAt? } }, each the time of
// its latest sighting. Kept in /data/access/sites.json.
export class SiteSignIns {
  constructor({ dataDir = "/data", now = () => Date.now() } = {}) {
    this.path = join(dataDir, "access", "sites.json");
    this.now = now;
  }
  read() {
    const all = readJsonFile(this.path, {});
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  }
  write(all) { writePrivate(this.path, `${JSON.stringify(all)}\n`); }
  // A page a run read. A sign-in page and a warning page are evidence on a site already in the list; any other page
  // counts only as the page the customer handed back after a sign-in request (afterHelp).
  note({ site, kind, afterHelp = false }) {
    if (typeof site !== "string" || !SITE.test(site)) return;
    const field = kind === "sign_in" ? "signInPageAt" : WARNING_KINDS.has(kind) ? "warningAt" : afterHelp ? "handbackAt" : null;
    if (field === null) return;
    const all = this.read();
    const next = { ...(all[site] ?? {}), [field]: iso(this.now()) };
    // The page the customer hands back follows the sign-in page they were asked about: that one no longer counts.
    if (field === "handbackAt") delete next.signInPageAt;
    all[site] = next;
    this.write(all);
  }
  removed(site) {
    const all = this.read();
    all[site] = { ...(all[site] ?? {}), removedAt: iso(this.now()) };
    this.write(all);
  }
}

// ------------------------------------------------------------------ history lane (decision 27)
// "Where Tallis has been", like a browser's history: per site, how often and when Tallis worked there in its browser
// (each page a run read) and read its public pages for research (each page webFetch answered). Sites, counts and
// times only: never a URL path or query, never page text (integrator review). /data/access/history.json:
// { [site]: { worked?: { pages, lastAt }, research?: { pages, lastAt } } }. A site unused for 30 days leaves.
export const HISTORY_DAYS = 30;
export class SiteHistory {
  // keep: (site) => whether a site's history stays past 30 idle days (it is allowed, or its sign-in is kept; review H3).
  constructor({ dataDir = "/data", now = () => Date.now(), keep = () => false } = {}) {
    this.path = join(dataDir, "access", "history.json");
    this.now = now;
    this.keep = keep;
  }
  read() {
    const all = readJsonFile(this.path, {});
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  }
  note(site, kind) {
    if (typeof site !== "string" || !SITE.test(site) || (kind !== "worked" && kind !== "research")) return;
    const all = this.read();
    const cutoff = iso(this.now() - HISTORY_DAYS * 86_400_000);
    for (const [key, entry] of Object.entries(all)) {
      const last = [entry?.worked?.lastAt, entry?.research?.lastAt].filter(Boolean).sort().at(-1) ?? "";
      if (last < cutoff && !this.keepSafe(key)) delete all[key];
    }
    const prev = all[site]?.[kind];
    all[site] = { ...(all[site] ?? {}), [kind]: { pages: (Number.isInteger(prev?.pages) ? prev.pages : 0) + 1, lastAt: iso(this.now()) } };
    writePrivate(this.path, `${JSON.stringify(all)}\n`);
  }
  keepSafe(site) { try { return this.keep(site) === true; } catch { return true; } }
  forget(site, kinds = ["worked", "research"]) {
    const all = this.read();
    if (!all[site]) return;
    for (const kind of kinds) delete all[site][kind];
    if (!all[site].worked && !all[site].research) delete all[site];
    writePrivate(this.path, `${JSON.stringify(all)}\n`);
  }
}

// The sites the customer let Tallis work on as them (decision 27): { [site]: { at, how } }, how one of "card" (the
// customer's Allow tap), "pasted" (a link the customer pasted in a request), "in-use" (a site already in use when the
// history lane shipped). Never from the agent's words (integrator review). /data/access/allowed.json.
export const ALLOW_HOWS = ["card", "pasted", "in-use"];
export class SiteAllows {
  constructor({ dataDir = "/data", now = () => Date.now() } = {}) {
    this.path = join(dataDir, "access", "allowed.json");
    this.now = now;
  }
  read() {
    const all = readJsonFile(this.path, {});
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  }
  allowed(site) { return Boolean(this.read()[site]); }
  add(site, how) {
    if (typeof site !== "string" || !SITE.test(site) || !ALLOW_HOWS.includes(how)) return;
    const all = this.read();
    if (all[site]) return;
    all[site] = { at: iso(this.now()), how };
    writePrivate(this.path, `${JSON.stringify(all)}\n`);
  }
  remove(site) {
    const all = this.read();
    if (!all[site]) return;
    delete all[site];
    writePrivate(this.path, `${JSON.stringify(all)}\n`);
  }
  // The file exists from the first migration on, empty or not, so the migration runs once (review H2).
  ensure() { if (!existsSync(this.path)) writePrivate(this.path, "{}\n"); }
  // Jobs the customer started in the chat: only these may use standing consent (integrator review). Positive
  // evidence (review A1): a job not on this list (a mail's, a lost or unwritten file) asks with the card again.
  get chatJobsPath() { return join(dirname(this.path), "chat-jobs.json"); }
  noteChatJob(jobId) {
    if (typeof jobId !== "string" || !jobId) return;
    const list = readJsonFile(this.chatJobsPath, []);
    const jobs = Array.isArray(list) ? list.filter((j) => typeof j === "string") : [];
    if (jobs.includes(jobId)) return;
    writePrivate(this.chatJobsPath, `${JSON.stringify([...jobs, jobId].slice(-2000))}\n`);
  }
  chatJob(jobId) {
    const list = readJsonFile(this.chatJobsPath, []);
    return Array.isArray(list) && list.includes(jobId);
  }
}

// Once, when the history lane ships: every site already in use (a sign-in the customer gave, a verified action)
// counts as allowed, "in-use", so nothing the customer already uses starts asking.
export function allowSitesInUse({ signIns, allows, events = [] }) {
  const evidence = signIns?.read() ?? {};
  const done = new Set();
  for (const event of events) {
    const r = event?.type === "receipt" ? event.receipt : null;
    if (r?.state !== "done") continue;
    const site = siteKeyOf(r.target);
    // A site the customer removed counts only for what came after the Remove (review H1).
    const removedAt = site ? evidence[site]?.removedAt : null;
    if (site && (!removedAt || later(r.at, removedAt))) done.add(site);
  }
  for (const [site, e] of Object.entries(evidence)) if (e?.handbackAt && (!e.removedAt || later(e.handbackAt, e.removedAt))) done.add(site);
  for (const site of done) allows.add(site, "in-use");
  allows.ensure();
}

// The receipts in the chat's log, by the site of their target: kind, state and time only (no text, no person).
// trust-small (NA-07): and the name of the agent whose job it was, when agentOf gives one (the customer's own words).
function receiptsBySite(events, agentOf = () => null) {
  const by = new Map();
  for (const event of events) {
    const r = event?.type === "receipt" ? event.receipt : null;
    const site = r ? siteKeyOf(r.target) : null;
    if (!site || typeof r.kind !== "string" || typeof r.state !== "string") continue;
    let agent = null;
    try { agent = agentOf(r.jobId); } catch { agent = null; }
    by.set(site, [...(by.get(site) ?? []), { kind: r.kind, state: r.state, at: typeof r.at === "string" ? r.at : null,
      ...(typeof agent === "string" && agent ? { agent } : {}) }]);
  }
  return by;
}

// One browser site's status from its evidence (after any Remove), its verified actions, the broker's stop and what
// the browser holds now.
function siteStatus(e, lastDone, stopped, held) {
  const gainedAt = [e.handbackAt, lastDone].filter(Boolean).sort().at(-1) ?? null;
  if (stopped) return { status: "warning", checkedAt: typeof stopped.since === "string" ? stopped.since : e.warningAt ?? null };
  if (e.warningAt && !later(gainedAt, e.warningAt)) return { status: "warning", checkedAt: e.warningAt };
  if (!gainedAt) return { status: "signed-out", checkedAt: e.removedAt ?? e.signInPageAt ?? null };
  if (!held) return { status: "signed-out", checkedAt: null };
  if (e.signInPageAt && !later(gainedAt, e.signInPageAt)) return { status: "signed-out", checkedAt: e.signInPageAt };
  // A verified action proves the sign-in it ran under: not an older one, not one before a new sign-in.
  if (lastDone && later(lastDone, e.signInPageAt) && !later(e.handbackAt, lastDone)) return { status: "signed-in", checkedAt: lastDone };
  return { status: "kept", checkedAt: e.handbackAt };
}

// held: (site) => whether the browser holds anything of the site now (its cookies); stops: the broker's site stops.
// history, allows (decision 27): "Worked as you" rows also for sites Tallis only visited or the customer allowed;
// "Read for research" rows for the sites of public pages Tallis read.
export function accessView({ signIns, events = [], mail = null, siteConnect = null, held = () => true, stops = [], history = null, allows = null, agentOf = () => null, now = Date.now() }) {
  const receipts = receiptsBySite(events, agentOf);
  const evidence = signIns?.read() ?? {};
  const visits = history?.read() ?? {};
  const allowed = allows?.read() ?? {};
  const cutoff = iso(now - HISTORY_DAYS * 86_400_000);
  const doneSites = [...receipts].filter(([, list]) => list.some((a) => a.state === "done")).map(([site]) => site);
  const workedSites = Object.entries(visits).filter(([, v]) => v?.worked).map(([site]) => site);
  const rows = [];
  for (const site of new Set([...Object.keys(evidence), ...doneSites, ...workedSites, ...Object.keys(allowed)])) {
    if (!SITE.test(site)) continue;
    const e = evidence[site] ?? {};
    const all = receipts.get(site) ?? [];
    const worked = visits[site]?.worked ?? null;
    const allow = allowed[site] && ALLOW_HOWS.includes(allowed[site].how) ? { at: allowed[site].at ?? null, how: allowed[site].how } : null;
    // After a Remove only what came later counts (a new sign-in, a new verified action, a new visit).
    const since = (at) => !e.removedAt || later(at, e.removedAt);
    const lastDone = all.filter((a) => a.state === "done" && a.at && since(a.at)).map((a) => a.at).sort().at(-1) ?? null;
    const after = (at) => (at && since(at) ? at : undefined);
    const live = { removedAt: e.removedAt, handbackAt: after(e.handbackAt), signInPageAt: after(e.signInPageAt), warningAt: after(e.warningAt) };
    const lastVisitAt = worked && since(worked.lastAt) ? worked.lastAt : null;
    const signInSeen = Boolean(live.handbackAt) || Boolean(lastDone);
    if (!signInSeen && !lastVisitAt && !allow) continue;   // removed, and nothing since
    const stop = stops.find((s) => s?.site === site) ?? null;
    const heldNow = held(site);
    let { status, checkedAt } = signInSeen || e.warningAt || e.signInPageAt || stop
      ? siteStatus(live, lastDone, stop, heldNow)
      : { status: "no-sign-in", checkedAt: null };
    if (!signInSeen && status === "signed-out" && !live.signInPageAt) status = "no-sign-in";
    const lastAt = [lastVisitAt, checkedAt, lastDone, allow?.at, live.handbackAt, live.signInPageAt, live.warningAt].filter(Boolean).sort().at(-1) ?? "";
    // A site unused for 30 days leaves, unless the customer allowed it or the browser still holds the sign-in they
    // gave (whatever the status shows, a warning too; review H4).
    if (lastAt < cutoff && !allow && !(signInSeen && heldNow)) continue;
    rows.push({ site, status, checkedAt, removedAt: e.removedAt ?? null, actions: all.slice(-RECEIPTS_PER_SITE).reverse(),
      visits: lastVisitAt && Number.isInteger(worked?.pages) ? worked.pages : 0, lastVisitAt, allowed: allow });
  }
  const latest = (row) => [row.checkedAt, row.actions[0]?.at, row.lastVisitAt].filter(Boolean).sort().at(-1) ?? "";
  rows.sort((a, b) => latest(b).localeCompare(latest(a)));
  const research = Object.entries(visits)
    .filter(([site, v]) => SITE.test(site) && v?.research && typeof v.research.lastAt === "string" && v.research.lastAt >= cutoff)
    .map(([site, v]) => ({ site, pages: Number.isInteger(v.research.pages) ? v.research.pages : 0, lastAt: v.research.lastAt }))
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  let email = null;
  try {
    const view = mail?.settings?.view?.();
    if (view && typeof view.address === "string") email = { address: view.address, allowed: (view.allowed ?? []).map((a) => a.address).filter((a) => typeof a === "string") };
  } catch { email = null; }
  return { sites: rows, research, email, connections: siteConnect ? siteConnect.connections() : null };
}

function send(response, status, value) {
  const body = JSON.stringify(localizeBody(response, value));
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
  response.end(body);
}

// access: { signIns, busy(): string | null, reserve(): (() => void) | null, signOut(site), held(): Promise<(site) => boolean>,
// stops(): the broker's site stops }. liveOpen: whether the customer's live screen (a control session) is open now.
export async function accessRoute(request, response, url, { access, eventLog, mail, siteConnect, readJson, liveOpen = () => false, undo = null }) {
  if (access === null) return send(response, 404, { error: "not found" });
  const view = async () => accessView({ signIns: access.signIns, events: eventLog.after(0), mail, siteConnect, held: await access.held(), stops: access.stops(),
    history: access.history ?? null, allows: access.allows ?? null, agentOf: access.agentOf ?? (() => null) });
  try {
    if (request.method === "GET" && url.pathname === "/site/access") return send(response, 200, await view());
    if (request.method === "POST" && url.pathname === "/site/access/sign-out") {
      const site = (await readJson(request, 1024))?.site;
      if (typeof site !== "string" || !SITE.test(site) || !(await view()).sites.some((row) => row.site === site)) throw new AccessError(404, "Tallis is not signed in there.");
      const busy = access.busy() ?? (liveOpen() ? "Your live screen is open." : null);
      if (busy) throw new AccessError(409, `${busy} Sign out when it is done.`);
      // Hold the browser slot while clearing, so no run starts on a half-cleared browser (review A4).
      const release = access.reserve();
      if (!release) throw new AccessError(409, "Tallis is working in its browser now. Sign out when it is done.");
      // lane undo (7l): what Undo puts back: the site's cookies and its three records, read before anything goes.
      // The bin keeps them before the browser is cleared (review F3); a sign-out that fails takes them back out.
      let deleted = null;
      try {
        if (undo && typeof access.cookies === "function") {
          deleted = undo.put({ kind: "site_access", name: site, data: { site, cookies: await access.cookies(site), signIn: access.signIns.read()[site] ?? null,
            history: access.history?.read()[site] ?? null, allow: access.allows?.read()[site] ?? null } });
        }
        await access.signOut(site);
      } catch {
        if (deleted) undo.drop(deleted.undoId);
        throw new AccessError(503, `Tallis could not finish signing out of ${site}. Nothing is marked as removed. Try again.`);
      } finally { release(); }
      access.signIns.removed(site);
      // decision 27: Remove also takes back the allow (the next work there asks again) and clears the site's history.
      access.allows?.remove(site);
      access.history?.forget(site);
      eventLog.append({ type: "agent_message", text: deleted
        ? `Tallis's browser is signed out of ${site}: it forgot that sign-in, your permission to work there and its visits there; it keeps its records of what it did. Undo puts them back for 24 hours. To let Tallis work there as you again later, sign in to ${site} again.`
        : `You asked to sign Tallis out of ${site} and said yes. Tallis's browser is signed out of ${site}: it forgot that sign-in, your permission to work there and its visits there; it keeps its records of what it did. To let Tallis work there as you again, sign in to ${site} again.` });
      return send(response, 200, { ...(await view()), ...(deleted ? { deleted } : {}) });
    }
    // decision 27: the customer's answer to an "Allow?" card (the only way a new site is allowed in a run).
    if (request.method === "POST" && url.pathname === "/site/allow") {
      if (typeof access.answerAllow !== "function") throw new AccessError(404, "not found");
      const body = await readJson(request, 1024);
      return send(response, 200, await access.answerAllow({ requestId: body?.requestId, answer: body?.answer }));
    }
    // decision 27: forget a site Tallis only read for research (its row in "Read for research"). No browser work.
    if (request.method === "POST" && url.pathname === "/site/access/forget") {
      const site = (await readJson(request, 1024))?.site;
      if (typeof site !== "string" || !SITE.test(site) || !(await view()).research.some((row) => row.site === site)) throw new AccessError(404, "Tallis has not read that site.");
      access.history?.forget(site, ["research"]);
      return send(response, 200, await view());
    }
    return send(response, 404, { error: "not found" });
  } catch (error) {
    if (error instanceof AccessError) return send(response, error.status, { error: error.message });
    if (Number.isInteger(error?.statusCode)) throw error;
    return send(response, 500, { error: "Tallis could not finish this step. Try again." });
  }
}

// lane undo (7l): Undo of a Remove puts back the site's cookies (local storage, IndexedDB and caches were cleared and
// do not come back, so a site may ask for a sign-in again), its sign-in record, its allow and its visits. Never while
// the browser is in use; the browser slot is held while the cookies go back.
export function registerSiteAccessUndo(undo, { access, eventLog = null, liveOpen = () => false }) {
  undo.register("site_access", {
    restore: async ({ data }) => {
      const site = data?.site;
      if (typeof site !== "string" || !SITE.test(site)) throw new AccessError(400, "Not a site.");
      const busy = access.busy() ?? (liveOpen() ? "Your live screen is open." : null);
      if (busy) throw Object.assign(new AccessError(409, `${busy} Undo when it is done.`), { statusCode: 409 });
      const release = access.reserve();
      if (!release) throw Object.assign(new AccessError(409, "Tallis is working in its browser now. Undo when it is done."), { statusCode: 409 });
      try {
        if (Array.isArray(data.cookies) && data.cookies.length && typeof access.restoreCookies === "function") await access.restoreCookies(data.cookies.filter((c) => cookieOfSite(c.domain, site)));
      } catch {
        throw Object.assign(new AccessError(503, `Tallis could not put back its sign-in to ${site}. Try again.`), { statusCode: 503 });
      } finally { release(); }
      const all = access.signIns.read();
      if (data.signIn) { all[site] = data.signIn; access.signIns.write(all); }
      if (data.history && access.history) {
        const history = access.history.read();
        history[site] = { ...data.history, ...(history[site] ?? {}) };
        writePrivate(access.history.path, `${JSON.stringify(history)}\n`);
      }
      if (data.allow && access.allows) {
        const allows = access.allows.read();
        if (!allows[site]) { allows[site] = data.allow; writePrivate(access.allows.path, `${JSON.stringify(allows)}\n`); }
      }
      try { eventLog?.append({ type: "agent_message", text: `Tallis's sign-in to ${site} is back. If ${site} asks you to sign in, sign in once in the live screen.` }); } catch { /* the chat line is not the restore */ }
    },
  });
}

// Whether a cookie domain belongs to a site (the site's host or a subdomain of it).
const hostOf = (site) => site.replace(/:\d+$/, "");
export const cookieOfSite = (domain, site) => { const d = String(domain).replace(/^\./, "").toLowerCase(); const h = hostOf(site); return d === h || d.endsWith(`.${h}`); };
const pageOfSite = (pageUrl, site) => { try { const u = new URL(pageUrl); return u.protocol.startsWith("http") && cookieOfSite(u.hostname, site); } catch { return false; } };

// The browser side of Remove (review A2, A3): open pages on the site leave it (the agent's page goes to a blank page,
// any other tab on the site closes) after their session storage is cleared; every cookie of the site and its
// subdomains goes; the storage of every origin those cookies and pages named goes. Another site is never touched.
// Any failure throws: a half-done sign-out is never reported as done.
export async function signOutOfSite(context, page, site) {
  if (!SITE.test(site)) throw new AccessError(400, "Not a site.");
  const host = hostOf(site);
  const origins = new Set([`https://${host}`, `https://www.${host}`, ...(host === site ? [] : [`http://${site}`])]);
  for (const open of context.pages()) {
    const url = open.url();
    if (!pageOfSite(url, site)) continue;
    const origin = new URL(url).origin;
    origins.add(origin);
    const cdp = await context.newCDPSession(open);
    try { await cdp.send("DOMStorage.clear", { storageId: { securityOrigin: origin, isLocalStorage: false } }); } finally { await cdp.detach().catch(() => {}); }
    if (open === page) await open.goto("about:blank");
    else await open.close();
  }
  const cookies = (await context.cookies()).filter((c) => cookieOfSite(c.domain, site));
  for (const c of cookies) {
    origins.add(`https://${String(c.domain).replace(/^\./, "")}`);
    await context.clearCookies({ name: c.name, domain: c.domain, path: c.path });
  }
  const cdp = await context.newCDPSession(page);
  try {
    for (const origin of origins) await cdp.send("Storage.clearDataForOrigin", { origin, storageTypes: STORAGE_TYPES });
  } finally { await cdp.detach().catch(() => {}); }
  if ((await context.cookies()).some((c) => cookieOfSite(c.domain, site))) throw new Error("a cookie of the site is still there");
  return cookies.length;
}

// What the browser holds now, by site: a function over one read of its cookies (nothing read = nothing held).
export async function heldSites(context) {
  let cookies = [];
  try { cookies = context ? await context.cookies() : []; } catch { cookies = []; }
  return (site) => cookies.some((c) => cookieOfSite(c.domain, site));
}
