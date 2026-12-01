// docs-out lane (parity gap 10): an HTML document the agent wrote, printed to PDF with Chromium's own page.pdf() in the
// cell's browser. Each print gets a context of its own (never the customer's profile, tabs or sign-ins) that cannot
// reach the network: scripts off, offline, a data:-only Content-Security-Policy in the document itself, every request
// refused by a route and counted, and the hints that open a connection without a request (preconnect and the like)
// taken out first. A remote image or font is simply missing from the PDF; nothing is fetched.
//   - Paper: Letter where the customer's country uses it (config.country), else A4.
//   - Limits: PRINT_MAX_PAGES pages and PRINT_MAX_BYTES bytes; a slow print is stopped at PRINT_TIMEOUT_MS. A print
//     that fails says so in one line (PrintError.line), and nothing is saved.

export const PRINT_MAX_PAGES = 30;
export const PRINT_MAX_BYTES = 10 * 1024 * 1024;
export const PRINT_TIMEOUT_MS = 20_000;

// The countries that print on Letter (ISO 3166-1 alpha-2); everyone else on A4.
const LETTER_COUNTRIES = new Set(["US", "CA", "MX", "PH", "CL", "CO", "VE", "CR", "GT", "PA", "SV", "NI", "HN", "DO", "PR"]);
export const paperFor = (country) => (typeof country === "string" && LETTER_COUNTRIES.has(country.toUpperCase()) ? "Letter" : "A4");

const CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; media-src data:; form-action 'none'; base-uri 'none'";
// The address the document is served at (by the route below; nothing is ever sent there) and the proxy every socket
// of the print context is sent to: the discard port on loopback, which the cell's egress rule refuses to Chromium.
export const PRINT_URL = "http://print.invalid/document";
export const DEAD_PROXY = "http://127.0.0.1:9";
const HINTS = /<link\b[^>]*\brel\s*=\s*["']?[^"'>]*\b(?:preconnect|dns-prefetch|prefetch|prerender|preload|modulepreload)\b[^>]*>/gi;

export class PrintError extends Error {
  constructor(code, line) { super(line); this.code = code; this.line = line; }
}

// The document as printed: the policy first (after a doctype, so the page keeps its standards mode), hints out.
export function printable(html) {
  const body = String(html).replace(HINTS, "");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${CSP}">`;
  const doctype = body.match(/^\s*<!doctype[^>]*>/i);
  return doctype ? `${doctype[0]}${meta}${body.slice(doctype[0].length)}` : `<!doctype html>${meta}${body}`;
}

// A PDF's page count, from Chromium's page objects.
export const pdfPages = (pdf) => (pdf.toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g) ?? []).length;

// Prints one document. `browser`: a Playwright Browser (the cell's, over CDP). Returns { pdf, pages, paper, refused }:
// `refused` lists every address the page tried to load; each was refused before any connection.
export async function printHtml({ browser, html, country = null, proxyServer = DEAD_PROXY, timeoutMs = PRINT_TIMEOUT_MS, maxPages = PRINT_MAX_PAGES, maxBytes = PRINT_MAX_BYTES }) {
  if (!browser) throw new PrintError("no_browser", "The PDF could not be made: the browser is not running.");
  const paper = paperFor(country);
  const refused = [];
  let context = null;
  let stopped = false;
  let timer;
  // Closing never holds the answer up for long (Codex review 1): a close that hangs is left to finish on its own.
  const close = () => { const c = context; return c ? Promise.race([c.close().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2_000).unref?.())]) : Promise.resolve(); };
  const work = (async () => {
    const made = await browser.newContext({
      javaScriptEnabled: false, offline: true, serviceWorkers: "block", acceptDownloads: false,
      // A proxy no socket reaches: a connection Chromium opens before any request (a navigation's early connect) goes
      // there, never to the address in the document, and no name is looked up.
      proxy: { server: proxyServer, bypass: "<-loopback>" },
    });
    context = made;
    // The watchdog fired while the context was being made: close it, print nothing.
    if (stopped) { void close(); throw new PrintError("timeout", "The PDF could not be made: printing took too long."); }
    let served = false;
    context.on("request", (request) => { const url = request.url(); if (url !== PRINT_URL && !url.startsWith("data:")) refused.push(url); });
    // The document itself, once, with the policy as a header; every other request is refused.
    await context.route("**/*", (route) => {
      const first = !served && route.request().url() === PRINT_URL && route.request().isNavigationRequest();
      if (first) served = true;
      return (first ? route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", headers: { "content-security-policy": `${CSP}; sandbox` }, body: printable(html) })
        : route.abort("blockedbyclient")).catch(() => {});
    });
    await context.routeWebSocket(() => true, (ws) => { ws.close().catch(() => {}); });
    const page = await context.newPage();
    await page.goto(PRINT_URL, { waitUntil: "load", timeout: timeoutMs });
    const pdf = await page.pdf({ format: paper, printBackground: true, margin: { top: "16mm", bottom: "16mm", left: "16mm", right: "16mm" } });
    return pdf;
  })();
  const watchdog = new Promise((_, reject) => { timer = setTimeout(() => { stopped = true; void close(); reject(new PrintError("timeout", "The PDF could not be made: printing took too long.")); }, timeoutMs); });
  let pdf;
  try {
    pdf = await Promise.race([work, watchdog]);
  } catch (error) {
    work.catch(() => {});
    if (error instanceof PrintError) throw error;
    throw new PrintError("print_failed", "The PDF could not be made.");
  } finally {
    clearTimeout(timer);
    stopped = true;
    await close();
  }
  if (pdf.length > maxBytes) throw new PrintError("too_big", `The PDF could not be made: it is over ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  const pages = pdfPages(pdf);
  if (pages > maxPages) throw new PrintError("too_long", `The PDF could not be made: it has ${pages} pages, more than ${maxPages}.`);
  return { pdf, pages, paper, refused };
}
