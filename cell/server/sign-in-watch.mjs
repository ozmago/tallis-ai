// agent-honest item 2: a site the customer signs in to in the live screen outside a run shows in Access at once, not
// only after Tallis's next verified action there.
//
// While the customer holds the live screen and no run drives the browser, each tab is watched. A sign-in there is the
// same evidence a hand-back after a help request is (access.mjs, handbackAt): on one tab, a page of a site that shows a
// password box, then a request that sends something to that site (a form or a script's POST), then a page of the same
// site that shows none, AND a cookie the site's server set (httpOnly: no page script can set one) that is new or changed
// since the password page (Codex review 5: a telemetry POST and a link home, or a failed sign-in that lands on an error
// page, change no session cookie). Jev post_then_page at 0.28: my call, the stricter one. Any moment the customer does
// not hold the screen, or a run drives, drops what was seen; the write checks again (Codex review 6). The row's status
// still needs the browser to hold the site's cookies (access.mjs siteStatus). Reads only: the page is asked whether it
// shows a password box, and the browser for the site's cookies.
import { siteKeyOf } from "../../packages/broker/src/site-stop.ts";

const QUIET_MS = 600;
// A form a script shows after load (Codex review 7) is seen by a second look this long after load.
const LATE_LOOK_MS = 2000;
const SENDS = new Set(["document", "xhr", "fetch"]);
const READS = new Set(["GET", "HEAD", "OPTIONS"]);

// In the page: does it show a password box? (page-walls' rule: a hidden one does not count.)
function shownPassword() {
  return Array.from(document.querySelectorAll("input[type=password]")).some((e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden");
}

export class SignInWatch {
  // signIns: access.mjs SiteSignIns. active(): the customer holds the live screen and no run drives the browser.
  constructor({ signIns, active, quietMs = QUIET_MS, lateMs = LATE_LOOK_MS, siteOf = siteKeyOf }) {
    this.signIns = signIns;
    this.active = active;
    this.quietMs = quietMs;
    this.lateMs = lateMs;
    this.siteOf = (url) => { try { return siteOf(url); } catch { return null; } };
    this.pages = new WeakSet();
    this.contexts = new WeakSet();
  }

  // Every tab of a browser context, now and later (a tab the customer opens in the pane too).
  context(context) {
    if (!context || this.contexts.has(context)) return;
    this.contexts.add(context);
    for (const page of context.pages?.() ?? []) this.page(page);
    context.on?.("page", (page) => this.page(page));
  }

  page(page) {
    if (!page || this.pages.has(page)) return;
    this.pages.add(page);
    let pending = null;          // { site, sent, cookies }: this tab showed a password box of `site`
    const timers = new Set();
    // The server-set cookies of the page's address, as "name=value" (never kept past this tab's watch, never written).
    const serverCookies = async () => {
      const all = await page.context().cookies(page.url());
      return new Set(all.filter((c) => c.httpOnly).map((c) => `${c.name}=${c.value}`));
    };
    const stillOn = () => { if (this.safeActive()) return true; pending = null; return false; };
    const look = async () => {
      if (!stillOn()) return;
      const site = this.siteOf(page.url());
      if (!site) return;
      let password;
      try { password = await page.evaluate(shownPassword); } catch { return; }
      if (typeof password !== "boolean" || this.siteOf(page.url()) !== site || !stillOn()) return;
      if (password) {
        if (pending?.site === site && !pending.sent) return;
        const was = pending;
        let cookies;
        try { cookies = await serverCookies(); } catch { return; }
        // zero-flakes: two looks of one password page both read cookies; on a slow browser the second read ended after
        // the sign-in was sent and replaced the first look's (sent, with the old cookies) by the new session's.
        if (stillOn() && pending === was) pending = { site, sent: false, cookies };
        return;
      }
      if (pending?.site !== site || !pending.sent) return;
      const seen = pending;
      let now;
      try { now = await serverCookies(); } catch { return; }
      if (!stillOn() || pending !== seen) return;
      if (![...now].some((c) => !seen.cookies.has(c))) return;
      try { this.signIns.note({ site, kind: "other", afterHelp: true }); } catch { /* Access shows it at the next look */ }
      pending = null;
    };
    const after = (ms) => {
      const timer = setTimeout(() => { timers.delete(timer); void look(); }, ms);
      timer.unref?.();
      timers.add(timer);
    };
    let quiet = null;
    const soon = () => {
      if (quiet) { clearTimeout(quiet); timers.delete(quiet); }
      quiet = setTimeout(() => { timers.delete(quiet); quiet = null; void look(); }, this.quietMs);
      quiet.unref?.();
      timers.add(quiet);
    };
    const sends = (request) => !READS.has(request.method()) && SENDS.has(request.resourceType()) && this.siteOf(request.url()) === pending?.site;
    page.on("request", (request) => {
      try { if (pending && sends(request) && stillOn()) pending.sent = true; } catch { /* a request of a closed tab */ }
    });
    // A script's sign-in changes the page without a navigation (Codex review 7): look again when its send is answered.
    page.on("requestfinished", (request) => { try { if (pending?.sent && sends(request)) soon(); } catch { /* a closed tab */ } });
    page.on("framenavigated", (frame) => { try { if (frame === page.mainFrame()) soon(); } catch { /* a closed tab */ } });
    page.on("load", () => { soon(); after(this.lateMs); });
    page.on("close", () => { for (const timer of timers) clearTimeout(timer); timers.clear(); });
    soon();
  }

  safeActive() { try { return this.active() === true; } catch { return false; } }
}
