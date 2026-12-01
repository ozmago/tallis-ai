// first-minute (2026-10-15, BUGS R-SC4): the cell's Chromium speaks the customer's language: Accept-Language and
// navigator.language. At each start /opt/tallis/bin/start-chromium takes it from /run/tallis-locale/language, else from the
// entrypoint (the same rule on the files it found at boot). A language change (Settings, or the language a device reports
// before any pick) applies at the browser's next start: when it differs from the one the browser started with, the cell
// restarts the browser as soon as nothing uses it (no job holds it, the customer's own screen is not open), never under
// a run or the customer's hands: the agent host keeps every browser place shut while it restarts (restBrowser), and
// each run's tools reconnect to the new browser (reconnectingTools). Its sign-ins stay (the profile is kept); its open
// tabs close.
import { execFile } from "node:child_process";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";

import { customerLanguage, DEFAULT_LANGUAGE } from "./browser-locale.mjs";

export const LOCALE_DIR = "/run/tallis-locale";
const SUPERVISOR = ["--configuration", "/etc/supervisor/supervisord.conf"];
const execFileAsync = promisify(execFile);

export async function supervisorRestartChromium({ exec = execFileAsync } = {}) {
  await exec("supervisorctl", [...SUPERVISOR, "restart", "chromium"], { encoding: "utf8", timeout: 60_000 });
}

export class BrowserLanguage {
  // languages: the LanguageStore; recordLanguage: config.language; idle(): nothing uses the browser now; restart(): the
  // browser starts again (it then reads the file).
  constructor({ languages, recordLanguage, idle, restart = supervisorRestartChromium, dir = LOCALE_DIR, retryMs = 15_000, log = () => {} }) {
    Object.assign(this, { languages, recordLanguage, idle, restart, dir, retryMs, log });
    this.timer = null;
    this.restarting = false;
    // The browser started with the language the same rule gives on the same file (the entrypoint ran it at boot).
    this.running = this.wanted();
  }

  wanted() { return customerLanguage(this.languages.get(), this.recordLanguage) ?? DEFAULT_LANGUAGE; }

  // After any language change: the file for the next start, and a restart when the browser's language is not it.
  changed() {
    const want = this.wanted();
    mkdirSync(this.dir, { recursive: true });
    const file = join(this.dir, "language");
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(temporary, `${want}\n`, { mode: 0o644 });
    renameSync(temporary, file);
    this.settle();
    return want;
  }

  // A restart when one is due and nothing uses the browser; else a look again later.
  settle() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.restarting || this.wanted() === this.running) return;
    if (!this.idle()) { this.timer = setTimeout(() => this.settle(), this.retryMs); this.timer.unref?.(); return; }
    const want = this.wanted();
    this.restarting = true;
    // restart() answers false when a job took the browser after all (the agent host's hold refused): a look again later.
    Promise.resolve().then(() => this.restart()).then(
      (done) => { if (done !== false) { this.running = want; this.log(`browser language: ${want}`); } },
      (error) => { this.log(`browser language: the browser did not restart (${error?.message ?? "unknown"})`); },
    ).finally(() => {
      this.restarting = false;
      if (this.wanted() !== this.running) { this.timer = setTimeout(() => this.settle(), this.retryMs); this.timer.unref?.(); }
    });
  }

  stop() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
}
