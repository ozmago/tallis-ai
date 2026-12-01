// proxy-fallback lane: the access survey again, each site direct and then through the rented home address. Run by the
// integrator inside a cell that has the key (never from a lane), GET only: every other request is refused here, nothing
// is clicked or typed, and both browser contexts are fresh (no cookie of the customer's profile).
//
//   node /app/cell/server/rented-survey.mjs --sites https://a/,https://b/ [--cdp 9222] [--key /run/secrets/rented_credential]
//
// The sites are data the integrator passes (decision 50: no site list in code); the last survey's list is in
// hosts/shared-server/README.md. Prints one line per site and way: the HTTP status of the page, whether it shows a
// security check, its size, and the bytes the rented way moved. Never the key, never page text.
import { chromium } from "playwright-core";
import { readRentedCredential, sessionOf } from "./rented-address.mjs";

const CHECK = /captcha|verify you are (?:a )?human|are you a robot|security check|unusual traffic|verifica que eres humano|access denied|just a moment|pardon our interruption|request unsuccessful/i;

const arg = (name, fallback) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : fallback; };

export async function survey({ browser, credential, sites, bypass, log = (line) => console.log(line), timeoutMs = 25_000 }) {
  const rows = [];
  for (const url of sites) {
    const site = new URL(url).host;
    for (const way of ["direct", "rented"]) {
      if (way === "rented" && !credential) continue;
      const session = sessionOf("survey", site);
      const fill = (s) => s.replaceAll("{session}", session);
      const context = await browser.newContext(way === "rented" ? {
        proxy: { server: credential.server, ...(credential.username ? { username: fill(credential.username) } : {}),
          ...(credential.password ? { password: fill(credential.password) } : {}), ...(bypass ? { bypass } : {}) },
      } : {});
      let bytes = 0;
      context.on("requestfinished", (req) => { void req.sizes().then((s) => { bytes += s.requestHeadersSize + s.requestBodySize + s.responseHeadersSize + s.responseBodySize; }, () => {}); });
      await context.route("**/*", (route) => (["GET", "HEAD"].includes(route.request().method()) ? route.continue() : route.abort("blockedbyclient")).catch(() => {}));
      const row = { site, way, status: null, check: false, chars: 0, bytes: 0, error: null };
      try {
        const page = await context.newPage();
        const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
        await page.waitForTimeout(1500);
        row.status = res?.status() ?? null;
        const text = await page.evaluate(() => `${document.title}\n${document.body?.innerText ?? ""}`).catch(() => "");
        row.check = CHECK.test(text.slice(0, 5000)) && text.length < 20_000;
        row.chars = text.length;
      } catch (error) {
        row.error = String(error?.message ?? error).split("\n")[0].slice(0, 100);
      }
      await new Promise((r) => setTimeout(r, 300));
      row.bytes = bytes;
      await context.close().catch(() => {});
      rows.push(row);
      log(`${site.padEnd(24)} ${way.padEnd(6)} ${row.error ? `error ${row.error}` : `HTTP ${row.status}${row.check ? " security-check" : ""} ${row.chars} chars`}${way === "rented" ? ` ${(row.bytes / 1e6).toFixed(2)} MB` : ""}`);
    }
  }
  return rows;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const sites = arg("--sites", "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!sites.length) {
    console.error("usage: node rented-survey.mjs --sites https://a/,https://b/ [--cdp 9222] [--key /run/secrets/rented_credential]");
    process.exit(2);
  }
  const credential = readRentedCredential(arg("--key", "/run/secrets/rented_credential"), { allowLoopback: !!arg("--bypass", ""), log: (l) => console.error(l) });
  if (!credential) console.error("no rented address key: only the direct way is surveyed");
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${Number(arg("--cdp", "9222"))}`);
  try {
    const rows = await survey({ browser, credential, sites, bypass: arg("--bypass", "") || undefined });
    const refusedDirect = rows.filter((r) => r.way === "direct" && (r.check || [403, 429, 503].includes(r.status ?? 0) || r.error)).map((r) => r.site);
    const rentedOk = rows.filter((r) => r.way === "rented" && refusedDirect.includes(r.site) && !r.check && !r.error && (r.status ?? 0) < 400).map((r) => r.site);
    const mb = rows.filter((r) => r.way === "rented").reduce((n, r) => n + r.bytes, 0) / 1e6;
    console.log(`refused direct: ${refusedDirect.length}; of those answered through the rented address: ${rentedOk.length} (${rentedOk.join(", ") || "none"}); rented total ${mb.toFixed(2)} MB`);
  } finally {
    await browser.close().catch(() => {});
  }
}
