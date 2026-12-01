import { tallisAgentProcessOn } from "./runtime.mjs";
import { BrowserWatchdog } from './browser-watchdog.mjs';
import { randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { listenRuntimeWaits } from "./runtime-waits.mjs";
import { connect as netConnect } from "node:net";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";

import { featureFlags, flagOn } from "./flags.mjs";
import { isAgentCredential, keyIdOf, parseVerifyKey, readBearer, revocationIdOf, SessionRevocations, signCustomerSession, signInKeyMap, verifyCustomerSession } from "./auth.mjs";
import { SessionRegistry, deviceLabel, revokeAll } from "./session-registry.mjs";
import { checkControlPlaneOrigin } from "./sign-in-config.mjs";

export { checkControlPlaneOrigin };
import { brokerUnavailable, openCellAgentHost } from "./agent-host.mjs";
import { AGENT_SOCKET } from "./agent-services.mjs";
import { LiveSessionManager } from "./live-session.mjs";
import { BrowserWindows, SCREEN, connectBrowser, dnsOffline, wantedSize } from "./browser-window.mjs";
import { acceptWebSocket, attachWhileOpen, clearPhoneState, ScreencastSession } from "./screencast.mjs";
import { xScreen } from "./browser-prompt.mjs";
import { castViewHtml } from "./screencast-page.mjs";
import { LoginCodes, LoginLimiter, SESSION_TTL_SECONDS, loginClient, trustedProxies } from "./login-codes.mjs";
import { FeedbackNotes, FounderInbox } from "./feedback.mjs";
import { checkNotifyToken, isPushRoute, openPushNotices, PushClient, pushRoute } from "./push.mjs";
import { openRetention } from "./retention.mjs";
import { isTelegramRelayRoute, isTelegramSettingsRoute, openTelegramRelay, TelegramLinks, telegramSettingsRoute } from "./telegram.mjs";
import { openCellMail } from "./mail.mjs";
import { keyCreditProbe } from "./credit.mjs";
import { keyProxyOf, waitForToken } from "./key-proxy.mjs";
import { checkMailConfig, checkProvisionerUrl, parseMailCredential, readPrivateCredential, readProvisionToken } from "./mail-config.mjs";
import { MAX_BATCH_BYTES, SessionRecordings } from "./recordings.mjs";
import { siteKeyOf } from "../../packages/broker/src/site-stop.ts";
import { accessRoute } from "./access.mjs";
import { customerSiteRoute, isCustomerSiteRoute, isPublicSiteRoute, publicSiteRoute, SiteConnect } from "./site-connect.mjs";
import { cellAccount, customerAccountRoute, isCustomerAccountRoute, isPublicAccountRoute, publicAccountRoute } from "./account-connect.mjs";
import { cellConnectors, customerConnectorRoute, isCustomerConnectorRoute, isPublicConnectorRoute, publicConnectorRoute } from "./connectors.mjs";
import { BrainStore, brainRoute, isBrainRoute } from "./brain.mjs";
import { TableStore, isTablesRoute, tablesRoute } from "./tables.mjs";
import { MemoryStore } from "./memory.mjs";
import { ForgetLog, applyForgetLog } from "./forget-log.mjs";
import { isMemoryImportRoute, memoryImportRoute, MemoryImports } from "./import-elsewhere.mjs";
import { cleanReason } from "./reject-reason.mjs";
import { FileStore, filesRoute, isFilesRoute, view as fileView } from "./files.mjs";
import { SavePdfError, savePdfToFiles, selectedPageForPdf } from "./save-pdf.mjs";
import { FILE_MAX_BYTES, FILE_MAX_COUNT, FilePicker } from "./file-picker.mjs";
import { filePickerPage } from "./file-picker-page.mjs";
import { isProofRoute, proofRoute } from "./proofs.mjs";
import { callsRoute, isCallsRoute } from "./phone-routes.mjs";
import { isShareRoute, ShareLinks, shareRoute, stopAllShares } from "./share-result.mjs";
import { isOutcomeRoute, OutcomeSignals, outcomeRoute, weekOutcomes } from "./outcome-signals.mjs";
import { AGENT_ID, agentsRoute, isAgentsRoute } from "./agents.mjs";
import { isModelChoiceRoute, modelChoiceRoute } from "./model-choice.mjs";
import { LookStore, isLookPublicRoute, isLookRoute, lookRoute } from "./look.mjs";
import { LANGUAGE_ROUTE, LanguageStore, languageRoute } from "./language.mjs";
import { BrowserLanguage, supervisorRestartChromium } from "./browser-language.mjs";
import { html, i18n as cellI18n, i18nOf, js, languageOf, languageReader, localizeBody, localizeEvent, setResponseLanguage } from "./i18n.mjs";
import { ReviewAskStore, isReviewAskRoute, reviewAskRoute } from "./review-ask.mjs";
import { WeekCardStore, isWeekRoute, weekRoute } from "./week.mjs";
import { EllisAskStore, automationAgents, cohortUse, ellisRoute, ellisView, isEllisRoute } from "./ellis-ask.mjs";
import { isRoutinesRoute, routinesRoute } from "./routines.mjs";
import { isShowRoute, showRoute } from "./show-me.mjs";
import { CHAT_ID, chatsRoute, isChatsRoute } from "./chats.mjs";
import { isOldChatsRoute, OldChatsArchive, oldChatsRoute } from "./old-chats.mjs";
import { ExportTickets, exportAllRoute, exportDownloadRoute, isExportAllRoute, isExportDownloadRoute } from "./export-all.mjs";
import { DATA_ROOT, accountClosed, finishDeleteAll, isYourDataRoute, yourDataRoute } from "./your-data.mjs";
import { SelfReports, openSelfReports } from "./self-reports.mjs";
import { afterRunSuggestions, continueCards, emptySuggestions, firstPrefill } from "./suggestions.mjs";
import { welcomeMissionFor } from "./mission.mjs";
import { emptyCards, noteStarterTap, starterJob, startStarters } from "./starters.mjs";
import { isUndoRoute, UndoBin, undoRoute } from "./undo.mjs";
import { undoable } from "./undo-kinds.mjs";
import { registerSiteAccessUndo } from "./access.mjs";
import { isVoiceRoute, voiceRoute } from "./voice.mjs";
import { RunWatch } from "./run-watch.mjs";
import { ActionWatch } from "./action-watch.mjs";
import { livePageReader, pageLook, pasteChars, pasteChecker, pasteMenu, plainCount, sha256 } from "./live-page.mjs";
import { ASIDE_TABS, LINK_MAX, LINK_WORDS, linkOnSite, openMailLink } from "./mail-link.mjs";

const MAX_BODY_BYTES = 1024 * 1024;
const execFileAsync = promisify(execFile);
const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

export function validateRuntimeSecrets(secrets) {
  const validated = {};
  for (const [name, value] of Object.entries(secrets)) {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (Buffer.byteLength(trimmed, "utf8") < 32) {
      throw new Error(`${name} must contain at least 32 bytes`);
    }
    validated[name] = trimmed;
  }
  if (validated.agentCredential === validated.customerSessionKey) {
    throw new Error("agentCredential and customerSessionKey must differ");
  }
  return validated;
}

export function readLiveViewInactivitySeconds(value) {
  if (value === undefined) return 600;
  const seconds = Number(value);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) {
    throw new Error("TALLIS_TEST_LIVE_EXPIRY_SECONDS must be an integer from 1 through 600");
  }
  return seconds;
}

// i18n-es: a customer-visible `error` goes out in the customer's language (the response's, set per request).
// live-browser lane (st-muse-pause-live): the customer's own input on the live screen this recently means they use it.
export const LIVE_HOLD_MS = 60_000;
// live-browser lane: a pick from our own file picker, as base64 in JSON (4/3 of the bytes, and room for the names).
const FILE_BODY_MAX_BYTES = Math.ceil(FILE_MAX_BYTES * 4 / 3) + 64 * 1024;

function sendJson(response, status, value) {
  const body = JSON.stringify(localizeBody(response, value));
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  response.end(body);
}

// i18n-es: `shown` is the event as the chat shows it (its fixed words in the customer's language); the log keeps its own.
function sendEvent(response, event, shown = event) {
  if (response.writableEnded || response.destroyed) return;
  response.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(shown)}\n\n`);
}

async function readJson(request, maxBytes = MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error("request body too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch {
    const error = new Error("invalid JSON");
    error.statusCode = 400;
    throw error;
  }
}

// POST /login/handoff's form body (sign-in slice 1): application/x-www-form-urlencoded only, at most 8 KB.
async function readForm(request, maxBytes = 8192) {
  const type = String(request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) {
      const error = new Error("request body too large");
      error.statusCode = 413;
      throw error;
    }
    chunks.push(chunk);
  }
  if (type !== "application/x-www-form-urlencoded") return null;
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

// The pages POST /login/handoff answers: never framed, never cached, never a referrer. The success page stores the
// session where the chat reads it (tallis.customerSession) and replaces the location, so Back never returns here.
const HANDOFF_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
};

function sendHandoffPage(response, status, { nonce = null, session = null } = {}) {
  const script = session === null ? ""
    : `<script nonce="${nonce}">try{localStorage.setItem("tallis.customerSession",${JSON.stringify(session).replace(/</g, "\\u003c")})}catch(e){}location.replace("/")</script>`;
  const words = i18nOf(response);
  const lang = languageOf(response);
  // first-login: a failed sign-in has its one next step here (the chat's own address sends the person on to sign in),
  // not "go back to" a page they must find; readable on a phone.
  const text = `<p>${html(words.t(lang, session === null ? "handoff.failed" : "handoff.signingIn"))}</p>${session === null ? `<p><a href="/">${html(words.t(lang, "handoff.again"))}</a></p>` : ""}`;
  const body = `<!doctype html><html lang="${words.pageLang(lang)}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="referrer" content="no-referrer"><title>Tallis</title>${text}${script}</html>`;
  response.writeHead(status, {
    ...HANDOFF_HEADERS,
    "content-security-policy": `default-src 'none'; ${nonce ? `script-src 'nonce-${nonce}'; ` : ""}base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function probeUrl(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1500) });
    return response.ok;
  } catch {
    return false;
  }
}

function defaultChromiumProbe() {
  return probeUrl("http://127.0.0.1:9222/json/version");
}

function defaultLiveViewProbe() {
  const port = process.env.TALLIS_LIVE_VIEW_PORT ?? "7201";
  return new Promise((resolveProbe) => {
    const socket = netConnect(Number(port), "127.0.0.1");
    const finish = (value) => {
      socket.destroy();
      resolveProbe(value);
    };
    socket.setTimeout(1500, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

// lane agent-drivable: what a test login (scope "agent-test", auth.mjs) may do: read anything the chat reads, send a
// message, stop, cancel or retry a job, watch the live screen without input, mark notices seen, and log out. Any other
// change (a card's answer, the live screen with input, the browser's address, Memory, settings, deletes) waits for the
// customer: refused here, so a route a later lane adds is refused too until it is named.
const AGENT_TEST_WRITES = new Set(["/chat", "/chat/stop", "/chat/stop-job", "/chat/stop-all", "/chat/cancel", "/chat/retry",
  "/live/watch", "/notices/seen", "/logout"]);
export function agentTestMay(method, pathname) {
  return method === "GET" || method === "HEAD" || (method === "POST" && AGENT_TEST_WRITES.has(pathname));
}

// loop-self-bugs: the switch "Send problem reports" (Settings, Data). GET -> { on }; PUT { on: boolean } -> 204.
export const PROBLEM_REPORTS_ROUTE = "/settings/problem-reports";

export function isCustomerRoute(pathname) {
  return pathname === "/chat"
    || pathname === "/chat/cancel"   // parallel-jobs: cancel a queued request
    || pathname === "/chat/relationships"
    || pathname === "/chat/checkpoint"
    || pathname === "/chat/continue"
    || pathname === "/chat/stop"     // stuck-jobs: stop a job that waits on a card
    || pathname === "/chat/opened"   // onboarding-mission (blank-slate OM5): the chat came into view (an event, no text)
    || pathname === "/chat/stop-all" // no-surprise-bills: stop every job going and cancel every request waiting
    || pathname === "/chat/stop-job" // browser-jobs: stop one job going (its status line's Stop); the others go on
    || pathname === "/chat/retry"    // send-once: Try again on a message that was not sent
    || /^\/contacts\/[^/]+\/(use|dismiss)$/.test(pathname) // drive-it slice 3: a contact card's Use and Not this person
    || /^\/chat\/private-asks\/pask_[a-z0-9]{6,40}$/.test(pathname) // privacy-guard: the one tap answer to a private_ask card
    || isAgentsRoute(pathname)       // named-agents: list, start, rename and delete (hide) the customer's agents
    || isModelChoiceRoute(pathname)  // model-choice: the models an agent may pick, the customer's own model key
    || isLookRoute(pathname)         // make-it-yours: the cell's name, color and mark (/chat/look, /chat/look/shuffle)
    || isReviewAskRoute(pathname)    // review-ask: the one review line after the 3rd finished job (/chat/review-ask)
    || isWeekRoute(pathname)         // weekly-summary: the "Your week" card (/chat/week, /chat/week/seen)
    || isEllisRoute(pathname)        // cohorts: the one disappointment question after two active weeks (/chat/ellis)
    || isRoutinesRoute(pathname)     // follow-ups: Cancel on a check back that waits
    || isShowRoute(pathname)         // show-me-once: record the customer's steps (/chat/show), their saved skills (/chat/skills)
    || isOldChatsRoute(pathname)     // 7k: old chats from other assistants: upload, confirm, search, delete
    || isUndoRoute(pathname)         // 7l (lane undo): Recently deleted, and Undo
    || isExportAllRoute(pathname)    // Download everything: one zip of the customer's data (under /chat/: the front door passes it)
    || isYourDataRoute(pathname)     // lane trust (7o): Delete everything and the access log (under /settings/)
    || isVoiceRoute(pathname)        // lane voice (7u): a held voice note into text for the box (under /chat/)
    || pathname === "/events"
    || pathname === "/help"
    || pathname === "/live/open"
    || pathname === "/live/watch"    // chat-split: a watch-only live session
    || pathname === "/browser/tabs" || pathname === "/browser/nav" // pane-direct: the pane's own tabs and address line
    || pathname === "/browser/link"  // magic-link: Paste link, a sign-in link from the person's mail into the waiting tab
    || pathname === "/browser/pdf"   // save-files F2: Save as PDF of the tab shown, into Files
    || pathname === "/browser/view"  // agent-browsers: the agent the chat looks at; the live screen shows its tab
    || pathname === "/live/pause" || pathname === "/live/resume"     // pane-direct: the customer pauses the run, and lets it go on
    || pathname === "/live/stop-hold" // b31: the paused card's Stop (ends the hold, runs nothing)
    || pathname === "/live/point"    // point-at-page: the element under the customer's point in the pane
    || pathname === "/help/handback"
    || pathname === "/logout"
    || pathname === "/sessions"        // sign-in slice 1: this customer's devices
    || pathname === "/sessions/revoke" // sign-in slice 1: log out one device or all others
    || pathname.startsWith("/broker/") // one-tap-job: /broker/plan-answer (the plan card's one tap), /broker/report-answer
    || pathname.startsWith("/mail/")   // 7c: the customer's view of one mail
    || pathname === "/feedback"    // beta-kit: the chat's feedback button
    || pathname === "/notices/seen" // notices: the last event a visible chat showed
    || pathname === "/plan" || pathname === "/plan/upgrade" // plans: the usage meter, and the beta-credit upgrade
    || pathname === "/memory" || pathname.startsWith("/memory/")  // 7e: the customer's memory
    || pathname === "/orders" || pathname.startsWith("/orders/")  // shopping: the customer's confirmed orders
    || isBrainRoute(pathname)                                     // 7g: the customer's brain (pages, export, import)
    || isTablesRoute(pathname)                                    // 7h: the customer's tables
    || pathname === "/onboarding"                                 // 7e: the welcome
    || pathname === "/suggestions" || pathname.startsWith("/suggestions/") // 7e: cards and chips
    || pathname === "/settings/suggestions"                       // 7e: Suggestions on/off
    || pathname === PROBLEM_REPORTS_ROUTE                         // loop-self-bugs: Send problem reports on/off (Data)
    || pathname === LANGUAGE_ROUTE                                // i18n-es: the customer's language (Settings)
    || isPushRoute(pathname)                                      // 7q: Notifications on/off, devices
    || isTelegramSettingsRoute(pathname)                          // lane telegram: link code, status, unlink
    || pathname === "/recording"   // debug-replay: the chat's session recording, when the config turns it on
    || isProofRoute(pathname)       // proof lane (7t): the picture that shows an action was done
    || isCallsRoute(pathname)       // lane phone-calls: the live line, a call's transcript, End call (under /chat/)
    || isShareRoute(pathname)       // share-result: a done job's steps as a link on the sign-in site (preview, make, list, revoke)
    || isOutcomeRoute(pathname)     // outcome-signals: Copy, Download and Share taps as counts (/chat/outcome)
    || isFilesRoute(pathname)       // files lane: the customer's files (upload, list and search, bytes, rename, delete)
    || isCustomerSiteRoute(pathname) // wp-skills slice 2: connect, check and disconnect the customer's shop
    || isCustomerAccountRoute(pathname) // google-connect: connect and disconnect the calendar and files
    || isCustomerConnectorRoute(pathname); // mcp-client: connected apps (connect, add by address, disconnect, call cards)
}

function readCookie(request, name) {
  const cookie = request.headers.cookie;
  if (typeof cookie !== "string") return null;
  for (const part of cookie.split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=") || null;
  }
  return null;
}

async function defaultRotateVncCredential() {
  const { stdout } = await execFileAsync("/opt/tallis/bin/rotate-vnc-credential", [], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const credential = stdout.trim();
  if (credential.length === 0) throw new Error("VNC credential rotation returned no credential");
  return credential;
}

// chat-split: the watch-only VNC server (its own process, -viewonly) runs only while a watch session is
// open. Start: a new view-only secret, then the server starts. Stop: the server stops and the secret is
// replaced. Neither touches the control server or its secret.
async function defaultStartWatchCredential() {
  const { stdout } = await execFileAsync("/opt/tallis/bin/rotate-vnc-credential", ["watch-start"], {
    encoding: "utf8",
    timeout: 10_000,
  });
  const credential = stdout.trim();
  if (credential.length === 0) throw new Error("watch credential start returned no credential");
  return credential;
}

async function defaultStopWatchCredential() {
  await execFileAsync("/opt/tallis/bin/rotate-vnc-credential", ["watch-stop"], { encoding: "utf8", timeout: 10_000 });
}

// The live pages (control and watch): their own inline script and styles, the cell's noVNC files, and
// framed only by this origin's own pages (chat-split: the chat shows them in its right pane).
const LIVE_PAGE_HEADERS = Object.freeze({
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "content-security-policy": "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'self'",
  "x-frame-options": "SAMEORIGIN",
});

// native-pane (decision 17), in both live pages: the page tells the cell how large its frame is
// (POST .../size, again when the frame changes and every few seconds), the cell sizes the browser window
// to it when it may, and the page then shows exactly the part of the screen that holds the web page,
// 1 to 1. When the window has another size (a run is working, or the frame is larger than the screen),
// that part is scaled down to fit, never up. Without an answer the whole screen is shown to fit, as
// before. `stopped` and `zoomed` are the page's own; `rfb` is its connection.
function fitScript(assetBase) {
  return `
    const box = document.getElementById("screen");
    let pageRect = null;
    let sizeTimer = null;
    // The browser has a smallest width of its own. A narrower frame (a phone) then shows the page scaled
    // down, so it asks for a page that much taller: the scaled picture fills the frame.
    let taller = 1;
    let shown = "";
    const applyView = (force) => {
      if (!rfb) return;
      const d = rfb._display;
      if (!pageRect || !d || typeof d.viewportChangeSize !== "function") {
        rfb.clipViewport = false; rfb.scaleViewport = true;
        canvasObserver.takeRecords();
        document.body.dataset.fit = "screen";
        return;
      }
      const full = zoomed();
      // Nothing changed since the view was set: it stays as it is (a page dragged with Move screen keeps
      // its place through the regular size checks).
      const key = [pageRect.x, pageRect.y, pageRect.width, pageRect.height, box.clientWidth, box.clientHeight, full].join(",");
      if (!force && key === shown && document.body.dataset.fit === "page") return;
      shown = key;
      rfb.scaleViewport = false;
      rfb.clipViewport = true;
      const scale = full ? 1 : Math.min(1, box.clientWidth / pageRect.width, box.clientHeight / pageRect.height);
      try {
        d.viewportChangeSize(full ? Math.min(pageRect.width, box.clientWidth) : pageRect.width, full ? Math.min(pageRect.height, box.clientHeight) : pageRect.height);
        d.viewportChangePos(-100000, -100000);
        d.viewportChangePos(pageRect.x, pageRect.y);
        d.scale = scale;
      } catch (e) {}
      document.body.dataset.fit = "page";
      document.body.dataset.scale = String(Math.round(scale * 1000) / 1000);
      document.body.dataset.page = pageRect.width + "x" + pageRect.height;
      document.body.dataset.origin = pageRect.x + "," + pageRect.y;
      // Public noVNC setters resize the canvas too. Only external changes should schedule another fit.
      canvasObserver.takeRecords();
    };
    // After noVNC's own handling of a resize or a new connection (it runs in the next frame), the view is
    // set again, whatever it was.
    let viewTimer = null;
    const applySoon = () => { clearTimeout(viewTimer); viewTimer = setTimeout(() => applyView(true), 80); };
    // noVNC resets crop/scale when the first framebuffer arrives, which can be later than connect.
    // Canvas bitmap-size changes are that boundary; restore the existing page fit after its resize work.
    const canvasObserver = new MutationObserver((records) => {
      if (records.some((record) => record.type === "childList" || record.target.tagName === "CANVAS")) applySoon();
    });
    canvasObserver.observe(box, { subtree: true, childList: true, attributes: true, attributeFilter: ["width", "height"] });
    const askSize = async () => {
      clearTimeout(sizeTimer);
      let applied = false;
      let again = false;
      const width = Math.round(box.clientWidth);
      const height = Math.round(box.clientHeight * taller);
      if (!stopped() && width > 0 && height > 0) {
        try {
          const response = await fetch(${JSON.stringify(`${assetBase}/size`)}, { method: "POST", credentials: "same-origin",
            headers: { "content-type": "application/json" }, body: JSON.stringify({ width, height }) });
          if (response.ok) {
            const answer = await response.json();
            const page = answer && answer.page;
            if (page && [page.x, page.y, page.width, page.height].every((n) => Number.isInteger(n) && n >= 0) && page.width > 0 && page.height > 0) {
              pageRect = page; applied = answer.applied === true;
              document.body.dataset.applied = String(applied);
              const factor = applied && page.width > width + 1 ? Math.min(3, page.width / width) : 1;
              again = applied && Math.abs(factor - taller) > 0.02;
              taller = applied ? factor : taller;
            }
          }
        } catch (e) {}
        applyView();
      }
      if (!stopped()) sizeTimer = setTimeout(askSize, again ? 300 : applied ? 20000 : 4000);
    };
    new ResizeObserver(() => { clearTimeout(sizeTimer); sizeTimer = setTimeout(askSize, 250); applySoon(); }).observe(box);`;
}

// The watch page (chat-split): the screen and nothing else. It holds the view-only secret only, sends
// no input (the VNC server it reaches refuses input anyway), closes its session when the tab hides, and
// tells the chat that frames it when watching starts and ends.
function watchViewHtml({ sessionId, vncPassword, lang = null, words = cellI18n }) {
  const assetBase = `/watch/${sessionId}`;
  const w = (key) => words.t(lang, key);
  return `<!doctype html>
<html lang="${words.pageLang(lang)}">
<head>
  <meta charset="utf-8">
  <meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${html(w("watch.title"))}</title>
  <style>
    html,body{width:100%;height:100%;margin:0;background:#f3f4f1;overflow:hidden;font:15px system-ui,sans-serif}
    body{display:flex;flex-direction:column}
    #screen{flex:1;min-height:0}
    #screen>div{background:transparent!important}
    #note{padding:10px;background:#333;color:#fff;text-align:center}
  </style>
</head>
<body data-watch>
  <div id="note" role="status" hidden></div>
  <div id="screen" aria-label="${html(w("watch.screen"))}"></div>
  <script type="module">
    import RFB from ${JSON.stringify(`${assetBase}/core/rfb.js`)};
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    const note = document.getElementById("note");
    let rfb = null;
    let failures = 0;
    let retry = null;
    let ended = false;
    const stopped = () => ended;
    const zoomed = () => false;
${fitScript(assetBase)}
    const tell = (state) => {
      try { if (window.parent !== window) window.parent.postMessage({ source: "tallis-watch", state }, location.origin); } catch (e) {}
    };
    const end = (text) => {
      if (ended) return;
      ended = true;
      clearTimeout(retry);
      try { rfb?.disconnect(); } catch (e) {}
      rfb = null;
      note.textContent = text;
      note.hidden = false;
      document.body.dataset.ended = "true";
      tell("ended");
    };
    const connect = () => {
      if (ended) return;
      clearTimeout(retry);
      retry = null;
      const screen = document.getElementById("screen");
      screen.replaceChildren();
      rfb = new RFB(screen,
        scheme + "://" + location.host + ${JSON.stringify(`${assetBase}/websockify`)},
        { credentials: { password: ${JSON.stringify(vncPassword)} } });
      rfb.viewOnly = true;
      applyView(true);
      rfb.addEventListener("connect", () => { applySoon(); failures = 0; note.textContent = ""; note.hidden = true; document.body.dataset.connects = String(Number(document.body.dataset.connects ?? 0) + 1); tell("watching"); });
      rfb.addEventListener("disconnect", () => {
        rfb = null;
        if (ended) return;
        failures += 1;
        if (failures > 4) { end(${js(w("watch.ended"))}); return; }
        note.textContent = ${js(w("live.reconnecting"))};
        note.hidden = false;
        retry = setTimeout(connect, 1000 * failures);
        // A session the cell closed (expired, logged out) says so at once, with no more tries.
        fetch(${JSON.stringify(`${assetBase}/activity`)}, { method: "POST", credentials: "same-origin" })
          .then((response) => { if (response.status === 410 || response.status === 401) end(${js(w("watch.ended"))}); })
          .catch(() => {});
      });
    };
    // A hidden tab watches nothing: the session closes. The chat opens a new one when it shows again.
    const close = () => {
      if (ended) return;
      void fetch(${JSON.stringify(`${assetBase}/close`)}, { method: "POST", credentials: "same-origin", keepalive: true });
      end(${js(w("watch.paused"))});
    };
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") close(); });
    window.addEventListener("pagehide", close);
    connect();
    askSize();
    let lastActivityAt = 0;
    const recordActivity = () => {
      const now = Date.now();
      if (ended || now - lastActivityAt < 5000) return;
      lastActivityAt = now;
      void fetch(${JSON.stringify(`${assetBase}/activity`)}, { method: "POST", credentials: "same-origin", keepalive: true });
    };
    for (const event of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) {
      window.addEventListener(event, recordActivity, { capture: true, passive: true });
    }
    // The customer is active in the chat beside this frame: the chat says so (same origin only).
    window.addEventListener("message", (event) => {
      if (event.origin !== location.origin || event.source !== window.parent) return;
      if (event.data && event.data.source === "tallis-chat" && event.data.type === "activity") recordActivity();
    });
  </script>
</body>
</html>`;
}

export function liveViewHtml({ sessionId, vncPassword, lang = null, words = cellI18n }) {
  const assetBase = `/live/${sessionId}`;
  const w = (key) => words.t(lang, key);
  // live-browser lane: our own file picker bar (a page's file input opens it, never the cell's GTK dialog).
  const picker = filePickerPage({ base: assetBase, t: w });

  const look = pageLook({ base: assetBase, w });
  const menu = pasteMenu({ w, type: "pasteFromMenu", done: "backToScreen", fallback: "pasteFallback" });
  return `<!doctype html>
<html lang="${words.pageLang(lang)}">
<head>
  <meta charset="utf-8">
  <meta name="referrer" content="no-referrer">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${html(w("live.title"))}</title>
  <style>
    html,body{width:100%;height:100%;margin:0;background:#f3f4f1;overflow:hidden;font:15px system-ui,sans-serif}
    body{display:flex;flex-direction:column}
    #bar{display:flex;gap:6px;padding:6px;background:#e9ebe7;border-bottom:1px solid #d3d5d0;flex-wrap:wrap}
    #bar button{flex:1;min-height:40px;border:1px solid #d3d5d0;border-radius:8px;background:#fff;color:#111;font:inherit}
    #bar button[aria-pressed="true"]{background:#8fd18f}
    @media (hover:hover) and (pointer:fine){#kbdbtn,#zoombtn,#panbtn{display:none}#bar{justify-content:flex-end}#bar button{flex:0 0 auto;min-height:30px;padding:0 12px}}
    /* pane-direct: framed by the chat on a computer, the page is the screen alone (the pane's header has Paste). */
    @media (hover:hover) and (pointer:fine){body[data-framed] #bar,body[data-framed] #pastebox{display:none}}
    body[data-framed] #note{display:none}
    #screen{flex:1;min-height:0}
    #screen>div{background:transparent!important}
    #kbd,#pastecatch{position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;border:0;padding:0;resize:none}
${look.style}${menu.style}
    #pastebox{display:none;gap:6px;padding:6px;background:#e9ebe7;border-bottom:1px solid #d3d5d0}
    #pastebox.open{display:flex}
    #pastetext{flex:1;min-height:40px;font:inherit}
    #note{padding:10px;background:#333;color:#fff;text-align:center}
    #pastebox button{min-width:80px;border:1px solid #d3d5d0;border-radius:8px;background:#fff;font:inherit}${picker.style}
  </style>
</head>
<body>
  <div id="bar">
    <button id="kbdbtn" type="button">${html(w("live.keyboard"))}</button>
    <button id="pastebtn" type="button">${html(w("live.paste"))}</button>
    <button id="zoombtn" type="button" aria-pressed="false">${html(w("live.zoom"))}</button>
    <button id="panbtn" type="button" aria-pressed="false">${html(w("live.move"))}</button>
  </div>
  <div id="pastebox">
    <input id="pastetext" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="${html(w("live.pastePlaceholder"))}">
    <button id="typebtn" type="button">${html(w("live.typeIt"))}</button>
  </div>
  <div id="note" role="status" hidden></div>
  <div id="screen" aria-label="${html(w("live.screen"))}"></div>
  <input id="kbd" type="text" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="${html(w("live.keyboard"))}">
  <textarea id="pastecatch" tabindex="-1" aria-hidden="true" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false"></textarea>
  ${look.markup}${menu.markup}${picker.markup}
  <script>${picker.script}
  </script>
  <script type="module">
    import RFB from ${JSON.stringify(`${assetBase}/core/rfb.js`)};
    import keysyms from ${JSON.stringify(`${assetBase}/core/input/keysymdef.js`)};
    const scheme = location.protocol === "https:" ? "wss" : "ws";
    // Phones drop the connection when the customer switches apps: reconnect while the session is open
    // (the controller cookie still holds); after a few failures, say how to open it again. [founder test]
    // native-pane: the browser window follows this page's size, so a phone gets a page as wide as its screen
    // (no smaller than the browser's own minimum; then it is scaled to fit).
    // Zoom: the page at full size (drag it with Move screen) when it is shown smaller than it is.
    const view = { zoom: false, pan: false };
    const zoomed = () => view.zoom;
    const stopped = () => over || failures > 4;
    const note = document.getElementById("note");
    let rfb = null;
    let failures = 0;
    let retry = null;
    // pane-direct: framed by the chat (same origin only), the page says when it shows the screen and when it ended.
    const framed = (() => { try { return window.parent !== window && window.parent.location.origin === location.origin; } catch (e) { return false; } })();
    if (framed) document.body.dataset.framed = "true";
    // pane-direct: where this page's own session closes (the chat that frames it uses it before it drops the frame).
    document.body.dataset.close = ${JSON.stringify(`${assetBase}/close`)};
    const tell = (state) => {
      try { if (framed) window.parent.postMessage({ source: "tallis-live", state }, location.origin); } catch (e) {}
    };
    let over = false;
    const end = (by) => {
      if (over) return;
      over = true;
      clearTimeout(retry);
      try { rfb?.disconnect(); } catch (e) {}
      note.textContent = ${js(w("live.ended"))};
      note.hidden = false;
      try { if (framed) window.parent.postMessage({ source: "tallis-live", state: "ended", by: typeof by === "string" ? by : null }, location.origin); } catch (e) {}
    };
    // pane-direct: gone (the chat dropped this frame, the tab closed): this page's own session closes, never another.
    window.addEventListener("pagehide", () => {
      if (over) return;
      over = true;
      void fetch(${JSON.stringify(`${assetBase}/close`)}, { method: "POST", credentials: "same-origin", keepalive: true });
    });
${fitScript(assetBase)}
    const connect = () => {
      if (over) return;
      clearTimeout(retry);
      retry = null;
      const screen = document.getElementById("screen");
      screen.replaceChildren();
      rfb = new RFB(screen,
        scheme + "://" + location.host + ${JSON.stringify(`${assetBase}/websockify`)},
        { credentials: { password: ${JSON.stringify(vncPassword)} } });
      rfb.dragViewport = view.pan;
      applyView(true);
      rfb.addEventListener("connect", () => { applySoon(); failures = 0; note.textContent = ""; note.hidden = true; document.body.dataset.connects = String(Number(document.body.dataset.connects ?? 0) + 1); tell("connected"); });
      rfb.addEventListener("disconnect", () => {
        rfb = null;
        if (over) return;
        failures += 1;
        if (failures > 4) { end(); return; }
        note.textContent = ${js(w("live.reconnecting"))};
        note.hidden = false;
        if (document.visibilityState === "visible") retry = setTimeout(connect, 1000 * failures);
        // pane-direct: a session the cell closed (a run took the browser, another window took it, it expired) says so
        // at once, with no more tries.
        fetch(${JSON.stringify(`${assetBase}/activity`)}, { method: "POST", credentials: "same-origin" })
          .then(async (response) => {
            if (response.status !== 410 && response.status !== 401) return;
            const body = await response.json().catch(() => null);
            end(body && body.endedBy);
          })
          .catch(() => {});
      });
    };
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && rfb === null && failures <= 4) connect();
    });
    connect();
    askSize();
    // Phones: a hidden field opens the phone's keyboard; what is typed there is sent as keys. [founder test]
    const RETURN = 0xff0d, BACKSPACE = 0xff08;
    const typeText = (text) => {
      for (const ch of text) {
        if (ch === "\\n") { rfb?.sendKey(RETURN, "Enter"); continue; }
        const sym = keysyms.lookup(ch.codePointAt(0));
        if (sym) rfb?.sendKey(sym);
      }
    };
    const kbd = document.getElementById("kbd");
    let prev = "";
    // paste-restart (BUGS MG4): a paste typed as keys is checked once it should have arrived: the cell says whether the
    // box with focus holds it (from its length and a salted digest; the text never leaves this page). When a part is
    // missing, one short line asks to paste again.
    const sha256 = ${sha256.toString()};
    const pasteChars = ${pasteChars.toString()};
    const plainCount = ${plainCount.toString()};
    const pasted = (text) => {
      typeText(text);
      const chars = pasteChars(text);
      // A paste with a line break may send the form (a new page): nothing to check.
      if (!chars.length || /[\\r\\n]/.test(text)) return;
      const salt = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
      const body = JSON.stringify({ count: chars.length, salt, digest: sha256(salt + chars.join("")), plain: plainCount(text) });
      fetch(${JSON.stringify(`${assetBase}/paste`)}, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body })
        .then((response) => (response.ok ? response.json() : null))
        .then((answer) => {
          document.body.dataset.pasteChecked = String(Number(document.body.dataset.pasteChecked || 0) + 1);
          if (answer?.arrived === true) document.body.dataset.pasteWhole = String(Number(document.body.dataset.pasteWhole || 0) + 1);
          if (answer?.arrived !== false) return;
          document.body.dataset.pasteShort = String(Number(document.body.dataset.pasteShort || 0) + 1);
          sayBriefly(${js(w("cast.pasteShort"))});
        })
        .catch(() => {});
    };
    kbd.addEventListener("input", () => {
      const now = kbd.value;
      let same = 0;
      while (same < prev.length && same < now.length && prev[same] === now[same]) same++;
      for (let i = same; i < prev.length; i++) rfb?.sendKey(BACKSPACE, "Backspace");
      typeText(now.slice(same));
      prev = now;
    });
    kbd.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); rfb?.sendKey(RETURN, "Enter"); kbd.value = ""; prev = ""; }
      else if (e.key === "Backspace" && kbd.value === "") { e.preventDefault(); rfb?.sendKey(BACKSPACE, "Backspace"); }
      else if (e.key === "Tab") { e.preventDefault(); rfb?.sendKey(0xff09, "Tab"); }
    });
    kbd.addEventListener("blur", () => { kbd.value = ""; prev = ""; });
    document.getElementById("kbdbtn").addEventListener("click", () => { kbd.value = ""; prev = ""; kbd.focus(); });
    const pastebox = document.getElementById("pastebox");
    const pastetext = document.getElementById("pastetext");
    document.getElementById("pastebtn").addEventListener("click", () => { pastebox.classList.toggle("open"); if (pastebox.classList.contains("open")) pastetext.focus(); });
    document.getElementById("typebtn").addEventListener("click", () => { pasted(pastetext.value); pastetext.value = ""; pastebox.classList.remove("open"); });
    // BUGS ST1 (a tester on Mac Chrome could not paste a password): noVNC stops every key on its screen, so the
    // browser never pastes there, and it sends a Mac's Cmd as Alt. Here the paste keys (Cmd+V on a Mac, Ctrl+V elsewhere,
    // by letter or by the key's place) never reach noVNC: the browser pastes into a hidden box, and that text goes as keys
    // into the field that has focus on the screen, whole and once. A Mac's Cmd goes as the cell's Ctrl (Cmd+A selects all).
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || "") || /Mac OS X/.test(navigator.userAgent);
    const CONTROL_L = 0xffe3, CONTROL_R = 0xffe4;
    const catcher = document.getElementById("pastecatch");
    const say = document.getElementById("say");
    let sayTimer = null, pasteWait = null, cmdSent = false;
    const sayBriefly = (text) => { say.textContent = text; say.hidden = false; clearTimeout(sayTimer); sayTimer = setTimeout(() => { say.hidden = true; }, 4000); };
    const onScreen = (target) => target instanceof Node && document.getElementById("screen").contains(target);
    const isV = (e) => e.key === "v" || e.key === "V" || e.code === "KeyV";
    const isPaste = (e) => (mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && isV(e);
    // Held modifiers are let go in the cell first, else the pasted letters would go as shortcuts.
    const releaseModifiers = () => { rfb?.sendKey(CONTROL_L, "ControlLeft", false); rfb?.sendKey(CONTROL_R, "ControlRight", false); cmdSent = false; };
    const backToScreen = () => { catcher.value = ""; try { rfb?.focus(); } catch (e) {} };
    window.addEventListener("keydown", (e) => {
      if (!onScreen(e.target)) return;
      if (isPaste(e)) {
        e.stopPropagation();
        catcher.value = "";
        catcher.focus();
        clearTimeout(pasteWait);
        // A browser that gives no paste here (its clipboard refused): the Paste button still types it in.
        pasteWait = setTimeout(() => {
          pasteWait = null;
          backToScreen();
          document.body.dataset.pasteMissed = String(Number(document.body.dataset.pasteMissed || 0) + 1);
          sayBriefly(framed ? ${js(w("cast.pasteMissedFramed"))} : ${js(w("cast.pasteMissed"))});
        }, 700);
        return;
      }
      // A Mac's Cmd never reaches the cell by itself (noVNC would send it as Alt). Only the editing shortcuts go, as the
      // cell's Ctrl; any other Cmd chord (Cmd+W, Cmd+R, Cmd+Q) stays the customer's own browser's and never reaches the
      // cell, so it cannot close or reload the page they sign in on (Codex review 1).
      if (mac && e.key === "Meta") { e.stopPropagation(); return; }
      if (mac && e.metaKey && !e.ctrlKey && !e.altKey) {
        e.stopPropagation();
        const letter = /^Key[ACXZ]$/.test(e.code) ? e.code.slice(3).toLowerCase() : null;
        if (letter) {
          e.preventDefault();
          const sym = keysyms.lookup(letter.codePointAt(0));
          rfb?.sendKey(CONTROL_L, "ControlLeft", true); cmdSent = true;
          if (e.shiftKey) rfb?.sendKey(0xffe1, "ShiftLeft", true);
          rfb?.sendKey(sym, e.code);
          if (e.shiftKey) rfb?.sendKey(0xffe1, "ShiftLeft", false);
          releaseModifiers();
        }
      }
    }, true);
    window.addEventListener("keyup", (e) => {
      if (mac && (e.key === "Meta" || e.metaKey) && onScreen(e.target)) { e.stopPropagation(); return; }
      // The V's own key up after a paste is not sent (no stray V when Cmd is let go first).
      if (isV(e) && (e.target === catcher || pasteWait !== null)) e.stopPropagation();
    }, true);
    catcher.addEventListener("paste", (e) => {
      e.preventDefault();
      clearTimeout(pasteWait); pasteWait = null;
      const text = e.clipboardData?.getData("text/plain") ?? "";
      releaseModifiers();
      if (text && text.length <= 4096) { pasted(text); document.body.dataset.pasted = String(Number(document.body.dataset.pasted || 0) + 1); }
      backToScreen();
    });
    // Nothing is kept in the hidden box.
    catcher.addEventListener("input", () => { catcher.value = ""; });
    catcher.addEventListener("blur", () => { catcher.value = ""; });
    window.addEventListener("blur", () => { if (cmdSent) releaseModifiers(); });
    // BUGS ST1: a right-click on the screen opens our one-item Paste menu, never the cell's own menu (it
    // would paste the cell's clipboard). No press goes to the page under it (a right-click on a button presses nothing).
    const pasteFromMenu = (text) => { releaseModifiers(); pasted(text); };
    const pasteFallback = () => {
      backToScreen();
      if (framed) { try { window.parent.postMessage({ source: "tallis-live", state: "paste-open" }, location.origin); } catch (e) {} }
      else { pastebox.classList.add("open"); pastetext.focus(); }
    };
${menu.script}
    for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "auxclick"]) {
      window.addEventListener(type, (e) => { if (e.button === 2 && onScreen(e.target)) e.stopPropagation(); }, true);
    }
    window.addEventListener("contextmenu", (e) => {
      if (!onScreen(e.target)) return;
      e.preventDefault(); e.stopPropagation();
      openPasteMenu(e.clientX, e.clientY);
    }, true);
${look.script}
    const toggle = (id, on, off) => {
      const b = document.getElementById(id);
      b.addEventListener("click", () => { const v = b.getAttribute("aria-pressed") !== "true"; b.setAttribute("aria-pressed", String(v)); (v ? on : off)(); });
    };
    const apply = () => { if (!rfb) return; rfb.dragViewport = view.pan; applyView(true); };
    toggle("zoombtn", () => { view.zoom = true; apply(); }, () => { view.zoom = false; apply(); });
    toggle("panbtn", () => { view.pan = true; if (rfb) rfb.dragViewport = true; }, () => { view.pan = false; if (rfb) rfb.dragViewport = false; });
    // live-browser lane: the customer's own input here, and the chat's keep-alive (?via=chat), are told apart: only
    // input on this screen makes a run they did not ask for wait.
    const lastActivityAt = { page: 0, chat: 0 };
    const recordActivity = (via) => {
      const now = Date.now();
      if (now - lastActivityAt[via] < 1000) return;
      lastActivityAt[via] = now;
      void fetch(${JSON.stringify(`${assetBase}/activity`)} + (via === "chat" ? "?via=chat" : ""), {
        method: "POST",
        credentials: "same-origin",
        keepalive: true,
      });
    };
    for (const event of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) {
      window.addEventListener(event, () => recordActivity("page"), { capture: true, passive: true });
    }
    // pane-direct: the chat beside this frame (same origin only) keeps the session alive while the customer works in
    // it, and types what the customer pasted into its Paste line.
    window.addEventListener("message", (event) => {
      if (event.origin !== location.origin || event.source !== window.parent || !event.data || event.data.source !== "tallis-chat") return;
      if (event.data.type === "activity") recordActivity("chat");
      if (event.data.type === "paste" && typeof event.data.text === "string" && event.data.text.length <= 4096) pasted(event.data.text);
      if (event.data.type === "focus") { try { rfb?.focus(); } catch (e) {} }
    });
  </script>
</body>
</html>`;
}

// The chat page's own policy (the same as apps/chat/server.mjs): its scripts and styles only, same origin requests and
// our own stats host (product-analytics: Umami, cookieless, the allow-listed events only), never framed (review f3: the
// session lives in localStorage). It may frame this origin's own pages only (chat-split: the live screen in its right pane).
const CHAT_HEADERS = Object.freeze({
  "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' https://stats.tallis.works; img-src 'self' data: blob:; frame-src 'self'; manifest-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "x-frame-options": "DENY",
  "referrer-policy": "no-referrer",
});





const COMPRESSIBLE = new Set([".css", ".html", ".js", ".json", ".svg", ".webmanifest"]);
const HASHED_ASSET = /^assets\/[A-Za-z0-9_.-]+-[A-Za-z0-9_-]{8,}\.(?:css|js|png)$/;
const IMMUTABLE = "public, max-age=31536000, immutable";
const compressedFiles = new Map();
const MAX_COMPRESSED_FILES = 256;

export function pickEncoding(header) {
  const weights = new Map();
  for (const part of String(header ?? "").toLowerCase().split(",")) {
    const [name, ...params] = part.split(";").map((piece) => piece.trim());
    if (!name) continue;
    const q = params.find((param) => param.startsWith("q="));
    weights.set(name, q === undefined ? 1 : Number(q.slice(2)));
  }
  for (const encoding of ["br", "gzip"]) if ((weights.get(encoding) ?? 0) > 0) return encoding;
  return null;
}

function compressedFile(absolutePath, metadata, encoding) {
  const key = `${encoding}\0${absolutePath}\0${metadata.size}\0${metadata.mtimeMs}`;
  if (!compressedFiles.has(key)) {
    const work = readFile(absolutePath).then((bytes) => (encoding === "br"
      ? brotliCompressAsync(bytes, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 9, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: bytes.length } })
      : gzipAsync(bytes, { level: 9 })));
    compressedFiles.set(key, work);
    work.catch(() => compressedFiles.delete(key));
    while (compressedFiles.size > MAX_COMPRESSED_FILES) compressedFiles.delete(compressedFiles.keys().next().value);
  }
  return compressedFiles.get(key);
}

async function serveLiveAsset(path, assetRoot, response, notFound = "live-view asset not found", headers = {}, { request = null, hashed = false } = {}) {
  const absoluteRoot = resolve(assetRoot);
  const absolutePath = resolve(absoluteRoot, path);
  const pathWithinRoot = relative(absoluteRoot, absolutePath);
  if (pathWithinRoot.startsWith("..") || isAbsolute(pathWithinRoot)) {
    sendJson(response, 404, { error: notFound });
    return;
  }
  let metadata;
  try {
    metadata = await stat(absolutePath);
  } catch {
    sendJson(response, 404, { error: notFound });
    return;
  }
  if (!metadata.isFile()) {
    sendJson(response, 404, { error: notFound });
    return;
  }
  const contentTypes = {
    ".css": "text/css; charset=utf-8",
    ".gif": "image/gif",
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".png": "image/png",
    ".svg": "image/svg+xml",
    ".webmanifest": "application/manifest+json",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
  };
  const compressible = COMPRESSIBLE.has(extname(absolutePath)) && metadata.size >= 1024;
  const encoding = compressible ? pickEncoding(request?.headers["accept-encoding"]) : null;
  const common = {
    "content-type": contentTypes[extname(absolutePath)] ?? "application/octet-stream",
    "cache-control": hashed && HASHED_ASSET.test(pathWithinRoot.split(sep).join("/")) ? IMMUTABLE : "no-store",
    "x-content-type-options": "nosniff",
    ...(compressible ? { vary: "accept-encoding" } : {}),
    ...headers,
  };
  if (encoding !== null) {
    const body = await compressedFile(absolutePath, metadata, encoding);
    response.writeHead(200, { ...common, "content-encoding": encoding, "content-length": body.length });
    response.end(body);
    return;
  }
  response.writeHead(200, { ...common, "content-length": metadata.size });
  createReadStream(absolutePath).pipe(response);
}

function refuseUpgrade(socket, status, message) {
  const body = `${message}\n`;
  socket.end(
    `HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Gone"}\r\n`
    + "Content-Type: text/plain; charset=utf-8\r\n"
    + `Content-Length: ${Buffer.byteLength(body)}\r\n`
    + "Connection: close\r\n\r\n"
    + body,
  );
}

function proxyLiveWebSocket({ request, socket, head, backendPort, path, session, liveSessions }) {
  const upstream = netConnect(backendPort, "127.0.0.1");
  const connectTimer = setTimeout(
    () => upstream.destroy(new Error("live-view backend connect timeout")),
    5_000,
  );
  connectTimer.unref();
  upstream.once("connect", () => {
    clearTimeout(connectTimer);
    const headers = [
      `GET /${path} HTTP/1.1`,
      `Host: 127.0.0.1:${backendPort}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${request.headers["sec-websocket-key"] ?? ""}`,
      `Sec-WebSocket-Version: ${request.headers["sec-websocket-version"] ?? "13"}`,
    ];
    if (request.headers["sec-websocket-protocol"]) {
      headers.push(`Sec-WebSocket-Protocol: ${request.headers["sec-websocket-protocol"]}`);
    }
    if (request.headers.origin) headers.push(`Origin: ${request.headers.origin}`);
    upstream.write(`${headers.join("\r\n")}\r\n\r\n`);
    if (head.length > 0) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  upstream.once("close", () => clearTimeout(connectTimer));
  upstream.once("error", () => socket.destroy());
  socket.once("error", () => upstream.destroy());
  liveSessions.attachSocket(session, socket);
  liveSessions.attachSocket(session, upstream);
}

export function createCellServer({
  probeChromium = defaultChromiumProbe,
  probeLiveView = defaultLiveViewProbe,
  agentReady = false,
  agentHost = null,
  initialHelp = { open: false, reason: null },
  tenantId = "",
  customerSessionKey = "",
  agentCredential = "",
  imageDigest = "unknown",
  // release-rings: the cell's ring (0-3) as config.json says, or null; the problem reports name it.
  ring = null,
  // release-rings: the features on for this tenant alone (flags.mjs featureFlags(config)), named on /health.
  flags = [],
  forgetLog = null,
  forgetLogError = null,
  contractVersion = "unknown",
  now = () => Date.now(),
  liveViewInactivitySeconds = 600,
  liveViewMaxLifetimeSeconds = 3600,
  liveAssetRoot = "/usr/share/novnc",
  staticRoot = "/opt/tallis/apps/chat/dist",
  liveBackendPort = Number(process.env.TALLIS_LIVE_VIEW_PORT ?? 7201),
  rotateVncCredential = defaultRotateVncCredential,
  // chat-split: the watch-only live screen. Its own websockify port, its own view-only secret and server.
  watchBackendPort = Number(process.env.TALLIS_LIVE_WATCH_PORT ?? 5902),
  startWatchCredential = defaultStartWatchCredential,
  stopWatchCredential = defaultStopWatchCredential,
  // A watch link nobody opened closes its session after this long (the chat may drop an answer).
  watchUnusedSeconds = 30,
  // native-pane: the cell browser's windows, sized to the viewer's frame (BrowserWindows), or null for the
  // default (the cell's own Chromium over CDP).
  browserWindows = null,
  // Relay exits resolve destination names remotely; local DNS is not their navigation health.
  browserUsesLocalDns = true,


  livePage = null,
  // magic-link: Paste link's open (mail-link.mjs openMailLink), or a stand-in (tests).
  openLink = openMailLink,
  // live-browser lane (st-file-picker-policy): our own file picker for the control screen (file-picker.mjs), or null
  // (tests, no browser): a page's file input then opens nothing (the managed policy keeps the GTK dialog shut).
  filePicker = null,
  // cell-chromium (QW11): the cell's X screen (browser-prompt.mjs xScreen), so a phone sees and answers the browser's
  // own prompts over the page; null (tests, no X) shows none.
  browserScreen = null,
  // One line about something that went wrong but did not stop the cell (no customer text, no key).
  warn = (line) => process.stderr.write(`${line}\n`),
  rotationRetryMs = 1000,
  // lane trust (7o): where the customer's data and the access log live, and how the process ends after Delete
  // everything is asked (supervisord starts it again; the start finishes the delete).
  dataDir = DATA_ROOT,
  closeAccount = null,
  exitForDelete = () => process.exit(0),
  timers = { setTimeout, clearTimeout },
  eventLog = null,
  // make-it-yours (decision 57): the cell's look (LookStore), or null for the chat's static manifest and icons.
  looks = null,
  // i18n-es: the customer's language (LanguageStore), or null (GET /settings/language then answers 404).
  languages = null,
  // first-minute (R-SC4): restarts the cell's browser so it takes a changed language (browser-language.mjs), or null
  // (tests: the browser is not the cell's). recordLanguage: config.language, the host's record.
  restartBrowser = null,
  recordLanguage = undefined,
  // i18n-es: the catalogs of the cell's own words (i18n.mjs), loaded from cell/server/locales by default.
  i18n: catalogs = cellI18n,
  // review-ask: the one review line (ReviewAskStore; off while config.json reviewUrl is empty), or null (no line).
  reviewAsks = null,
  // weekly-summary: the "Your week" card (WeekCardStore), or null (no card).
  weeks = null,
  // cohorts: the one disappointment question (EllisAskStore), or null (never asked).
  ellisAsks = null,
  loginCodes = null,
  loginLimiter = new LoginLimiter({ now }),
  // Beta safety: the verify key of operator-signed sessions ("ed25519:..."). Set, the cell accepts only those and
  // cannot sign one; unset, the HMAC sessions of round 5 (until the run scripts set one).
  customerSessionVerifyKey = null,
  // Sessions logged out on this cell (POST /logout), durable in the tenant's data.
  revocations = null,
  // Sign-in slice 1: the sign-in control plane ({ controlPlaneOrigin, verifyKeys }) whose sessions POST /login/handoff
  // takes, or null; and the registry of the sessions this cell let in (SessionRegistry), or null (no registry: every
  // valid session passes, as before).
  signIn = null,
  sessions = null,
  // How often open event streams and live screens of sessions revoked elsewhere (revoke-all) are ended.
  revokedSweepMs = 15_000,
  // chat-speed: how often an open event stream gets a keep-alive comment (the chat counts a stream silent for 45 s dead).
  streamPingMs = 20_000,
  // Which connections are proxies whose X-Forwarded-For the login limiter reads (CIDR ranges; default loopback and private).
  trustedProxyRanges = undefined,
  feedback = null,
  // Message the founder: the founder's inbox (FounderInbox) each new note is sent to, or null (kept in the cell only).
  founderInbox = null,
  // The agent's own address (7c): openCellMail's handle when CellConfig.mail is set, else null.
  mail = null,
  // debug-replay: where the chat's recordings go (SessionRecordings); null = recording is off (the default).
  recordings = null,
  // wp-skills slice 2: the customer's shop connection (SiteConnect), or null (no shop routes).
  siteConnect = null,
  // google-connect: the customer's calendar and files (AccountConnect), or null (the /account routes answer 404).
  accountConnect = null,
  // google-connect: the change cards (AccountChanges, from the agent host), or null (an answer gets 404).
  accountChanges = null,
  // mcp-client: the connected apps (CellConnectors), or null (the /connectors routes answer 404).
  connectors = null,
  // mcp-client: the app call cards (ConnectorCalls, from the agent host), or null (an answer gets 404).
  connectorCalls = null,
  // access lane: "What Tallis can use" ({ signIns, busy, signOut }), or null (GET /site/access answers 404).
  access = null,
  // 7e (onboarding-a): the customer's memory, welcome, suggestion settings and funnel counters (MemoryStore
  // over /data/memory), or null (those routes answer 503).
  memory = null,
  // files lane: the customer's files (FileStore over /data/files), or null (the /files routes answer 503).
  files = null,
  // shopping lane slice 2: the customer's confirmed orders (OrdersStore over /data/orders), or null (503).
  orders = null,
  // brain lane (7g): the customer's brain (BrainStore over /data/brain), or null (the /brain routes answer 503).
  brain = null,
  // tables lane (7h): the customer's tables (cellTables over /data/tables), or null (the /tables routes answer 503).
  tables = null,
  // 7k (import-elsewhere slice B): old chats from other assistants (OldChatsArchive over /data/imported-chats), or null.
  oldChats = null,
  // screencast spike: which live view /live/open hands out ("vnc", today's; "screencast", Chromium's own screencast),
  // and how the screencast reaches the browser over CDP.
  liveView = process.env.TALLIS_LIVE_VIEW === "screencast" ? "screencast" : "vnc",
  // Shared-exit allocation metadata is retained for old configs; sign-in guards apply equally on every exit.
  exitShared = false,
  connectCdp = () => connectBrowser(),
  // lane undo (7l): the bin of deleted items (UndoBin over /data/undo), or null (deletes are final at once, as before).
  undo = null,
  // Push notifications (contract 7q): the control plane's /api/push/* with this cell's notify token (PushClient), or
  // null. Without signIn there is no control plane, so readRuntimeOptions makes one only with config.json signIn.
  push = null,
  // lane telegram: this cell's Telegram link (TelegramLinks over /data/telegram), or null (no Telegram row, /telegram/* 404).
  telegram = null,
  // share-result: who makes the links on the sign-in site ({ controlPlaneOrigin, call(method, path, body) }); the push
  // client by default (the same notify token), or null (Share with steps then says it needs the sign-in site).
  shareClient = push,
} = {}) {
  const verifyKey = customerSessionVerifyKey ? parseVerifyKey(customerSessionVerifyKey) : null;
  // Download everything: what the zip is made of, and the one-time links to it.
  const exportStores = {
    runtime: agentHost?.runtime,
    eventLog, agentNames: (id) => agentHost?.agents?.nameOf?.(id) ?? null, memory, brain, tables: tables?.store ?? null, files, orders, now,
    skills: () => agentHost?.shownSkills ?? null,
    agents: () => Array.isArray(agentHost?.agents?.agents) ? agentHost.agents : null,
    routines: () => agentHost?.routines ?? null, people: tables?.people ?? null,
    // Native cells: the download ticket's session must still be let in when the zip is fetched.
    dataDir, nativeHost: agentHost?.runtime === "openclaw" ? agentHost : null,
    sessionLive: (sessionId, revocationId, iat) => typeof revocationId === "string" && !revoked(revocationId)
      && (sessions === null || (sessions.get(sessionId) !== null && Number.isInteger(iat) && iat > sessions.revokedBefore())),
  };
  const exportTickets = new ExportTickets({ now });
  // lane undo (7l): each store's delete, undoable for 24 h. mail_allowed and shop register in mail.mjs and
  // site-connect.mjs (they free something outside the cell at the purge).
  const del = undo ? undoable(undo, { memory, brain, orders, tables: tables?.store ?? null, files, oldChats, agents: () => agentHost?.agents ?? null, chats: () => agentHost?.chats ?? null, routines: () => agentHost?.routines ?? null }) : null;
  if (customerSessionVerifyKey && verifyKey === null) throw new Error("customerSessionVerifyKey is not an ed25519 verify key");
  const trusted = trustedProxies(trustedProxyRanges);
  const revoked = (id) => revocations?.isRevoked(id) ?? false;
  const signInKeys = signIn ? signInKeyMap(signIn.verifyKeys) : null;
  // Review AUTH-001: one key in both roles would let the operator's key through the handoff (and the control plane's
  // through POST /login). Refused at start.
  if (signInKeys && verifyKey && signInKeys.has(keyIdOf(verifyKey))) throw new Error("the operator's verify key is also a sign-in key: keep the two roles apart (both configured)");
  const controlPlaneOrigin = signIn ? checkControlPlaneOrigin(signIn.controlPlaneOrigin) : null;
  // Registers a session that just came in (POST /login, POST /login/handoff). False: it was registered before.
  const register = (claims, request, { legacy = false } = {}) => sessions === null || claims.sessionId === null ? true : sessions.register({
    sid: claims.sessionId, customerId: claims.customerId, iat: claims.iat, exp: claims.exp,
    device: deviceLabel(request.headers["user-agent"]), amr: claims.amr, issuer: claims.issuer, legacy,
  });
  // Ends the event streams and the live screen of a session (Log out, log out others, revoke-all).
  const endSession = async (id, reason = "logged_out") => {
    await liveSessions.closeFor(id, reason);
    await watchSessions.closeFor(id, reason);
    for (const stream of streams.get(id) ?? []) stream.end();
    streams.delete(id);
  };
  // Event streams by the session that opened them: Log out ends them. [beta safety]
  const streams = new Map();
  let help = {
    open: Boolean(initialHelp.open),
    reason: initialHelp.open ? String(initialHelp.reason ?? "Help requested") : null,
  };
  // 7i (import-elsewhere): a pasted answer from another assistant, held only until confirm, cancel or 15 minutes.
  const memoryImports = memory !== null && brain !== null ? new MemoryImports({ memory, brain, now }) : null;
  // 7e funnel counters from the chat's events: the firsts so far, then each new event. Counts only.
  let unsubscribeMetrics = null;
  if (memory !== null && eventLog !== null) {
    try { memory.backfill(eventLog.after(0)); } catch { /* counters never stop the cell */ }
    unsubscribeMetrics = eventLog.subscribe((event) => { try { memory.event(event); } catch { /* counts only */ } });
  }
  // Push notifications: the pings this cell asks the control plane for (cards, help, long jobs done, limits).
  const telegramRelay = openTelegramRelay({ telegram, eventLog, agentHost, proofs: agentHost?.proofs ?? null, readJson, sendJson, streamPingMs });
  // push-seen-b2, push-seen-file: it starts from what a visible chat showed before a restart: its own file beside the notify
  // token (every cell), and at least the mail notices' seq (a cell with mail, also the first start after this change).
  const pushNotices = push !== null && eventLog !== null ? openPushNotices({ eventLog, push, now, timers, seenSeq: mail?.notices?.seenSeq ?? 0,
    seenPath: push.tokenPath ? join(dirname(push.tokenPath), "seen.json") : null,
    log: (line) => process.stderr.write(`${line}\n`) }) : null;
  // retention-mails: a customer with no job for 3 days gets one nudge mail per quiet spell, sent by the sign-in site.
  const retention = push !== null && eventLog !== null ? openRetention({ eventLog, push, profile: () => memory?.profile() ?? {},
    lang: () => languages?.get().lang ?? null, statePath: resolve(dataDir, "mail", "retention.json"), now, timers,
    log: (line) => process.stderr.write(`${line}\n`) }) : null;
  // loop-self-bugs: a generic problem report when a run gets stuck (self-reports.mjs), shown in /health for the server's
  // health check, and the person's one-line workaround when one is known; never stops the cell.
  const selfWatch = (() => {
    if (eventLog === null) return null;
    try {
      const reports = new SelfReports({ dir: resolve(dataDir, "self-reports"), stateRoot: typeof agentHost?.stateRoot === "string" ? agentHost.stateRoot : null,
        config: { imageDigest, ring }, now,
        // In the run's own chat, without its run id: a line with the id of a running run folds into its steps (the chat's
        // workspace-state), and this one must show.
        // Native errors have their own chat/control UI; legacy Tallis workarounds do not apply. Keep the internal report.
        say: agentHost?.runtime === "openclaw" ? () => {} : (text, runId) => eventLog.append({ type: "agent_message", text, ...(runId ? agentHost?.agentOfWork?.({ runId }) ?? {} : {}) }) });
      return openSelfReports({ eventLog, reports, now });
    } catch { return null; }
  })();
  // The live pane's browser did not answer: the person sees the error, we get a report.
  // native-browse (BUGS MG5): each pane 503 says why in the cell's log (which step, the error's kind and words with any
  // address taken out: never what the customer typed), so a real cell's "did not answer" can be traced.
  const paneNoAnswer = (response, body = { error: "The browser did not answer.", code: "no_answer" }, why = null) => {
    try { selfWatch?.pane503(); } catch { /* quiet */ }
    if (why) warn(`pane 503: ${why}`);
    sendJson(response, 503, body);
  };
  const paneWhy = (step, error) => `${step}: ${error?.name ?? "Error"}${error?.code ? ` ${String(error.code).slice(0, 40)}` : ""}: ${String(error?.message ?? error ?? "").replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<address>").split("\n")[0].slice(0, 160)}`;
  // beta-watch lane: the runs block of /health; never stops /health.
  const runWatch = typeof agentHost?.stateRoot === "string" ? new RunWatch(agentHost.stateRoot) : null;
  const shareLinks = typeof agentHost?.stateRoot === "string" ? new ShareLinks(resolve(agentHost.stateRoot, "shares.json")) : null;
  // outcome-signals lane: what the customer did with a job's work (shared, downloaded, copied), as counts per job.
  const outcomes = agentHost?.outcomes ?? (typeof agentHost?.stateRoot === "string" ? new OutcomeSignals({ dataDir: agentHost.stateRoot, now }) : null);
  const jobOfRun = (runId) => eventLog?.after(0).find((e) => e.type === "run_started" && e.runId === runId)?.jobId ?? null;
  const jobOfFile = (fileId) => { const file = files?.get?.(fileId); return file?.source === "made" && typeof file.jobId === "string" ? file.jobId : null; };
  // ...and the week's counts in /health for the beta-watch digest (counts and model and skill tags only), worked out at
  // most once an hour (each read opens every run record); never stops /health.
  let outcomesCache = null;
  const outcomesView = () => {
    if (typeof agentHost?.stateRoot !== "string" || eventLog === null) return null;
    try {
      if (!outcomesCache || now() - outcomesCache.at >= 3600_000 || now() < outcomesCache.at) {
        outcomesCache = { at: now(), week: weekOutcomes(agentHost.stateRoot, eventLog.after(0), now()) };
      }
      return { outcomes: outcomesCache.week };
    } catch { return null; }
  };
  // cohorts lane: the customer's own week apart from founder automation, and the disappointment answer's code (never its
  // line), for the digest's cohort line; worked out at most once an hour; never stops /health.
  let cohortCache = null;
  const cohortView = () => {
    if (typeof agentHost?.stateRoot !== "string" || eventLog === null) return null;
    try {
      if (!cohortCache || now() - cohortCache.at >= 3600_000 || now() < cohortCache.at) {
        const since = now() - 7 * 24 * 3600_000;
        const inWeek = (at) => Number.isFinite(Date.parse(at)) && Date.parse(at) >= since && Date.parse(at) <= now();
        const use = cohortUse(eventLog.after(0), automationAgents(agentHost.stateRoot), inWeek, now());
        const { why: _line, answeredAt: _at, ...ellis } = ellisView(ellisAsks?.read() ?? {});
        // The week's counts; the returns are the customer's (a yes/no from their first day, null while too soon).
        const { firstDay: _first, jobDays: _days, ...own } = use.own;
        cohortCache = { at: now(), cohort: { week: { own, automation: use.automation }, ellis } };
      }
      return { cohort: cohortCache.cohort };
    } catch { return null; }
  };
  const runsView = () => { try { return runWatch ? { runs: runWatch.summary(now()) } : null; } catch { return null; } };
  // done-means-done lane: the actions block of /health (action-watch.mjs: counts, kinds, attempt ids); never stops /health.
  const actionWatch = typeof agentHost?.stateRoot === "string" && typeof agentHost?.customer?.receipts === "function"
    ? new ActionWatch({ stateRoot: agentHost.stateRoot, receipts: () => agentHost.customer.receipts() }) : null;
  const actionsView = async () => { try { const actions = actionWatch ? await actionWatch.summary(now()) : null; return actions ? { actions } : null; } catch { return null; } };
  const liveSessions = new LiveSessionManager({
    tenantId,
    inactivityExpirySeconds: liveViewInactivitySeconds,
    maxLifetimeSeconds: liveViewMaxLifetimeSeconds,
    now,
    rotateVncCredential,
    rotationRetryMs,
    tokenSigningKey: customerSessionKey,
    timers,
    // pane-direct: once the customer's control ends, their requests no longer pass the agent's gate.
    onClosed: (session) => {
      agentHost?.setCustomerUse?.(false);
      filePicker?.stop();
      void agentHost?.showRecorder?.stop("closed").catch(() => {});
      // live-browser lane (st-muse-pause-live): the customer let go of the screen they opened while their pause held
      // the run (they closed it: the sheet, the pane, Done): that run goes on. Not after a run, another window or a log
      // out took the screen, and never by the idle timer (decision 24: a pause ends only by the customer).
      const held = letGo;
      letGo = null;
      if (agentHost?.runtime !== "openclaw" && held && held.liveId === session?.id && session?.closeReason === "handed_back" && agentHost?.pausedId?.() === held.pauseId) {
        setImmediate(() => { try { if (agentHost.pausedId?.() === held.pauseId) agentHost.resumePause?.({ via: "let_go", pauseId: held.pauseId }); } catch { /* the pill still works */ } });
      }
      // A browser request that waited while they used the screen starts now.
      setImmediate(() => { try { agentHost?.scheduleDrain?.(); } catch { /* the queue looks again on its own */ } });
      // item 4b: a native idle takeover ends when no live screen is left open (another window taking it keeps it).
      if (agentHost?.runtime === "openclaw") setImmediate(() => {
        if (liveSessions.holder() !== null) return;
        void agentHost.releaseIdleHold?.().catch(() => {});
      });
    },
  });
  // live-browser lane: the customer's last own input on the control screen ({ id, at }), and the pause their open
  // screen holds ({ liveId, pauseId }), or null.
  let liveInput = null;
  let letGo = null;
  // live-browser lane: a page's file chooser is offered to the customer only while they hold the screen and no run
  // drives the browser (asked when it opens and again before the files go in).
  if (filePicker) {
    filePicker.may = () => liveSessions.status() === "open" && agentHost?.browserDriven?.() !== true;
    // The tab the live screen shows (as /live/point reads it): an offer is shown and taken only there.
    filePicker.front = async () => {
      const shown = await windows.shown?.() ?? null;
      if (shown) return shown.known ? shown.front ?? null : null;
      return (await windows.tabs()).find((tab) => tab.active)?.id ?? null;
    };
    filePicker.log = warn;
  }
  // lane undo (7l): Undo of a Remove site access puts the site's cookies and records back (never while the browser is in use).
  if (undo && access) registerSiteAccessUndo(undo, { access, eventLog, liveOpen: () => liveSessions.status() === "open" });
  // pane-direct (decision 24): a run that takes the browser cuts the customer's control first, with nothing awaited:
  // their input stops reaching the browser before the run can act (the cell decides, not the page).
  if (agentHost && typeof agentHost === "object") {
    agentHost.onBrowserTake = () => { liveSessions.cutNow("revoked"); };
    // Integrator review 3: the saved-sign-in filler asks this and never runs while the customer holds the pane.
    agentHost.customerHoldsPane = () => liveSessions.status() === "open";
    // live-browser lane (st-muse-pause-live): the customer uses the screen: it is open and their own input on it came
    // within LIVE_HOLD_MS.
    agentHost.customerOnScreen = () => liveSessions.status() === "open" && liveInput !== null
      && liveInput.id === liveSessions.current?.id && now() - liveInput.at < LIVE_HOLD_MS;
  }
  const browserDriven = () => agentHost?.browserDriven?.() === true;
  // first-minute (R-SC4): a changed language reaches the browser at its next start, made when nothing uses it.
  // No job holds the browser (a run, or one waiting for the customer there) and the customer's own screen is closed; the
  // agent host shuts every browser place while it restarts (Codex review: no run starts between the look and the restart).
  const browserLanguage = languages !== null && restartBrowser !== null ? new BrowserLanguage({
    languages, recordLanguage, log: warn,
    idle: () => liveSessions.status() !== "open" && !(agentHost?.browserHeld?.() ?? false) && !browserDriven(),
    restart: typeof agentHost?.restBrowser === "function" ? () => agentHost.restBrowser(restartBrowser) : restartBrowser,
  }) : null;
  // chat-split: watch sessions live apart from control sessions. Opening, closing or losing one never
  // changes a control session, the agent's run, the page generation or CellHealth.liveSession.
  const watchSessions = new LiveSessionManager({
    tenantId,
    mode: "watch",
    unusedExpirySeconds: watchUnusedSeconds,
    inactivityExpirySeconds: liveViewInactivitySeconds,
    maxLifetimeSeconds: liveViewMaxLifetimeSeconds,
    now,
    rotateVncCredential: startWatchCredential,
    releaseVncCredential: stopWatchCredential,
    rotationRetryMs,
    tokenSigningKey: customerSessionKey,
    timers,
  });

  // native-pane: the browser window follows the live page's frame, when it may: not while a browser run works
  // (the picture is then scaled to fit); the customer in control may while the run waits for them.
  const windowMayChange = ({ control }) => (typeof agentHost?.windowMayChange === "function" ? agentHost.windowMayChange({ control }) === true : true);
  const windows = browserWindows ?? new BrowserWindows({ mayFitNew: () => windowMayChange({ control: liveSessions.status() === "open" }), offline: dnsOffline, localDns: browserUsesLocalDns });
  if (agentHost && typeof agentHost.agentTab === "function") agentHost.selectedPageUrl = (agentId) =>
    selectedPageForPdf({ windows, ownSession: () => agentHost.agentTab(agentId) });
  if (agentHost && typeof agentHost.agentTab === 'function') agentHost.selectedPageRead = (agentId) =>
    selectedPageForPdf({windows, ownSession: () => agentHost.agentTab(agentId), binding: true});
  const readLivePage = livePage ?? livePageReader({ windows });
  // live-tab-r1: a native host reads which tab is in front once a turn ends (that turn's tab, R1-1) and whether that page
  // shows a sign-in step (R1-2: the signs only, never the page's text).
  // Its own reader (trust review 11): never focuses a code box, so the live screen's own first focus stays. A native turn
  // starts on its chat's own tab (bringTab; the runner's input is revoked by then).
  if (agentHost?.runtime === "openclaw") {
    const turnEndSigns = livePage ?? livePageReader({ windows, worldName: "tallis-turn-end", focus: false, emailInForm: true });
    agentHost.readShown = async () => (await windows.shown?.()) ?? null;
    // native-push-ask: the chat offers the push ask and its Settings row only when this cell can push.
    agentHost.canPush = push !== null;
    agentHost.readSigns = () => turnEndSigns();
    agentHost.bringTab = async (tab) => {
      const shown = await windows.shown?.();
      if (!shown || shown.front === tab || ASIDE_TABS.has(tab) || !shown.tabs?.some((candidate) => candidate.id === tab) || !windows.nav) return false;
      await windows.nav({ action: "activate", tabId: tab });
      return true;
    };
  }
  // paste-restart (MG4): whether a paste typed on the live screen arrived (live-page.mjs pasteChecker).
  const checkPaste = pasteChecker({ windows });




  let ownTabError = null;
  const ownTab = async () => {
    ownTabError = null;
    if (agentHost?.runtime === "openclaw") {
      // live-tab-r1 (R1-1): the tab of the task the person looks at, while it is open; else the one in front.
      const shown = await windows.shown?.();
      return nativeViewTab(shown).tab ?? shown?.front ?? null;
    }
    const id = await agentHost?.agentTargetId?.().catch((error) => { ownTabError = error; return null; });
    if (typeof id !== "string" && ownTabError === null) ownTabError = new Error(id === null ? "no tab id" : "no agent tab reader");
    return typeof id === "string" ? id : null;
  };
  // browser-jobs: every job's tab ({ id, jobId, label, front, driven }); none when the host has no job tabs.
  const jobTargets = async () => (typeof agentHost?.jobTargets === "function" ? await agentHost.jobTargets().catch(() => []) : []);
  const ownInUse = () => agentHost?.runtime === "openclaw" || agentHost?.browserInUse?.() === true;
  const blank = (tab) => tab.url === "about:blank" || tab.url === "";
  // The tabs and the one the live screen shows (a fake BrowserWindows in tests may only have tabs()).
  const shownTabs = async () => (await windows.shown?.()) ?? { tabs: await windows.tabs(), front: null };
  // A customer's tab step that was on its way when a run took the browser lands after the run's own step to its tab:
  // the run's tab goes to the front again (browser-tabs review).
  const afterTabStep = () => { if (browserDriven()) agentHost?.frontOwnTab?.(); };
  async function paneTabs(may) {
    const own = await ownTab();
    let { tabs, front } = await shownTabs();
    // browser-jobs: whose each job tab is (the start of the customer's words for its job) and whether a job drives it.
    const jobs = new Map((await jobTargets()).map((job) => [job.id, job]));
    const isHidden = (tab) => tab.id === own && blank(tab) && !ownInUse();
    if (own !== null && front === own && tabs.some(isHidden) && may() && windows.showOther) {
      let moved = null;
      try { moved = await windows.showOther(own, { may, skip: otherAgents(jobs) }); } finally { afterTabStep(); }
      if (moved) ({ tabs, front } = await shownTabs());
    }
    // Asked again after the awaits: a job that took the browser meanwhile has its tab listed.
    // agent-browsers: each agent's tab says whose it is (`agent`); the chat lists the agent it looks at.
    // magic-link (Codex review): a pasted sign-in link's tab of its own is never listed (its address is the link).
    return tabs.filter((tab) => !isHidden(tab) && !ASIDE_TABS.has(tab.id)).map(({ opener: _opener, ...tab }) => {
      const job = jobs.get(tab.id);
      return { ...tab, active: front === null ? tab.active : tab.id === front, ...(tab.id === own || job ? { own: true } : {}),
        ...(job?.label ? { job: job.label } : {}), ...(typeof job?.chatId === "string" ? { chatId: job.chatId } : {}), ...(job?.driven ? { driven: true } : {}), ...(typeof job?.agentId === "string" ? { agent: job.agentId } : {}) };
    });
  }
  // agent-browsers: the tabs of agents other than the one looked at: Tallis's blank tab never gives the screen to them.
  const otherAgents = (jobs) => {
    const viewing = agentHost?.viewing ?? null;
    return viewing === null ? [] : [...jobs.values()].filter((job) => typeof job.agentId === "string" && job.agentId !== viewing).map((job) => job.id);
  };
  // live-tab-r1 (R1-1, demo rehearsal R1: the person's typing went into another task's page): on a native cell the task the
  // person looks at has its own tab; it comes to the front for the one holding the open control screen, never while a
  // turn drives the browser (`may`, asked again just before the step goes out). Answers whether it moved.
  // Trust review 6: only when the task looked at, or its tab, changed since it last came forward: a tab the person picked
  // since (in the pane's tab strip, or a sign-in popup the page opened) stays in front when the screen opens again.
  // live-tab-r5 (BUGS R1-5): the native tab for the task looked at: its own while it is open; else, while another task's
  // sign-in hold is live (host heldView) and that task's tab is open, that tab, with `held` naming the task and its pause
  // for the pane's one line and Let Tallis continue; else none (the front tab, as before).
  function nativeViewTab(shown) {
    const listed = (id) => typeof id === "string" && !ASIDE_TABS.has(id) && Boolean(shown?.tabs?.some((tab) => tab.id === id));
    const own = agentHost?.viewedTab?.() ?? null;
    if (listed(own)) return { tab: own, held: null };
    const hold = agentHost?.heldView?.() ?? null;
    if (hold && listed(hold.tab)) return { tab: hold.tab, held: { agentId: hold.agentId, chatId: hold.chatId, pauseId: hold.pauseId } };
    return { tab: null, held: null };
  }
  const heldField = async () => {
    if (agentHost?.runtime !== "openclaw" || typeof agentHost.heldView !== "function" || agentHost.heldView() === null) return {};
    const { held } = nativeViewTab(await windows.shown?.());
    return held ? { held } : {};
  };
  let lastBrought = null;
  async function bringViewedTab(may) {
    if (agentHost?.runtime !== "openclaw" || typeof agentHost.viewedTab !== "function" || !windows.nav) return false;
    const viewed = agentHost.viewingChat;
    if (!viewed || !may()) return false;
    const shown = await windows.shown?.();
    const { tab } = nativeViewTab(shown);
    if (!tab) return false;
    const key = `${viewed.agentId}\n${viewed.chatId}\n${tab}`;
    if (key === lastBrought) return false;
    if (shown.front === tab) { lastBrought = key; return false; }
    try { await windows.nav({ action: "activate", tabId: tab }, { may }); lastBrought = key; return true; } catch { return false; }
  }
  // The tab the live screen shows, but never Tallis's blank tab while another can come forward.
  async function castTab(may) {
    const own = await ownTab();
    const { tabs, front } = await shownTabs();
    if (front === null || front !== own || ownInUse() || !may()) return front;
    const tab = tabs.find((candidate) => candidate.id === own);
    if (!tab || !blank(tab)) return front;
    let moved = null;
    const jobs = new Map((await jobTargets()).map((job) => [job.id, job]));
    try { moved = await windows.showOther(own, { may, skip: otherAgents(jobs) }); } finally { afterTabStep(); }
    return moved ? windows.front() : front;
  }
  // Answers the live page's POST .../size: where the page is on the screen, and whether its size was taken.
  const answerSize = async (request, response, { control, manager, id }) => {
    const body = await readJson(request, 1024);
    const size = wantedSize(body?.width, body?.height);
    if (size === null) {
      sendJson(response, 400, { error: "width and height must be numbers of pixels" });
      return;
    }
    // Asked when the change is about to be made, not now: the request may wait behind other window work,
    // and by then its session may be closed or a run may have started. A watcher never changes the window
    // while the customer holds control (in another tab or on another device): the one in control decides.
    const may = () => manager.isOpen(id) && windowMayChange({ control }) && (control || liveSessions.status() !== "open");
    try {
      // Watching shows the page alone. In control the window keeps its own bars (the customer needs the
      // address bar to go to a site), so the frame shows the whole window.
      // pane-direct: the browser's own bars stay above the top edge in every state (the pane has its own line).
      const result = await windows.fit({ ...size, bars: "hidden", may });
      // Not settled: the page in front has not confirmed its new size yet; the live page asks again soon.
      sendJson(response, 200, { applied: result.applied && result.settled, page: result.page, screen: SCREEN });
    } catch {
      paneNoAnswer(response, { error: "the browser window did not answer" });
    }
  };
  // At hand-back the browser's own bars, shown while the customer held control, go above the top edge again.
  // True when the window is as it should be (or there was nothing to do); false when the browser did not
  // confirm it, after a second try.
  const hideBars = async (may) => {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const hidden = await windows.hideBars({ may });
        if (hidden === null || hidden.settled) return true;
      } catch { /* once more */ }
    }
    return false;
  };

  // chat-split: how often the live screen is watched, controlled and handed back. Numbers only; a
  // counter never stops a route.
  const liveCounted = (name) => { try { memory?.liveCounted(name); } catch { /* counts only */ } };

  // i18n-es: the customer's language, read again only when its file changed.
  const currentLang = languageReader(languages);
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://cell.local");
    // i18n-es: every answer of this request speaks the customer's language (English with none).
    setResponseLanguage(response, currentLang(), catalogs);

    try {
      // screencast spike: the same single-use entry serves either page (vnc.html, today's; cast.html, the screencast).
      const entryMatch = url.pathname.match(/^\/live\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/(vnc|cast)\.html$/);
      if (request.method === "GET" && entryMatch) {
        const controller = await liveSessions.consume(entryMatch[1]);
        if (controller === null) {
          sendJson(response, 410, { error: "This live screen link was used or has expired. Open the browser again." });
          return;
        }
        // device-shape: a computer's view is the desktop browser, even after a phone that could not undo its own shape.
        // Only in a running cell (its screen is known): a test server without a browser of its own never reaches one.
        if (entryMatch[2] === "vnc" && browserScreen) void clearPhoneState(connectCdp).catch(() => {});
        const body = entryMatch[2] === "cast"
          ? castViewHtml({ sessionId: controller.id, fullView: `/live/${controller.id}/vnc-view`, lang: languageOf(response), words: catalogs })
          : liveViewHtml({ sessionId: controller.id, vncPassword: controller.vncPassword, lang: languageOf(response), words: catalogs });
        response.writeHead(200, {
          ...LIVE_PAGE_HEADERS,
          "content-length": Buffer.byteLength(body),
          "set-cookie": `tallis_live_controller=${controller.controllerToken}; HttpOnly; SameSite=Strict; Path=/live/${controller.id}/`,
        });
        response.end(body);
        return;
      }

      // screencast spike: the full screen (VNC) for the same session, from the screencast page's "Full screen view"
      // (a native select menu, a file picker or a dialog is not in the screencast).
      const vncViewMatch = url.pathname.match(/^\/live\/([0-9a-f-]+)\/vnc-view$/);
      if (request.method === "GET" && vncViewMatch) {
        const authorization = await liveSessions.authorize(vncViewMatch[1], readCookie(request, "tallis_live_controller"));
        if (!authorization.ok) {
          sendJson(response, authorization.status, { error: authorization.status === 401 ? "live-view controller required" : "live-view session closed" });
          return;
        }
        const body = liveViewHtml({ sessionId: authorization.session.id, vncPassword: authorization.session.vncPassword, lang: languageOf(response), words: catalogs });
        response.writeHead(200, { ...LIVE_PAGE_HEADERS, "content-length": Buffer.byteLength(body) });
        response.end(body);
        return;
      }

      const assetMatch = url.pathname.match(/^\/live\/([0-9a-f-]+)\/(.+)$/);
      const activityMatch = url.pathname.match(/^\/live\/([0-9a-f-]+)\/activity$/);
      if (request.method === "POST" && activityMatch) {
        const authorization = await liveSessions.authorize(
          activityMatch[1],
          readCookie(request, "tallis_live_controller"),
          { recordActivity: true },
        );
        if (!authorization.ok) {
          sendJson(response, authorization.status, {
            error: authorization.status === 401 ? "live-view controller required" : "live-view session closed",
            // pane-direct: why it ended, for its page ("run": a run took the browser; "other": another window).
            ...(authorization.status === 410 ? { endedBy: liveSessions.endedReason(activityMatch[1]) } : {}),
          });
          return;
        }
        // live-browser lane: the customer's own input on the screen (not the chat's keep-alive).
        if (url.searchParams.get("via") !== "chat") liveInput = { id: activityMatch[1], at: now() };
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }



      const pageMatch = url.pathname.match(/^\/live\/([0-9a-f-]+)\/page$/);
      if (request.method === "GET" && pageMatch) {
        const controller = readCookie(request, "tallis_live_controller");
        const authorization = await liveSessions.authorize(pageMatch[1], controller);
        if (!authorization.ok) {
          sendJson(response, authorization.status, { error: authorization.status === 401 ? "live-view controller required" : "live-view session closed" });
          return;
        }
        let signs;
        try { signs = await readLivePage(); } catch { signs = { sign: null, focus: null, via: null, site: null, focused: false }; }
        let session = authorization.session;
        if (signs.sign) {
          const kept = await liveSessions.authorize(pageMatch[1], controller, { recordActivity: true });
          if (kept.ok) session = kept.session;
        }
        sendJson(response, 200, { ...signs, expiresInMs: Math.max(0, liveSessions.expirationTime(session) - now()) });
        return;
      }
      // live-browser lane (st-file-picker-policy): our own file picker. The control page asks whether a page wants a
      // file (GET), gives the customer's pick (POST), or closes the picker without one (POST .../file/cancel). Only the
      // page holding this control session.
      const fileMatch = url.pathname.match(/^\/live\/([0-9a-f-]+)\/file(\/cancel)?$/);
      if (fileMatch && (request.method === "POST" || (request.method === "GET" && !fileMatch[2]))) {
        const authorization = await liveSessions.authorize(fileMatch[1], readCookie(request, "tallis_live_controller"), { recordActivity: request.method === "POST" });
        if (!authorization.ok) {
          sendJson(response, authorization.status, { error: authorization.status === 401 ? "live-view controller required" : "live-view session closed" });
          return;
        }
        if (request.method === "GET") { sendJson(response, 200, { wanted: (await filePicker?.wanted()) ?? null }); return; }
        liveInput = { id: fileMatch[1], at: now() };
        const body = await readJson(request, FILE_BODY_MAX_BYTES);
        if (typeof body?.wanted !== "string" || body.wanted.length > 64) { sendJson(response, 400, { error: "wanted must be a string" }); return; }
        if (fileMatch[2]) { await filePicker?.cancel(body.wanted); response.writeHead(204, { "cache-control": "no-store" }); response.end(); return; }
        const files = Array.isArray(body.files) && body.files.length <= FILE_MAX_COUNT ? body.files.map((file) => (
          file && typeof file === "object" && typeof file.name === "string" && typeof file.data === "string" && /^[A-Za-z0-9+/]*={0,2}$/.test(file.data)
            ? { name: file.name, type: typeof file.type === "string" ? file.type : "", bytes: Buffer.from(file.data, "base64"), lastModified: file.lastModified } : null)) : null;
        if (!files || files.length === 0 || files.includes(null)) { sendJson(response, 400, { error: "files must be a list of { name, type, data }" }); return; }
        const answer = filePicker ? await filePicker.put(body.wanted, files) : { ok: false, code: "gone" };
        if (answer.ok) { sendJson(response, 200, { ok: true }); return; }
        const why = { too_big: "That is too big. 25 MB at most.", too_many: "Too many files for this box.", agent_working: "Your agent is using the browser.", page_changed: "The page changed. Try again.", other_tab: "That file box is on another tab.", gone: "The page no longer asks for a file." };
        sendJson(response, 409, { error: why[answer.code] ?? why.gone, code: answer.code });
        return;
      }
      // pane-direct: the control page closes its own session when it goes away (the chat dropped its frame, the tab
      // closed). Only that session, never a newer one of the same login.
      const closeMatch = url.pathname.match(/^\/live\/([0-9a-f-]+)\/close$/);
      if (request.method === "POST" && closeMatch) {
        const authorization = await liveSessions.authorize(closeMatch[1], readCookie(request, "tallis_live_controller"));
        if (!authorization.ok) {
          sendJson(response, authorization.status, { error: authorization.status === 401 ? "live-view controller required" : "live-view session closed" });
          return;
        }
        await liveSessions.closeIf(closeMatch[1], "handed_back");
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }
      // paste-restart (BUGS MG4): did the paste the control page just typed arrive in the box with focus? The page sends
      // how many characters (and how many are not spaces or dashes) and a salted digest, never the text; the answer is true, false (a part is missing) or null
      // (nothing can be said: no text box has focus, a run took the browser). Nothing of it is logged.
      const pasteMatch = url.pathname.match(/^\/live\/([0-9a-f-]+)\/paste$/);
      if (request.method === "POST" && pasteMatch) {
        const authorization = await liveSessions.authorize(pasteMatch[1], readCookie(request, "tallis_live_controller"), { recordActivity: true });
        if (!authorization.ok) {
          sendJson(response, authorization.status, { error: authorization.status === 401 ? "live-view controller required" : "live-view session closed" });
          return;
        }
        liveInput = { id: pasteMatch[1], at: now() };
        const body = await readJson(request, 1024);
        const count = body?.count;
        const plain = body?.plain;
        if (!Number.isInteger(count) || count < 1 || count > 4096 || typeof body.salt !== "string" || !/^[0-9a-f]{32}$/.test(body.salt)
          || typeof body.digest !== "string" || !/^[0-9a-f]{64}$/.test(body.digest) || !Number.isInteger(plain) || plain < 0 || plain > count) {
          sendJson(response, 400, { error: "count, plain, salt and digest are needed" });
          return;
        }
        const arrived = await checkPaste({ count, salt: body.salt, digest: body.digest, plain }, { may: () => liveSessions.isOpen(pasteMatch[1]) && !browserDriven() }).catch(() => null);
        sendJson(response, 200, { arrived });
        return;
      }
      // native-pane: the control page says how large its frame is.
      const sizeMatch = url.pathname.match(/^\/live\/([0-9a-f-]+)\/size$/);
      if (request.method === "POST" && sizeMatch) {
        const authorization = await liveSessions.authorize(sizeMatch[1], readCookie(request, "tallis_live_controller"));
        if (!authorization.ok) {
          sendJson(response, authorization.status, {
            error: authorization.status === 401 ? "live-view controller required" : "live-view session closed",
          });
          return;
        }
        await answerSize(request, response, { control: true, manager: liveSessions, id: sizeMatch[1] });
        return;
      }
      if (request.method === "GET" && assetMatch) {
        const authorization = await liveSessions.authorize(
          assetMatch[1],
          readCookie(request, "tallis_live_controller"),
        );
        if (!authorization.ok) {
          sendJson(response, authorization.status, {
            error: authorization.status === 401 ? "live-view controller required" : "live-view session closed",
          });
          return;
        }
        await serveLiveAsset(assetMatch[2], liveAssetRoot, response, undefined, {}, { request });
        return;
      }

      // chat-split: the watch page and its files. The same shape as the control routes above, with its
      // own token, cookie and path, and two routes only a watcher has: activity and close.
      const watchEntry = url.pathname.match(/^\/watch\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)\/view\.html$/);
      if (request.method === "GET" && watchEntry) {
        const watcher = await watchSessions.consume(watchEntry[1]);
        if (watcher === null) {
          sendJson(response, 410, { error: "This watch link was used or has expired. Open the browser again." });
          return;
        }
        const body = watchViewHtml({ sessionId: watcher.id, vncPassword: watcher.vncPassword, lang: languageOf(response), words: catalogs });
        response.writeHead(200, {
          ...LIVE_PAGE_HEADERS,
          "content-length": Buffer.byteLength(body),
          "set-cookie": `tallis_live_watcher=${watcher.controllerToken}; HttpOnly; SameSite=Strict; Path=/watch/${watcher.id}/`,
        });
        response.end(body);
        return;
      }
      const watchMatch = url.pathname.match(/^\/watch\/([0-9a-f-]+)\/(.+)$/);
      if (watchMatch && (request.method === "GET" || request.method === "POST")) {
        const post = request.method === "POST";
        if (post && watchMatch[2] !== "activity" && watchMatch[2] !== "close" && watchMatch[2] !== "size") {
          sendJson(response, 404, { error: "not found" });
          return;
        }
        const authorization = await watchSessions.authorize(
          watchMatch[1],
          readCookie(request, "tallis_live_watcher"),
          { recordActivity: post && watchMatch[2] === "activity" },
        );
        if (!authorization.ok) {
          sendJson(response, authorization.status, {
            error: authorization.status === 401 ? "watcher required" : "watch session closed",
          });
          return;
        }
        if (!post) {
          await serveLiveAsset(watchMatch[2], liveAssetRoot, response, undefined, {}, { request });
          return;
        }
        // native-pane: the watch page says how large its frame is. A watcher never changes the size while a
        // browser run works.
        if (watchMatch[2] === "size") {
          await answerSize(request, response, { control: false, manager: watchSessions, id: watchMatch[1] });
          return;
        }
        // The page's own close (its tab hid or it went away): only while it is still this session.
        if (watchMatch[2] === "close") await watchSessions.closeIf(watchMatch[1], "disconnected");
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }

      if (request.method === "GET" && url.pathname === "/health") {
        await liveSessions.expireIfNeeded();
        const [chromium, liveViewBackend] = await Promise.all([
          // ops-hardening: and the agent's own page answers (a restarted Chromium left it dead while the port said ok).
          Promise.resolve().then(probeChromium).then(async (up) => Boolean(up) && (typeof agentHost?.browserAnswers === "function" ? await agentHost.browserAnswers() : true)).catch(() => false),
          Promise.resolve().then(probeLiveView).catch(() => false),
        ]);
        const liveView = Boolean(liveViewBackend && liveSessions.isCredentialHealthy());
        const ok = Boolean(chromium && liveView);
        sendJson(response, ok ? 200 : 503, {
          ok,
          chromium: Boolean(chromium),
          liveView: Boolean(liveView),
          agent: Boolean(agentHost?.ready ?? agentReady),
          liveSession: liveSessions.status(),
          emergencyAccess: "none",
          imageDigest,
          contractVersion,
          ...(flags.length ? { flags } : {}),
          // fleet-auto: the forget log (no text: a time, a kind and a keyed hash each), copied by health.sh outside the
          // backup, so a restore can forget again what was forgotten after it.
          ...(forgetLog ? { forgetLog: forgetLog.lines() } : {}),
          ...(forgetLogError ? { forgetLogError } : {}),
          // proxy-fallback lane: this month's bytes through the rented home address and the cap (the health mail shows
          // them). Counts only; /health is never on the customer's front door.
          ...(typeof agentHost?.rentedAddress?.monthUsage === "function" ? { rented: agentHost.rentedAddress.monthUsage() } : {}),
          // beta-watch lane: the last day's runs as codes, counts and run ids (run-watch.mjs), for the server's alerts.
          ...(runsView() ?? {}),
          // done-means-done lane: the outward actions done, with proof, and flagged (action-watch.mjs).
          ...((await actionsView()) ?? {}),
          // outcome-signals lane: the week's outcome counts (outcome-signals.mjs weekOutcomes), for the Monday digest.
          ...(outcomesView() ?? {}),
          // cohorts lane: the week's own use, automation apart, and the disappointment answer's code (ellis-ask.mjs).
          ...(cohortView() ?? {}),
          // loop-self-bugs: the last week's problem reports, redacted (self-reports.mjs), and the switch.
          ...(selfWatch ? { problems: selfWatch.reports.view() } : {}),
        });
        return;
      }

      // Public (login-redirect lane): how a logged-out chat signs in. With config.json signIn, the control plane's login
      // page, built from its checked origin alone; otherwise null (the code form). The same answer for everyone: no
      // tenant, no customer, no session, so a bearer of any kind gets nothing more.
      if (request.method === "GET" && url.pathname === "/login/options") {
        sendJson(response, 200, { email: controlPlaneOrigin === null ? null : `${controlPlaneOrigin}/login` });
        return;
      }

      // Public: a one-time code for a customer session [cell round 5]. The body is read first; the
      // limiter check, the burn and the count then run without a pause, so parallel wrong codes
      // cannot all pass one check.
      if (request.method === "POST" && url.pathname === "/login") {
        if (loginCodes === null) {
          sendJson(response, 503, { error: "login is not set up in this cell" });
          return;
        }
        const body = await readJson(request, 4096);
        const client = loginClient(request, { trusted });
        const gate = loginLimiter.check(client);
        if (!gate.ok) {
          response.setHeader("retry-after", String(gate.retryAfterSeconds));
          sendJson(response, 429, { error: "too many wrong codes; wait and try again", retryAfterSeconds: gate.retryAfterSeconds });
          return;
        }
        const redeemed = loginCodes.redeem(body?.code);
        if (redeemed === null) {
          loginLimiter.fail(client);
          sendJson(response, 401, { error: "that code is wrong, used or expired" });
          return;
        }
        if (verifyKey) {
          // The session the operator signed and sealed under the code: checked like any customer session.
          const claims = typeof redeemed.session === "string"
            ? verifyCustomerSession(redeemed.session, { verifyKey, tenantId, now, revoked })
            : null;
          if (claims === null || claims.customerId !== redeemed.customerId) {
            loginLimiter.fail(client);
            sendJson(response, 401, { error: "that code is wrong, used or expired" });
            return;
          }
          loginLimiter.succeed(client);
          register(claims, request);
          sendJson(response, 200, { session: redeemed.session, expiresAt: claims.expiresAt });
          return;
        }
        // agent-drivable (Codex review): a code sealing an operator's session (a test login among them) is only for a
        // cell that can check it; here it would become a full session of the cell's own, so it is refused.
        if (typeof redeemed.session === "string") {
          loginLimiter.fail(client);
          sendJson(response, 401, { error: "that code is wrong, used or expired" });
          return;
        }
        loginLimiter.succeed(client);
        const session = signCustomerSession({
          key: customerSessionKey,
          tenantId,
          customerId: redeemed.customerId,
          ttlSeconds: SESSION_TTL_SECONDS,
          now,
        });
        register({ sessionId: session.sid, customerId: redeemed.customerId, iat: Math.floor(now() / 1000),
          exp: Math.floor(Date.parse(session.expiresAt) / 1000), amr: null, issuer: "cell" }, request);
        sendJson(response, 200, { session: session.token, expiresAt: session.expiresAt });
        return;
      }

      // Public (sign-in slice 1): the sign-in control plane's page posts a session it just signed (a form POST, never a
      // URL). Taken only from the control plane's Origin, only signed with its key, only this tenant's, only issued in
      // the last 120 seconds, and only once (the registry); the answer stores it where the chat reads it. Failures
      // count against the client like wrong codes.
      if (request.method === "POST" && url.pathname === "/login/handoff") {
        if (signInKeys === null || sessions === null) {
          sendJson(response, 404, { error: "sign-in is not set up in this cell" });
          return;
        }
        const form = await readForm(request);
        const client = loginClient(request, { trusted });
        const gate = loginLimiter.check(client);
        if (!gate.ok) {
          response.setHeader("retry-after", String(gate.retryAfterSeconds));
          sendHandoffPage(response, 429);
          return;
        }
        const refuse = (status) => { loginLimiter.fail(client); sendHandoffPage(response, status); };
        if (request.headers.origin !== controlPlaneOrigin) return refuse(403);
        const claims = verifyCustomerSession(form?.get("session") ?? null, { signInKeys, signInOnly: true, tenantId, now, revoked });
        const age = claims === null ? null : Math.floor(now() / 1000) - claims.iat;
        if (accountClosed(dataDir) || claims === null || age < -30 || age > 120 || claims.iat <= sessions.revokedBefore()) return refuse(401);
        if (!register(claims, request)) return refuse(409);
        loginLimiter.succeed(client);
        // Push notifications: the notify token signed with the session, kept only when it checks for this tenant. A
        // token that cannot be kept never stops the sign-in.
        const notifyToken = form.get("notify");
        if (push !== null && checkNotifyToken(notifyToken, { signInKeys, tenantId, now })) {
          // push trace (2026-11-07): a token that cannot be kept says so in the log (it failed in silence, so no cell had one).
          try { push.saveToken(notifyToken); } catch (error) { process.stderr.write(`push: the notify token could not be kept (${error?.code ?? "error"})\n`); }
        }
        sendHandoffPage(response, 200, { nonce: randomBytes(16).toString("base64url"), session: form.get("session") });
        return;
      }

      // Public (wp-skills slice 2): the hop to the shop's approval page, WooCommerce's key callback and
      // WordPress's password redirect, each bound to a one-time state (site-connect.mjs).
      if (isPublicSiteRoute(url.pathname)) {
        await publicSiteRoute(request, response, url, siteConnect);
        return;
      }
      // Public (google-connect): the hop to the consent page and the way back, bound to a one-time state.
      if (isPublicAccountRoute(url.pathname)) {
        await publicAccountRoute(request, response, url, accountConnect);
        return;
      }
      // Public (mcp-client): the hop to an app's consent page and the way back, bound to a one-time state.
      if (isPublicConnectorRoute(url.pathname)) {
        await publicConnectorRoute(request, response, url, connectors);
        return;
      }

      // Download everything: the one-time link the chat's button asked for (POST /chat/export, a customer route). No
      // session here: the ticket is single-use and lives 60 seconds.
      if (isExportDownloadRoute(url.pathname)) {
        await exportDownloadRoute(request, response, url, exportStores, exportTickets);
        return;
      }

      // lane phone-calls: a voice platform's own events for a call (no customer session; the platform adapter checks its
      // own signature). 404 while the cell has no platform adapter (the fixture has none to receive).
      if (request.method === "POST" && url.pathname === "/phone/webhook") {
        const calls = agentHost?.phoneCalls ?? null;
        if (!calls || typeof calls.adapter?.webhook !== "function") { sendJson(response, 404, { error: "not found" }); return; }
        const body = await readJson(request, 256 * 1024);
        const answer = await calls.webhook(request, body);
        sendJson(response, answer.status, answer.body);
        return;
      }

      // lane telegram: the relay's own routes, with its link token only (never a customer session or the agent's).
      if (isTelegramRelayRoute(url.pathname)) {
        await telegramRelay.route(request, response, url);
        return;
      }

      if (isCustomerRoute(url.pathname)) {
        if (accountClosed(dataDir) && !(request.method === "GET" && url.pathname === "/settings/data/close-proof")) { sendJson(response, 401, { error: "account closed" }); return; }
        const token = readBearer(request);
        if (token === null) {
          sendJson(response, 401, { error: "customer session required" });
          return;
        }
        if (isAgentCredential(token, agentCredential)) {
          sendJson(response, 403, { error: "agent credential refused" });
          return;
        }
        const customer = verifyCustomerSession(token, {
          key: customerSessionKey,
          verifyKey,
          tenantId,
          signInKeys,
          now,
          revoked,
        });
        if (customer === null) {
          sendJson(response, 401, { error: "invalid customer session" });
          return;
        }
        // Sign-in slice 1: only a session this cell let in (or, once, one issued before its registry existed), never one
        // issued at or before a revoke-all, and never one registered for another customer.
        if (sessions !== null) {
          const entry = customer.sessionId === null ? null : sessions.get(customer.sessionId);
          // Review AUTH-002: only the operator's and the cell's own older sessions register on first use; a control-plane
          // session comes in through the handoff only (its Origin, age and replay checks).
          const issuedBefore = customer.iat !== null && customer.iat < sessions.cutoffSeconds && customer.issuer !== "sign-in";
          const letIn = customer.iat !== null && customer.iat > sessions.revokedBefore()
            && (entry !== null ? entry.customerId === customer.customerId
              : issuedBefore && customer.sessionId !== null
                && (register(customer, request, { legacy: true }) || sessions.get(customer.sessionId)?.customerId === customer.customerId));
          if (!letIn) {
            sendJson(response, 401, { error: "invalid customer session" });
            return;
          }
        }
        customer.revocationId = customer.sessionId ?? revocationIdOf(token);
        if (customer.scope === "agent-test" && !agentTestMay(request.method, url.pathname)) {
          sendJson(response, 403, { error: "a test login cannot do this; it waits for the customer", code: "agent_test_scope" });
          return;
        }
        request.customer = customer;
        // 7e: the first day seen and the day-2 return (a date, no text); never fails the request.
        try { memory?.seen(); } catch { /* counts only */ }
      }

      // Log out [beta safety]: the session is refused on this cell from now on (across restarts, until its own
      // expiry), its live screen closes and its event streams end.
      if (request.method === "POST" && url.pathname === "/logout") {
        if (revocations === null) {
          sendJson(response, 503, { error: "log out is not set up in this cell" });
          return;
        }
        const { revocationId, exp } = request.customer;
        revocations.revoke(revocationId, exp);
        await endSession(revocationId);
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }

      // Sign-in slice 1: this customer's devices, the current one marked. No sid, token or address in the answer
      // beyond the session ids the customer already holds rights over.
      if (request.method === "GET" && url.pathname === "/sessions") {
        if (sessions === null) {
          sendJson(response, 404, { error: "sessions are not listed in this cell" });
          return;
        }
        const list = sessions.list(request.customer.customerId)
          .filter((entry) => !revoked(entry.sid) && (entry.iat === null || entry.iat > sessions.revokedBefore()))
          .map((entry) => ({
            sessionId: entry.sid, device: entry.device, createdAt: entry.createdAt,
            expiresAt: new Date(entry.exp * 1000).toISOString(), amr: entry.amr, current: entry.sid === request.customer.sessionId,
          }));
        sendJson(response, 200, { sessions: list });
        return;
      }

      // Sign-in slice 1: log out one of this customer's devices ({ sessionId }) or all but this one ({ others: true }).
      if (request.method === "POST" && url.pathname === "/sessions/revoke") {
        if (sessions === null || revocations === null) {
          sendJson(response, 404, { error: "sessions are not listed in this cell" });
          return;
        }
        const body = await readJson(request, 4096);
        const mine = sessions.list(request.customer.customerId).filter((entry) => !revoked(entry.sid));
        let targets;
        if (body?.others === true && body.sessionId === undefined) {
          targets = mine.filter((entry) => entry.sid !== request.customer.sessionId);
        } else if (typeof body?.sessionId === "string" && body.others === undefined) {
          targets = mine.filter((entry) => entry.sid === body.sessionId);
          if (targets.length === 0) {
            sendJson(response, 404, { error: "no such session" });
            return;
          }
        } else {
          sendJson(response, 400, { error: "give sessionId or others: true" });
          return;
        }
        for (const entry of targets) {
          revocations.revoke(entry.sid, entry.exp);
          await endSession(entry.sid);
        }
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }

      if (request.method === "GET" && url.pathname === "/events") {
        if (eventLog === null) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        const cursorText = request.headers["last-event-id"] ?? "0";
        const cursor = Number(cursorText);
        if (!Number.isSafeInteger(cursor) || cursor < 0) {
          sendJson(response, 400, { error: "Last-Event-ID must be a non-negative integer" });
          return;
        }
        response.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive",
        });



        response.flushHeaders();
        // i18n-es: each event's words in the customer's language at the moment it goes out (a switch counts at once).
        const replayLang = currentLang();
        for (const event of eventLog.after(cursor)) sendEvent(response, event, localizeEvent(replayLang, event, catalogs));
        const unsubscribe = eventLog.subscribe((event) => sendEvent(response, event, localizeEvent(currentLang(), event, catalogs)));
        const ping = setInterval(() => { if (!response.writableEnded && !response.destroyed) response.write(": ping\n\n"); }, streamPingMs);
        ping.unref?.();
        const id = request.customer.revocationId;
        if (!streams.has(id)) streams.set(id, new Set());
        streams.get(id).add(response);
        // Review CS-1: a stream ended by Log out may stay open while a slow client drains it: nothing more is written
        // from the end ("finish") on, not only from the close.
        let stopped = false;
        const stop = () => {
          if (stopped) return;
          stopped = true;
          clearInterval(ping);
          unsubscribe();
          streams.get(id)?.delete(response);
          if (streams.get(id)?.size === 0) streams.delete(id);
        };
        response.once("finish", stop);
        response.once("close", stop);
        return;
      }

      if (request.method === "GET" && url.pathname === "/help") {
        const status = agentHost?.helpStatus?.() ?? help;
        // i18n-es: the help reason as the chat shows it.
        const lang = languageOf(response);
        sendJson(response, 200, typeof status?.reason === "string" && lang ? { ...status, reason: catalogs.localizeText(lang, status.reason) } : status);
        return;
      }

      if (request.method === "POST" && url.pathname === "/live/open") {
        // live-tab-r1 (trust review 7): the chat the screen opens for comes with the open (an older chat sends none: the
        // chat it last said it looks at).
        const asked = await readJson(request, 1024).catch(() => null);
        if (agentHost?.runtime === "openclaw" && typeof asked?.agentId === "string" && typeof asked?.chatId === "string"
          && !(await agentHost.viewAgent?.(asked.agentId, asked.chatId).catch(() => false))) {
          sendJson(response, 404, { error: "There is no such agent.", code: "no_agent" });
          return;
        }
        try { agentHost?.bookYielded?.(); } catch { /* b31: booking never stops the screen */ }
        try {
          // pane-direct: never while a run drives the browser (asked again just before it opens); another session of
          // this customer takes it over.
          await agentHost?.prepareCustomerControl?.();
          const opened = await liveSessions.open(request.customer.customerId, {
            sessionId: request.customer.sessionId,
            takeOver: true,
            may: () => !browserDriven(),
          });
          agentHost?.setCustomerUse?.(true);
          // live-tab-r1 (R1-1): the screen opens on the viewed task's own tab (before the screencast attaches to the front).
          const liveId = liveSessions.current?.id ?? null;
          await bringViewedTab(() => liveId !== null && liveSessions.isOpen(liveId) && !browserDriven());
          // live-browser lane: a screen opened while the customer's pause holds a run: letting go of it resumes that run.
          const pauseId = agentHost?.pausedId?.() ?? null;
          letGo = pauseId !== null && liveSessions.current ? { liveId: liveSessions.current.id, pauseId } : null;
          void filePicker?.start().catch(() => {});
          liveCounted("controlOpened");
          // notices: a help request waiting now counts as opened.
          try { mail?.notices?.liveOpened(); } catch { /* notices never stop the live screen */ }
          pushNotices?.liveOpened();
          // A path, not a URL: the page resolves it against its own origin, which behind Tailscale
          // Funnel (or any proxy) is https and not the Host this process sees [cell round 5].
          sendJson(response, 201, {
            url: `/live/${opened.token}/${liveView === "screencast" ? "cast" : "vnc"}.html`,
            expiresAt: opened.expiresAt,
          });
        } catch (error) {
          if (error.code === "AGENT_WORKING") {
            sendJson(response, 409, { error: "Your agent is using the browser.", code: "agent_working" });
            return;
          }
          if (error.code === "LIVE_SESSION_OPEN") {
            sendJson(response, 409, { error: error.message });
            return;
          }
          if (error.code === "LIVE_VIEW_UNAVAILABLE") {
            paneNoAnswer(response, { error: error.message });
            return;
          }
          throw error;
        }
        return;
      }

      // chat-split: a watch-only live session (view-only secret, no input, the agent keeps working).
      // Like /live/open: a second open by the same session replaces the first; another session waits.
      if (request.method === "POST" && url.pathname === "/live/watch") {
        // b31: only the native host owns yielded holds; a legacy watch never asks its agent to act.
        // The native hook books only the viewed task's yielded hold, leaving any running turn alone.
        if (agentHost?.runtime === "openclaw") {
          try { agentHost.bookYielded?.(); } catch { /* booking never stops the screen */ }
        }
        try {
          const opened = await watchSessions.open(request.customer.customerId, {
            sessionId: request.customer.sessionId,
            takeOver: true,
          });
          liveCounted("watchOpened");
          sendJson(response, 201, {
            url: `/watch/${opened.token}/view.html`,
            expiresAt: opened.expiresAt,
          });
        } catch (error) {
          if (error.code === "LIVE_SESSION_OPEN") {
            sendJson(response, 409, { error: "the browser is being watched in another session" });
            return;
          }
          if (error.code === "LIVE_VIEW_UNAVAILABLE") {
            sendJson(response, 503, { error: "watching is not available right now" });
            return;
          }
          throw error;
        }
        return;
      }

      // point-at-page: the customer points at a part of the live page (the pane's Point button). Read only: the point is
      // never sent to the page as a click. Only on the agent's own tab in front, never while a run drives the browser, and
      // only when the pane's frame is the size of the window (else the point would land elsewhere). The answer names the
      // element of the agent's own read; its next chat message may carry the pointId once.
      if (request.method === "POST" && url.pathname === "/live/point") {
        const body = await readJson(request, 1024);
        const num = (v, max) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;
        if (!num(body.x, SCREEN.width) || !num(body.y, SCREEN.height) || !num(body.width, SCREEN.width) || !num(body.height, SCREEN.height)
          || body.width < 1 || body.height < 1 || body.x > body.width || body.y > body.height) {
          sendJson(response, 400, { error: "x, y, width and height must be numbers within the frame" });
          return;
        }
        if (agentHost === null || !agentHost.ready || typeof agentHost.readPoint !== "function") {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        if (agentHost.browserDriven()) {
          sendJson(response, 409, { error: "Your agent is using the browser. Point when it waits for you.", code: "agent_working" });
          return;
        }
        try {
          // browser-tabs: the tab the live screen shows (a sign-in popup over the agent's tab is not the agent's tab).
          const [shown, own] = await Promise.all([windows.shown?.() ?? null, agentHost.agentTargetId?.().catch(() => null)]);
          const front = shown ? (shown.known ? shown.tabs.find((tab) => tab.id === shown.front) : null) : (await windows.tabs()).find((tab) => tab.active);
          if (!front || !own || front.id !== own) {
            sendJson(response, 409, { error: "Point works on your agent's own tab. Go back to it first.", code: "nothing_here" });
            return;
          }
          const found = await agentHost.readPoint({ x: body.x, y: body.y, width: body.width, height: body.height });
          if (found.code) {
            const why = { agent_working: "Your agent is using the browser. Point when it waits for you.", page_changed: "The page changed. Point again.", nothing_here: "There is nothing to point at there." };
            sendJson(response, 409, { error: why[found.code] ?? why.nothing_here, code: found.code });
            return;
          }
          sendJson(response, 200, agentHost.points.create(found.element, request.customer.sessionId ?? null, found.generation));
        } catch {
          paneNoAnswer(response);
        }
        return;
      }

      // pane-direct (decision 24): the pane's own tabs and address line. Anyone signed in reads the tabs; only the
      // session holding the open control screen acts, and never while a run drives the browser.
      if ((request.method === "GET" && url.pathname === "/browser/tabs") || (request.method === "POST" && url.pathname === "/browser/nav")) {
        const heldId = liveSessions.status() === "open" ? liveSessions.current?.id ?? null : null;
        const holds = heldId !== null && (liveSessions.heldBy(request.customer.sessionId)
          || (request.customer.sessionId == null && liveSessions.holder() == null));
        const canAct = holds && !browserDriven();
        // Asked again just before the step goes out: still this very session, held by this customer session, no run.
        const stillMay = () => liveSessions.isOpen(heldId) && (liveSessions.heldBy(request.customer.sessionId)
          || (request.customer.sessionId == null && liveSessions.holder() == null)) && !browserDriven();
        try {
          if (request.method === "GET") {
            sendJson(response, 200, { tabs: await paneTabs(canAct ? stillMay : () => false), canAct, ...(await heldField()) });
            return;
          }
          const body = await readJson(request, 4096);
          if (!holds) {
            sendJson(response, 409, { error: "Open the browser here first.", code: "not_holder" });
            return;
          }
          if (!canAct) {
            sendJson(response, 409, { error: "Your agent is using the browser.", code: "agent_working" });
            return;
          }
          const own = await ownTab();
          // Tallis's tab not known (the agent is not attached yet): nothing is closed or typed into on a guess.
          if (own === null && typeof agentHost?.agentTargetId === "function" && (body?.action === "close" || body?.action === "go")) {
            // MG5: and the host's state (a job holding the browser, resting, driven), to tell why no tab was renewed.
            const state = `held=${agentHost?.browserHeld?.() === true} driven=${browserDriven()} resting=${agentHost?.browserResting === true}`;
            paneNoAnswer(response, undefined, `${paneWhy(`own tab not known for ${body.action}`, ownTabError)} (${state})`);
            return;
          }
          // browser-jobs: no job's tab ever closes from the pane, and a tab a job drives never comes to the front there.
          const jobs = await jobTargets();
          const keep = [...new Set([...(own === null ? [] : [own]), ...jobs.map((job) => job.id)])];
          if (body?.action === "activate" && jobs.some((job) => job.id === body.tabId && job.driven)) {
            sendJson(response, 409, { error: "Your agent is using the browser.", code: "agent_working" });
            return;
          }
          const fresh = own !== null && !ownInUse() ? [own] : [];
          if (!stillMay()) { sendJson(response, 409, { error: "Open the browser here first.", code: "not_holder" }); return; }
          try { await windows.nav(body, { keep, fresh, may: stillMay }); } finally { afterTabStep(); }
          // show-me-once: an address the customer opened while recording is a step ("Open ...").
          if (body?.action === "go") { try { agentHost?.showRecorder?.noteOpen(agentHost.showPageUrl?.()); } catch { /* not recording */ } }
          // browser-jobs: the customer's taps and control now go to the job tab they brought to the front.
          if (body?.action === "activate" && typeof body.tabId === "string") await agentHost?.frontToTarget?.(body.tabId)?.catch?.(() => false);
          sendJson(response, 200, { tabs: await paneTabs(stillMay), canAct: liveSessions.status() === "open" && !browserDriven(), ...(await heldField()) });
        } catch (error) {
          if (error?.code === "AGENT_WORKING") sendJson(response, 409, { error: "Your agent is using the browser.", code: "agent_working" });
          else if (error?.code === "NAV_REFUSED") sendJson(response, 400, { error: error.message, code: error.reason ?? "nav_refused" });
          else paneNoAnswer(response, undefined, paneWhy(`browser ${request.method === "GET" ? "tabs" : "nav"}`, error));
        }
        return;
      }

      // magic-link (BUGS SH5): Paste link. A sign-in link from the person's mail opens in the tab the live screen shows
      // (the page waiting for it), only on that page's own site (mail-link.mjs); like the pane's own steps, only the
      // session holding the open control screen, never while a run drives the browser. The link is never logged.
      if (request.method === "POST" && url.pathname === "/browser/link") {
        const heldId = liveSessions.status() === "open" ? liveSessions.current?.id ?? null : null;
        const stillMay = () => liveSessions.isOpen(heldId) && (liveSessions.heldBy(request.customer.sessionId)
          || (request.customer.sessionId == null && liveSessions.holder() == null)) && !browserDriven();
        try {
          const body = await readJson(request, LINK_MAX + 64);
          if (heldId === null || !stillMay()) {
            sendJson(response, 409, browserDriven() ? { error: "Your agent is using the browser.", code: "agent_working" } : { error: "Open the browser here first.", code: "not_holder" });
            return;
          }
          const shown = await windows.shown();
          const front = shown.tabs.find((tab) => tab.id === shown.front);
          const link = linkOnSite(body?.url, front?.url ?? "");
          if (!link.ok) { sendJson(response, 400, { error: LINK_WORDS[link.code], code: link.code }); return; }
          // magic-link round 2 (SH8): in a tab of its own, never over the page that waits; the waiting tab follows only
          // a link that signed in (mail-link.mjs openMailLink). Codex review: bound to the tab it was checked against.
          let opened;
          try { opened = await openLink({ windows, url: link.url, waiting: { id: front.id, url: front.url }, may: stillMay }); } finally { afterTabStep(); }
          if (!opened.ok) { sendJson(response, 409, { error: LINK_WORDS[opened.code], code: opened.code }); return; }
          sendJson(response, 200, { tabs: await paneTabs(stillMay), canAct: liveSessions.status() === "open" && !browserDriven(), ...(await heldField()) });
        } catch (error) {
          if (error?.code === "AGENT_WORKING") sendJson(response, 409, { error: "Your agent is using the browser.", code: "agent_working" });
          else if (error?.code === "NAV_REFUSED") sendJson(response, 400, { error: error.message, code: error.reason ?? "nav_refused" });
          else paneNoAnswer(response, undefined, paneWhy("browser link", error));
        }
        return;
      }

      // save-files F2: Save as PDF of the tab the live screen shows, into the person's Files. Like the pane's own steps:
      // only the session holding the open control screen, never while a run drives the browser.
      if (request.method === "POST" && url.pathname === "/browser/pdf") {
        const heldId = liveSessions.status() === "open" ? liveSessions.current?.id ?? null : null;
        const holdsNow = () => liveSessions.isOpen(heldId) && (liveSessions.heldBy(request.customer.sessionId)
          || (request.customer.sessionId == null && liveSessions.holder() == null));
        if (heldId === null || !holdsNow()) { sendJson(response, 409, { error: "Open the browser here first.", code: "not_holder" }); return; }
        if (browserDriven()) { sendJson(response, 409, { error: "Your agent is using the browser.", code: "agent_working" }); return; }
        if (files === null) { sendJson(response, 503, { error: "Files are not available here.", code: "no_files" }); return; }
        try {
          const { file, how } = await savePdfToFiles({ windows, files, append: (event) => eventLog?.append(event), country: agentHost?.country ?? null,
            may: () => holdsNow() && !browserDriven() });
          sendJson(response, 200, { file: fileView(file), how });
        } catch (error) {
          if (error?.code === "AGENT_WORKING") sendJson(response, 409, { error: "Your agent is using the browser.", code: "agent_working" });
          else if (error?.code === "NAV_REFUSED") sendJson(response, 400, { error: error.message, code: error.reason ?? "nav_refused" });
          else if (error instanceof SavePdfError) sendJson(response, 422, { error: error.line, code: error.code });
          else if (error?.statusCode === 413) sendJson(response, 413, { error: error.message, code: "files_full" });
          else paneNoAnswer(response);
        }
        return;
      }

      // agent-browsers: the chat says which agent it looks at (POST /browser/view { agentId }); the live screen shows that
      // agent's own tab (opened blank the first time). Anyone signed in may say it: it moves no page and types nothing,
      // and the customer's control follows only to a tab no run drives. Answers the tabs, as GET /browser/tabs.
      if (request.method === "POST" && url.pathname === "/browser/view") {
        const body = await readJson(request, 1024);
        if (agentHost === null || !agentHost.ready || typeof agentHost.viewAgent !== "function") { sendJson(response, 503, { error: "agent not ready" }); return; }
        if (typeof body?.agentId !== "string" || !(await agentHost.viewAgent(body.agentId, body.chatId).catch(() => false))) {
          sendJson(response, 404, { error: "There is no such agent.", code: "no_agent" });
          return;
        }
        const heldId = liveSessions.status() === "open" ? liveSessions.current?.id ?? null : null;
        const holds = heldId !== null && (liveSessions.heldBy(request.customer.sessionId) || (request.customer.sessionId == null && liveSessions.holder() == null));
        const stillMay = () => holds && liveSessions.isOpen(heldId) && !browserDriven();
        try {
          // live-tab-r1 (R1-1): the one holding the screen switched task: that task's own tab comes to the front.
          if (stillMay()) await bringViewedTab(stillMay);
          sendJson(response, 200, { tabs: await paneTabs(stillMay() ? stillMay : () => false), canAct: holds && !browserDriven(), ...(await heldField()) });
        } catch {
          paneNoAnswer(response);
        }
        return;
      }

      // pane-direct (decision 24): the customer clicked the browser while a run drives it: the run stops at its next safe
      // step and waits for them; then POST /live/open is theirs. Resume: the "Let Tallis continue" pill (a chat message
      // resumes too, in POST /chat). Never by a timer.
      if (request.method === "POST" && url.pathname === "/live/pause") {
        const asked = (await agentHost?.requestPause?.()) ?? null;
        if (asked === null) { sendJson(response, 409, { error: "There is nothing to pause.", code: "nothing_to_pause" }); return; }
        if (asked.state === "paused") sendJson(response, 200, { state: "paused", pauseId: asked.pauseId });
        else sendJson(response, 202, { state: "pausing" });
        return;
      }
      // bug-paused-card-no-stop (b31): the paused card's Stop: that pause's hold ends, nothing is sent to its task, the
      // waiting work goes on. 409 when that pause is not the live one (it ended, or a message is already on its way).
      if (request.method === "POST" && url.pathname === "/live/stop-hold") {
        const body = await readJson(request, 1024);
        if (typeof body?.pauseId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(body.pauseId)) { sendJson(response, 400, { error: "pauseId must be a non-empty string" }); return; }
        if (!(await agentHost?.endHold?.({ pauseId: body.pauseId }) ?? false)) { sendJson(response, 409, { error: "This pause has ended. Open its chat to check what happened.", code: "pause_ended" }); return; }
        sendJson(response, 200, { state: "stopped" });
        return;
      }
      if (request.method === "POST" && url.pathname === "/live/resume") {
        const body = await readJson(request);
        if (body?.pauseId !== undefined && (typeof body.pauseId !== "string" || !body.pauseId)) {
          sendJson(response, 400, { error: "pauseId must be a non-empty string" }); return;
        }
        if (!(await agentHost?.resumePause?.({ via: "pill", ...(body?.pauseId ? { pauseId: body.pauseId } : {}) }) ?? false)) { sendJson(response, 409, { error: body?.pauseId ? "This pause has ended. Open its chat to check the task." : agentHost?.pausedId?.() ? "Open the paused task’s chat and tap Let Tallis continue." : "Your agent is not paused.", code: "not_paused" }); return; }
        sendJson(response, 200, { state: "running" });
        return;
      }

      if (request.method === "POST" && url.pathname === "/help/handback") {
        // With a helpId it answers the agent's help request; without one it is the chat's "Done"
        // for a browser the customer opened on their own [cell round 5]: the live screen closes and
        // no run resumes.
        const body = await readJson(request);
        if (body?.helpId !== undefined && (typeof body.helpId !== "string" || body.helpId.trim() === "")) {
          sendJson(response, 400, { error: "helpId must be a non-empty string" });
          return;
        }
        if (agentHost?.handBack && body?.helpId !== undefined) {
          // first-login (BUG MO2, gate:image): a Done the page will refuse changes nothing on the screen: asked before the
          // window's bars move (a resize there moved the sign-in form under the person's finger, mid-typing).
          if (body.anyway !== true && (await agentHost.helpShowsSignIn?.(body.helpId)) === true) {
            sendJson(response, 409, { error: "the page still shows a sign-in", code: "still_sign_in" });
            return;
          }
          // native-pane: the browser's own bars, shown while the customer held control, go out of view
          // again before the run reads the page anew.
          // The browser's own bars go out of view before the run reads the page anew. A hand-back never
          // depends on the browser window: if the window does not confirm (two tries), the run resumes
          // anyway, the line below says so, and the pane shows the page as it is, scaled to fit.
          if (agentHost.helpStatus?.().helpId === body.helpId && !(await hideBars(() => windowMayChange({ control: true })))) {
            warn("native-pane: the browser window did not confirm its size at hand-back; the run resumes anyway");
          }
          const resumed = await agentHost.handBack({ helpId: body.helpId, anyway: body.anyway === true });
          // first-login (BUG MO2): the page still shows a sign-in; the card stays and says so (Carry on anyway: anyway).
          if (resumed?.still) {
            sendJson(response, 409, { error: "the page still shows a sign-in", code: "still_sign_in" });
            return;
          }
          if (!resumed) {
            sendJson(response, 409, { error: "the run is not waiting for this help request" });
            return;
          }
        }
        // Counted (chat-split) only when something was handed back: a help request, or an open live screen.
        let handedBack = body?.helpId !== undefined;
        if (body?.helpId === undefined) {
          // Only the session holding the live screen closes it (review f4).
          const closed = await liveSessions.closeFor(request.customer.sessionId, "handed_back");
          if (closed === "other") {
            sendJson(response, 409, { error: "the live screen is open in another session" });
            return;
          }
          handedBack = closed === "closed";
          // Not while a browser run works (it started while the customer held the browser): the bars then
          // stay until the run ends and a viewer's size is taken again.
          if (handedBack) await hideBars(() => windowMayChange({ control: false }));
        } else {
          await liveSessions.close("handed_back");
        }
        help = { open: false, reason: null };
        if (handedBack) liveCounted("handedBack");
        sendJson(response, 200, help);
        return;
      }

      // beta-kit: a note for the founder, kept in the tenant's own data (scripts/tester.sh feedback) and sent to the
      // founder's inbox; delivered says whether it arrived now (if not, the inbox retries it on its own).
      if (request.method === "POST" && url.pathname === "/feedback") {
        if (feedback === null) {
          sendJson(response, 503, { error: "feedback is not set up in this cell" });
          return;
        }
        const body = await readJson(request, 64 * 1024);
        const note = feedback.add({ text: body?.text, customerId: request.customer.customerId });
        const delivered = founderInbox ? await founderInbox.deliver(note) : false;
        sendJson(response, 201, { id: note.id, at: note.at, delivered });
        return;
      }

      // plans-and-upgrade (decision 26; proposed additive): the plan's meter as percents and reset times, never dollars;
      // the upgrade goes only to a plan the operator put on offer (beta credit). The agent's credential never gets here.
      if (url.pathname === "/plan" || url.pathname === "/plan/upgrade") {
        if (!agentHost?.planStatus) { sendJson(response, 503, { error: "the agent is not ready" }); return; }
        if (request.method === "GET" && url.pathname === "/plan") { await agentHost.refreshPlanUsage?.(); sendJson(response, 200, agentHost.planStatus()); return; }
        if (request.method === "POST" && url.pathname === "/plan/upgrade") {
          const body = await readJson(request, 1024);
          const result = agentHost.upgradePlan(typeof body?.to === "string" ? body.to : "");
          if (!result.ok) { sendJson(response, 409, { error: result.error }); return; }
          sendJson(response, 200, agentHost.planStatus());
          return;
        }
        sendJson(response, 405, { error: "method not allowed" });
        return;
      }

      // notices (lanes/notices.md; proposed additive): the chat, while its tab is visible, says which event it
      // showed last. A card or a run's end it showed sends no mail. Nothing else is read from the body.
      if (request.method === "POST" && url.pathname === "/notices/seen") {
        const body = await readJson(request, 1024);
        const seq = body?.seq;
        if (!Number.isSafeInteger(seq) || seq < 0) {
          sendJson(response, 400, { error: "seq must be a non-negative integer" });
          return;
        }
        mail?.notices?.seen(seq);
        pushNotices?.seen(seq);
        sendNoContent(response);
        return;
      }

      // Push notifications (contract 7q): the Settings row, forwarded to the control plane with the notify token.
      if (isPushRoute(url.pathname)) {
        await pushRoute(request, response, url, push, { readJson, sendJson });
        return;
      }

      // 7d: the customer's email settings. Customer routes (under /mail/): the agent's credential was
      // refused above. A phrase appears only in these answers, never in an event.
      if (url.pathname === "/mail/settings" || url.pathname.startsWith("/mail/settings/")) {
        await mailSettingsRoute(request, response, url, mail?.settings ?? null);
        return;
      }

      // 7c: one mail as the customer sees it, codes and sign-in links included. A customer route: the
      // agent's credential was refused above.
      const mailMatch = url.pathname.match(/^\/mail\/([A-Za-z0-9_]{1,64})$/);
      if (request.method === "GET" && mailMatch) {
        const view = mail?.view(mailMatch[1]) ?? null;
        if (view === null) {
          sendJson(response, 404, { error: "no such mail" });
          return;
        }
        sendJson(response, 200, view);
        return;
      }

      // i18n-es: the customer's language, for every device, the cell's own words and Tallis's answers. A customer route.
      if (url.pathname === LANGUAGE_ROUTE && languages !== null) {
        await languageRoute(request, response, { languages, readJson, send: sendJson, changed: () => browserLanguage?.changed(),
          // The account's language on the sign-in site, with this cell's notify token (no token yet: nothing to tell).
          tell: push ? async (lang) => (await push.call("POST", "/api/account/language", { lang }))?.status === 200 : null });
        return;
      }

      // 7e (onboarding-a): memory, the welcome, suggestion cards and chips. Customer routes: the agent's
      // credential was refused above.
      if (url.pathname === "/memory" || url.pathname.startsWith("/memory/") || url.pathname === "/onboarding"
        || url.pathname === "/suggestions" || url.pathname.startsWith("/suggestions/") || url.pathname === "/settings/suggestions") {
        await memoryRoute(request, response, url, { memory, eventLog, mail, memoryImports, del, agentHost });
        return;
      }

      // loop-self-bugs: Send problem reports on/off (Settings, Data; on by default). A customer route.
      if (url.pathname === PROBLEM_REPORTS_ROUTE) {
        if (selfWatch === null) { sendJson(response, 404, { error: "not found" }); return; }
        if (request.method === "GET") { sendJson(response, 200, { on: selfWatch.reports.on() }); return; }
        if (request.method === "PUT") {
          const body = await readJson(request, 1024);
          if (typeof body?.on !== "boolean") { sendJson(response, 400, { error: "on must be a boolean" }); return; }
          selfWatch.reports.setOn(body.on);
          sendNoContent(response);
          return;
        }
        sendJson(response, 405, { error: "method not allowed" });
        return;
      }

      // shopping lane slice 2: the customer's confirmed orders: the list, and Delete. Customer routes.
      if (url.pathname === "/orders" || url.pathname.startsWith("/orders/")) {
        ordersRoute(request, response, url, orders, del);
        return;
      }

      // 7k: old chats from other assistants (customer routes; the agent's credential was refused above). The upload
      // streams to disk; nothing of the file is logged.
      if (isOldChatsRoute(url.pathname)) {
        await oldChatsRoute(request, response, url, { archive: oldChats, del });
        return;
      }

      // tables lane (7h): the customer's tables (customer routes; the agent's credential was refused above).
      if (isTablesRoute(url.pathname)) {
        await tablesRoute(request, response, url, { tables, readJson, del });
        return;
      }

      // brain lane (7g): the customer's brain (customer routes; the agent's credential was refused above).
      if (isBrainRoute(url.pathname)) {
        await brainRoute(request, response, url, { brain, memory, eventLog, readJson, del });
        return;
      }

      // lane phone-calls: the live line, one call's transcript and End call (customer routes).
      if (isCallsRoute(url.pathname)) {
        await callsRoute(request, response, url, { calls: agentHost?.phoneCalls?.enabled ? agentHost.phoneCalls : null, sendJson });
        return;
      }

      // proof lane (7t): an action's proof picture (customer route; the agent's credential was refused above).
      if (isTelegramSettingsRoute(url.pathname)) {
        telegramSettingsRoute(request, response, url, telegram, { sendJson, onUnlink: telegramRelay.endStreams });
        return;
      }
      if (isProofRoute(url.pathname)) {
        proofRoute(request, response, url, { index: agentHost?.proofs ?? null, sendJson });
        return;
      }
      // share-result: Share with steps (customer routes; the agent's credential was refused above).
      if (isShareRoute(url.pathname)) {
        await shareRoute(request, response, url, { stateRoot: agentHost?.stateRoot ?? null, eventLog, proofs: agentHost?.proofs ?? null, client: shareClient,
          links: shareLinks, readJson, sendJson, now, onShared: (jobId) => outcomes?.record("shared", jobId) });
        return;
      }
      // outcome-signals lane: the chat's Copy, Download and Share taps, as one count per job and signal.
      if (isOutcomeRoute(url.pathname)) {
        await outcomeRoute(request, response, { outcomes, jobOfRun, jobOfFile, isJob: (jobId) => Boolean(eventLog?.after(0).some((e) => e.type === "run_started" && e.jobId === jobId)), readJson, sendJson });
        return;
      }

      // files lane: the customer's files (customer routes; the agent's credential was refused above).
      if (isFilesRoute(url.pathname)) {
        await filesRoute(request, response, url, { files, readJson, del });
        return;
      }

      // debug-replay: whether the chat records this session, and one batch of its rrweb events, kept in the
      // tenant's own data (scripts/tester.sh replay). Off unless the cell's config says recordSessions: true.
      if (url.pathname === "/recording" && (request.method === "GET" || request.method === "POST")) {
        if (request.method === "GET") {
          sendJson(response, 200, { on: recordings !== null });
          return;
        }
        if (recordings === null) {
          sendJson(response, 404, { error: "recording is off in this cell" });
          return;
        }
        const body = await readJson(request, MAX_BATCH_BYTES);
        const kept = recordings.add({ session: body?.session, seq: body?.seq, events: body?.events });
        sendJson(response, 201, { session: kept.session, seq: kept.seq });
        return;
      }

      // access lane: "What Tallis can use" (customer routes; the agent's credential was refused above).
      if (url.pathname === "/site/access" || url.pathname.startsWith("/site/access/") || url.pathname === "/site/allow") {
        await accessRoute(request, response, url, { access, eventLog, mail, siteConnect, readJson, liveOpen: () => liveSessions.status() === "open", undo });
        return;
      }

      // lane undo (7l): the Recently deleted line, and Undo (customer routes; the agent's credential was refused above).
      if (isUndoRoute(url.pathname)) {
        await undoRoute(request, response, url, { bin: undo, send: sendJson });
        return;
      }

      // wp-skills slice 2: the customer's shop (customer routes; the agent's credential was refused above).
      if (isCustomerSiteRoute(url.pathname)) {
        await customerSiteRoute(request, response, url, siteConnect, readJson);
        return;
      }
      // google-connect: the calendar and files card (customer routes; the agent's credential was refused above).
      if (isCustomerAccountRoute(url.pathname)) {
        await customerAccountRoute(request, response, url, accountConnect, readJson, accountChanges);
        return;
      }
      // mcp-client: connected apps and their call cards (customer routes; the agent's credential was refused above).
      if (isCustomerConnectorRoute(url.pathname)) {
        await customerConnectorRoute(request, response, url, connectors, readJson, connectorCalls);
        return;
      }

      // Download everything: one zip of the chat history, memory, brain, tables, files and orders (customer route).
      if (isExportAllRoute(url.pathname)) {
        await exportAllRoute(request, response, exportStores, exportTickets);
        return;
      }

      // lane trust (7o): Delete everything (one confirm; the cell starts again to finish it) and the access log.
      if (isYourDataRoute(url.pathname)) {
        await yourDataRoute(request, response, url, { host: agentHost, undo, dataDir, readJson, sendJson, exit: exitForDelete, now, warn,
          stopSharing: () => stopAllShares({ client: shareClient, links: shareLinks }),
          closeAccount: closeAccount || controlPlaneOrigin ? async () => {
            if (closeAccount) await closeAccount(request);
            else {
              const answer = await fetch(`${controlPlaneOrigin}/api/account/close`, {
                method: "POST", signal: AbortSignal.timeout(15_000), redirect: "error",
                headers: { authorization: `Bearer ${readBearer(request)}`, origin: request.headers.origin ?? "", "accept-language": languageOf(response), "content-type": "application/json" },
                body: JSON.stringify({ confirm: "close" }),
              });
              const body = await answer.json().catch(() => null);
              if (answer.status !== 200 || body?.state !== "closed") throw Object.assign(new Error(body?.error ?? "Account closure could not be confirmed. Contact support."), { statusCode: answer.status });
            }
            if (sessions && revocations) revokeAll({ registry: sessions, revocations, now });
            for (const id of new Set([...streams.keys(), liveSessions.holder(), watchSessions.holder()].filter(Boolean))) await endSession(id);
          } : null });
        return;
      }

      // lane voice (7u): the held voice note into text; the audio is never written and is wiped after the call.
      if (isVoiceRoute(url.pathname)) {
        await voiceRoute(request, response, { host: agentHost, send: sendJson, now, warn });
        return;
      }

      // named-agents lane: the customer's agents (names in /data/conversations/agents.json). A delete only hides one,
      // and never one with work going.
      // lane chats (7m): each agent's chats, under /chat/agents/:id/chats (before the agents' own routes).
      if (isChatsRoute(url.pathname)) {
        if (agentHost === null || !agentHost.ready || !agentHost.chats) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        await chatsRoute(request, response, url, { host: agentHost, readJson, del });
        return;
      }
      if (isAgentsRoute(url.pathname)) {
        if (agentHost === null || !agentHost.ready || !agentHost.agents) {
          // The runtime is known before the host is ready (no host is never the native one): the page needs it to show
          // the right surfaces meanwhile (a connect's return opens Connected sites on a Tallis cell).
          sendJson(response, 503, { error: "agent not ready", runtime: agentHost?.runtime === "openclaw" ? "openclaw" : "tallis" });
          return;
        }
        await agentsRoute(request, response, url, { runtime: agentHost.runtime === "openclaw" ? "openclaw" : "tallis", capabilities: agentHost.uiCapabilities?.() ?? {}, agents: agentHost.agents, busy: (id) => agentHost.agentBusy(id), readJson, del });
        return;
      }
      // model-choice lane: the models an agent may pick and the customer's own model key (never sent back).
      if (isModelChoiceRoute(url.pathname)) {
        if (agentHost === null || !agentHost.ready || !agentHost.ownModelKey) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        await modelChoiceRoute(request, response, url, { choices: () => agentHost.modelChoices(), own: agentHost.ownModelKey,
          check: (key) => agentHost.checkModelKey(key), zdr: agentHost.modelKeyZdr === true, offered: agentHost.modelKeyOffered === true, readJson });
        return;
      }
      if (isRoutinesRoute(url.pathname)) {
        if (agentHost === null || !agentHost.ready) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        await routinesRoute(request, response, url, { routines: agentHost.routines ?? null, del, readJson });
        return;
      }

      // show-me-once: "Show Tallis how" records the customer's steps on the agent's own tab, only while they hold the live
      // screen and no run drives the browser (the same tab rule as Point); their saved skills, and Run.
      if (isShowRoute(url.pathname)) {
        if (agentHost === null || !agentHost.ready || !agentHost.showRecorder) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        const sessionId = request.customer.sessionId ?? null;
        const mayRecord = async () => {
          const holds = liveSessions.status() === "open" && (liveSessions.heldBy(sessionId) || (sessionId == null && liveSessions.holder() == null));
          if (!holds) return { status: 409, error: "Open the browser here first.", code: "not_holder" };
          if (agentHost.browserDriven()) return { status: 409, error: "Your agent is using the browser. Show it when it waits for you.", code: "agent_working" };
          if (typeof agentHost.showOpen !== "function") return { status: 503, error: "agent not ready" };
          try {
            const [shown, own] = await Promise.all([windows.shown?.() ?? null, agentHost.agentTargetId?.().catch(() => null)]);
            const front = shown ? (shown.known ? shown.tabs.find((tab) => tab.id === shown.front) : null) : (await windows.tabs()).find((tab) => tab.active);
            if (!front || !own || front.id !== own) return { status: 409, error: "Show Tallis on your agent's own tab. Go back to it first.", code: "nothing_here" };
          } catch {
            return { status: 503, error: "the browser did not answer" };
          }
          return null;
        };
        await showRoute(request, response, url, { recorder: agentHost.showRecorder, store: agentHost.shownSkills, sessionId, readJson, mayRecord,
          open: () => agentHost.showOpen(), pageUrl: () => agentHost.showPageUrl?.() ?? null,
          admit: (input) => agentHost.sendChat({ ...input, customerSessionId: sessionId, byCustomer: true }) });
        return;
      }

      if (request.method === "POST" && url.pathname === "/chat") {
        const body = await readJson(request);
        if (typeof body.text !== "string" || body.text.trim() === "") {
          sendJson(response, 400, { error: "text is required" });
          return;
        }
        // named-agents lane: the agent it goes to (absent: Agent 1). An unknown or hidden one answers 404 (sendChat).
        if (body.agentId !== undefined && (typeof body.agentId !== "string" || !AGENT_ID.test(body.agentId))) {
          sendJson(response, 400, { error: "agentId is not an agent id" });
          return;
        }
        // lane chats (7m): the agent's chat it goes to (absent: c1). An unknown or hidden one answers 404 (sendChat).
        if (body.chatId !== undefined && (typeof body.chatId !== "string" || !CHAT_ID.test(body.chatId))) {
          sendJson(response, 400, { error: "chatId is not a chat id" });
          return;
        }
        if (typeof body.clientMessageId !== "string" || body.clientMessageId.trim() === "") {
          sendJson(response, 400, { error: "clientMessageId is required" });
          return;
        }
        if (agentHost === null || !agentHost.ready) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        // files lane: attached files by id (at most 10), each one in this cell's store now. A message the cell already
        // took answers as it did then, before its files are checked again (review F5).
        const previous = typeof agentHost.previousSend === "function" ? agentHost.previousSend(body.clientMessageId, body.agentId ?? "a1", body.chatId ?? "c1") : null;
        if (previous) {
          sendJson(response, 202, previous);
          return;
        }
        let attached = [];
        if (body.files !== undefined) {
          if (!Array.isArray(body.files) || body.files.length > 10 || body.files.some((id) => typeof id !== "string")) {
            sendJson(response, 400, { error: "files must be a list of at most 10 file ids" });
            return;
          }
          attached = [...new Set(body.files)].map((id) => files?.get(id) ?? null);
          if (attached.some((file) => file === null)) {
            sendJson(response, 400, { error: "an attached file is not in your files (deleted?)" });
            return;
          }
        }
        // point-at-page: a pointId that is not one is refused; one that is gone is dropped with a line (agent-host admit).
        if (body.pointId !== undefined && typeof body.pointId !== "string") {
          sendJson(response, 400, { error: "pointId must be a string" });
          return;
        }
        const result = await agentHost.sendChat({
          // live-browser lane: the customer's own words, now: it may take the browser from them (agent-host admit).
          byCustomer: true,
          text: body.text,
          clientMessageId: body.clientMessageId,
          ...(attached.length ? { files: attached } : {}),
          ...(body.agentId !== undefined ? { agentId: body.agentId } : {}),
          ...(body.chatId !== undefined ? { chatId: body.chatId } : {}),
          ...(body.pointId !== undefined ? { pointId: body.pointId, customerSessionId: request.customer.sessionId ?? null } : {}),
          // trust-small item 2: a test login's job never acts on a site (agent-host admit, test-login-jobs.mjs).
          ...(request.customer.scope === "agent-test" ? { testLogin: true } : {}),
        });
        // blank-slate OM5: a starter's job gets starter_tapped (ids and the card's kind only).
        // A request that waits in the queue may answer without its jobId: its job is named after its message (msg_<id>, job_<id>).
        const startedJob = result?.jobId ?? (/^msg_[a-f0-9]{32}$/.test(String(result?.messageId ?? "")) ? `job_${result.messageId.slice(4)}` : null);
        if (memory && eventLog && startedJob) {
          try {
            const tapped = starterJob({ files: memory.files, text: body.text, jobId: startedJob, agentId: body.agentId ?? "a1", chatId: body.chatId ?? "c1", now: () => memory.now() });
            if (tapped) eventLog.append(tapped);
          } catch { /* a count, never the send */ }
        }
        sendJson(response, 202, result);
        return;
      }

      // blank-slate OM5: chat_opened { agentId, chatId }, sent by the chat when it comes into view the first time or after
      // more than 30 minutes away. Ids only; a second one within a minute (two tabs) is dropped.
      if (request.method === "POST" && url.pathname === "/chat/opened") {
        const body = await readJson(request, 4096);
        const agentId = typeof body?.agentId === "string" && AGENT_ID.test(body.agentId) ? body.agentId : "a1";
        const chatId = typeof body?.chatId === "string" && CHAT_ID.test(body.chatId) ? body.chatId : "c1";
        if (eventLog) {
          const last = eventLog.after(Math.max(0, eventLog.events.length - 500)).findLast((event) => event.type === "chat_opened");
          if (!last || now() - Date.parse(last.at) > 60_000) eventLog.append({ type: "chat_opened", agentId, chatId });
        }
        sendNoContent(response);
        return;
      }

      // send-once item 2: Try again on a "Not sent" result (the same request as a new job; a second tap gives the same job).
      if (request.method === "POST" && url.pathname === "/chat/retry") {
        if (agentHost === null || !agentHost.ready) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        const body = await readJson(request);
        sendJson(response, 200, await agentHost.retryNotSent(body?.receiptId, { testLogin: request.customer.scope === "agent-test" }));
        return;
      }

      // drive-it slice 3: a contact card's Use (the customer's edited draft goes as their own message to that one person;
      // a second tap gives the same job) and Not this person.
      const contactRoute = /^\/contacts\/([^/]+)\/(use|dismiss)$/.exec(url.pathname);
      if (request.method === "POST" && contactRoute) {
        if (agentHost === null || !agentHost.ready || !agentHost.contacts) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        if (contactRoute[2] === "use") {
          const body = await readJson(request);
          // send-once rule 1: the card's Send ({ send: true }) is the customer's approval of that exact message.
          sendJson(response, 200, await agentHost.contacts.use(contactRoute[1], body?.text, { approve: body?.send === true }));
          return;
        }
        await agentHost.contacts.dismiss(contactRoute[1]);
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      }

      // privacy-guard (decision 76): the one tap answer to "Use '<words>' ...?" (yes or leave_out), the customer's only.
      const privateAskRoute = /^\/chat\/private-asks\/(pask_[a-z0-9]{6,40})$/.exec(url.pathname);
      if (request.method === "POST" && privateAskRoute) {
        if (agentHost === null || !agentHost.ready) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        const body = await readJson(request, 1024);
        const out = await agentHost.answerPrivateAsk(privateAskRoute[1], body?.answer);
        sendJson(response, out.status, out.body);
        return;
      }

      // A request waiting in the queue (parallel-jobs lane): cancelled before it starts. 409 once it started.
      if (request.method === "POST" && url.pathname === "/chat/cancel") {
        const body = await readJson(request);
        if (typeof body.jobId !== "string" || body.jobId.trim() === "") {
          sendJson(response, 400, { error: "jobId is required" });
          return;
        }
        if (agentHost === null || !agentHost.ready) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        sendJson(response, 200, agentHost.cancelQueued({ jobId: body.jobId }));
        return;
      }

      if (url.pathname === "/chat/relationships") {
        if (request.method!=="GET") {sendJson(response,405,{error:"method not allowed"});return;}
        const runId=url.searchParams.get('runId');
        if (!runId || !/^run_[a-z0-9]+$/.test(runId)) {sendJson(response,400,{error:"runId is required"});return;}
        sendJson(response,200,{relationships:agentHost?.relationshipStatus?.(runId) ?? []});return;
      }
      if (url.pathname === "/chat/checkpoint") {
        if (request.method !== "POST") { sendJson(response,405,{error:"method not allowed"}); return; }
        const body=await readJson(request,1024);
        if (![body?.runId,body?.jobId,body?.agentId,body?.chatId].every((v)=>typeof v === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(v))) {sendJson(response,400,{error:"runId, jobId, agentId and chatId are required"});return;}
        if (!agentHost?.ready || !agentHost.checkpointStatus) {sendJson(response,503,{error:"agent not ready"});return;}
        sendJson(response,200,await agentHost.checkpointStatus({runId:body.runId,jobId:body.jobId,agentId:body.agentId,chatId:body.chatId}));return;
      }

      if (url.pathname === "/chat/continue") {
        if (request.method !== "POST") { sendJson(response, 405, { error: "method not allowed" }); return; }
        const body = await readJson(request, 1024);
        if (![body?.runId, body?.jobId, body?.agentId, body?.chatId].every((v) => typeof v === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(v))) { sendJson(response, 400, { error: "runId, jobId, agentId and chatId are required" }); return; }
        if (!agentHost?.ready || !agentHost.continueSavedRun) { sendJson(response, 503, { error: "agent not ready" }); return; }
        try { sendJson(response, 200, await agentHost.continueSavedRun({ runId: body.runId, jobId: body.jobId, agentId: body.agentId, chatId: body.chatId })); }
        catch (error) { sendJson(response, 409, { error: String(error.message ?? "This saved step cannot continue.") }); }
        return;
      }

      // stuck-jobs lane (ChatStopRequest): "Stop this job" on a waiting card. 404 when that run does not wait now.
      if (url.pathname === "/chat/stop") {
        if (request.method !== "POST") { sendJson(response, 405, { error: "method not allowed" }); return; }
        const body = await readJson(request, 1024);
        if (typeof body?.runId !== "string" || body.runId.trim() === "") { sendJson(response, 400, { error: "runId is required" }); return; }
        if (agentHost === null || !agentHost.ready || !agentHost.stopRun) { sendJson(response, 503, { error: "agent not ready" }); return; }
        sendJson(response, 200, await agentHost.stopRun({ runId: body.runId }));
        return;
      }

      // browser-jobs lane (ChatStopRequest): Stop on one running job's status line; every other job goes on.
      if (url.pathname === "/chat/stop-job") {
        if (request.method !== "POST") { sendJson(response, 405, { error: "method not allowed" }); return; }
        const body = await readJson(request, 1024);
        if (typeof body?.runId !== "string" || body.runId.trim() === "") { sendJson(response, 400, { error: "runId is required" }); return; }
        if (agentHost === null || !agentHost.ready || !agentHost.stopJob) { sendJson(response, 503, { error: "agent not ready" }); return; }
        sendJson(response, 200, await agentHost.stopJob({ runId: body.runId }));
        return;
      }

      // no-surprise-bills: Stop all. { stopped, cancelled, left }; a second tap tries what was left again.
      if (url.pathname === "/chat/stop-all") {
        if (request.method !== "POST") { sendJson(response, 405, { error: "method not allowed" }); return; }
        if (agentHost === null || !agentHost.ready || !agentHost.stopAll) { sendJson(response, 503, { error: "agent not ready" }); return; }
        sendJson(response, 200, await agentHost.stopAll());
        return;
      }

      if (request.method === "POST" && url.pathname.startsWith("/broker/")) {
        if (agentHost === null || !agentHost.ready) {
          sendJson(response, 503, { error: "agent not ready" });
          return;
        }
        if (url.pathname === "/broker/answer") {
          const body = await readJson(request);
          if (typeof body.proposalId !== "string" || !["approved", "rejected"].includes(body.answer)) {
            sendJson(response, 400, { error: "proposalId and answer are required" });
            return;
          }
          // reject-reason: optional words with a reject only (400 with approved, or past 300 characters).
          const reason = cleanReason(body.reason, body.answer);
          await agentHost.answer({
            proposalId: body.proposalId, answer: body.answer,
            ...(typeof body.actionSha256 === "string" ? { actionSha256: body.actionSha256 } : {}),
            ...(reason ? { reason } : {}),
          });
          // Kept for the next job as the customer's own words; a memory that fails never undoes the reject.
          if (reason) { try { memory?.rememberRejectReason(reason); } catch { /* the reject stands */ } }
          sendJson(response, 202, { accepted: true });
          return;
        }
        // one-tap-job (contract 3g): the plan card's one tap. keep omitted = every line.
        if (url.pathname === "/broker/plan-answer") {
          const body = await readJson(request);
          if (typeof body.planId !== "string" || !["approved", "rejected"].includes(body.answer) || typeof body.planSha256 !== "string") {
            sendJson(response, 400, { error: "planId, answer and planSha256 are required" });
            return;
          }
          await agentHost.answerPlan({ planId: body.planId, answer: body.answer, planSha256: body.planSha256, ...(body.keep !== undefined ? { keep: body.keep } : {}) });
          sendJson(response, 202, { accepted: true });
          return;
        }
        // one-tap-job (contract 3g, integrator 0e848ac0): an end report answer starts one follow-up job; a second tap
        // gives the same job.
        if (url.pathname === "/broker/report-answer") {
          const body = await readJson(request);
          if (typeof body.reportId !== "string" || typeof body.questionId !== "string" || typeof body.optionId !== "string") {
            sendJson(response, 400, { error: "reportId, questionId and optionId are required" });
            return;
          }
          sendJson(response, 200, await agentHost.answerReport({ reportId: body.reportId, questionId: body.questionId, optionId: body.optionId }));
          return;
        }
        if (url.pathname === "/broker/resolve") {
          const body = await readJson(request);
          if (typeof body.attemptId !== "string" || !["done", "not_done"].includes(body.state) || typeof body.note !== "string") {
            sendJson(response, 400, { error: "attemptId, state and note are required" });
            return;
          }
          const receipt = await agentHost.resolveAttempt({ attemptId: body.attemptId, state: body.state, note: body.note });
          sendJson(response, 200, { receipt });
          return;
        }
        if (url.pathname === "/broker/clear-stop") {
          await agentHost.clearStop();
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
          return;
        }
        // site-guard lane: the customer's "Try again now" on a site stopped for the day (recorded by the broker).
        if (url.pathname === "/broker/clear-site-stop") {
          const body = await readJson(request);
          if (typeof body.site !== "string" || body.site === "" || body.site.length > 260) {
            sendJson(response, 400, { error: "site is required" });
            return;
          }
          await agentHost.clearSiteStop({ site: body.site });
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
          return;
        }
        if (url.pathname === "/broker/invitation-defaults") {
          const body = await readJson(request);
          if (body.inheritedDefaultOnly !== true || Object.keys(body).some(key => key !== "inheritedDefaultOnly")) {
            sendJson(response, 400, { error: "an inherited invitation migration takes only inheritedDefaultOnly: true" });
            return;
          }
          if (typeof agentHost.migrateInheritedInvitationDefaults !== "function") {
            sendJson(response, 503, { error: "inherited invitation migration is unavailable" });
            return;
          }
          sendJson(response, 200, await agentHost.migrateInheritedInvitationDefaults());
          return;
        }
        if (url.pathname === "/broker/preview") {
          const body = await readJson(request);
          if (body.inheritedDefaultOnly === true) {
            if (Object.keys(body).some((key) => key !== "inheritedDefaultOnly")) {
              sendJson(response, 400, { error: "an inherited Preview migration takes only inheritedDefaultOnly" });
              return;
            }
            if (typeof agentHost.migrateInheritedPreview !== "function") {
              sendJson(response, 503, { error: "inherited Preview migration is unavailable" });
              return;
            }
            sendJson(response, 200, await agentHost.migrateInheritedPreview());
            return;
          }
          if (typeof body.on !== "boolean") {
            sendJson(response, 400, { error: "on must be a boolean" });
            return;
          }
          await agentHost.setPreview(body.on);
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
          return;
        }
        sendJson(response, 404, { error: "not found" });
        return;
      }

      // make-it-yours: the cell's own name, color and mark; the manifest and home-screen icons in its color (public:
      // the phone fetches them with no session, and they hold only the color and the mark).
      if (looks !== null && (isLookRoute(url.pathname) || isLookPublicRoute(url.pathname))) {
        await lookRoute(request, response, url, { looks, eventLog, readJson, headers: CHAT_HEADERS });
        return;
      }
      // review-ask: the review line under the 3rd finished job; never while a job runs or waits in the queue.
      if (isReviewAskRoute(url.pathname)) {
        if (reviewAsks === null) { sendJson(response, 200, { runId: null, url: null }); return; }
        await reviewAskRoute(request, response, url, { asks: reviewAsks, eventLog, sessionId: request.customer?.sessionId ?? null, readJson,
          busy: () => Boolean(agentHost?.current) || (agentHost?.queue?.length ?? 0) > 0 });
        return;
      }
      // weekly-summary: the "Your week" card, once, from the cell's own records.
      if (isWeekRoute(url.pathname)) {
        await weekRoute(request, response, url, { weeks, eventLog, readJson });
        return;
      }
      // cohorts: the disappointment question at the chat's end; never while a job runs or waits in the queue.
      if (isEllisRoute(url.pathname)) {
        if (ellisAsks === null || eventLog === null) { sendJson(response, 200, { ask: false }); return; }
        await ellisRoute(request, response, url, { store: ellisAsks, events: () => eventLog.after(0), readJson,
          automation: () => (typeof agentHost?.stateRoot === "string" ? automationAgents(agentHost.stateRoot) : new Set()),
          busy: () => Boolean(agentHost?.current) || (agentHost?.queue?.length ?? 0) > 0 });
        return;
      }

      if (request.method === "GET") {
        // Push notifications: the chat's service worker lives under /assets/ (the hosts' front door passes it) and
        // serves the whole chat, so its scope may be "/".
        const headers = url.pathname === "/assets/sw.js" ? { ...CHAT_HEADERS, "service-worker-allowed": "/" } : CHAT_HEADERS;
        await serveLiveAsset(url.pathname === "/" ? "index.html" : url.pathname.slice(1), staticRoot, response, "not found", headers, { request, hashed: true });
        return;
      }

      sendJson(response, 404, { error: "not found" });
    } catch (error) {
      // The broker process is restarting (or busy in another process): the customer may try again.
      if (brokerUnavailable(error)) {
        sendJson(response, 503, { error: "Tallis is not ready yet. Try again in a moment." });
        return;
      }
      const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
      sendJson(response, status, { error: status === 500 ? "internal server error" : error.message });
    }
  });
  server.on("upgrade", (request, socket, head) => {
    void (async () => {
      const url = new URL(request.url ?? "/", "http://cell.local");
      // chat-split: a watcher's socket goes to the view-only server only, never to the control one.
      const watch = url.pathname.match(/^\/watch\/([0-9a-f-]+)\/(websockify)$/);
      if (watch) {
        const authorization = await watchSessions.authorize(watch[1], readCookie(request, "tallis_live_watcher"));
        if (!authorization.ok) {
          refuseUpgrade(socket, authorization.status, authorization.status === 401 ? "watcher required" : "watch session closed");
          return;
        }
        proxyLiveWebSocket({
          request, socket, head,
          backendPort: watchBackendPort,
          path: watch[2],
          session: authorization.session,
          liveSessions: watchSessions,
        });
        return;
      }
      // screencast spike: the control session's screencast. The same controller cookie as the VNC socket; the socket
      // closes with the session (a run takes the browser, hand-back, expiry); each input event asks the pane rules again.
      const cast = url.pathname.match(/^\/live\/([0-9a-f-]+)\/cast$/);
      if (cast) {
        const authorization = await liveSessions.authorize(cast[1], readCookie(request, "tallis_live_controller"));
        if (!authorization.ok) {
          refuseUpgrade(socket, authorization.status, authorization.status === 401 ? "live-view controller required" : "live-view session closed");
          return;
        }
        const viewer = acceptWebSocket(request, socket, head);
        if (viewer === null) return;
        if (!attachWhileOpen(liveSessions, authorization.session, cast[1], socket)) return;
        const screencast = new ScreencastSession({
          socket: viewer,
          connect: connectCdp,
          // The tab in front of the main window: the window the VNC pane shows (BrowserWindows.measure).
          tab: () => castTab(() => liveSessions.isOpen(cast[1]) && !browserDriven()),
          may: () => liveSessions.isOpen(cast[1]) && !browserDriven(),
          beforeEmulate: async () => windows.learnBars?.(),
          // native-browse: a phone viewer's tab also says it is a phone only for tenants flagged "mobile-agent" (release-rings).
          mobileAgent: flags.includes("mobile-agent"),
          prompts: browserScreen ? { screen: browserScreen, area: async () => (await windows.measure()).page } : null,
        });
        // browser-tabs: a tab the pane picks shows at once (the cast also checks every second on its own).
        const unfollow = windows.onTabs?.(() => { void screencast.follow(); });
        if (unfollow) viewer.onClose(unfollow);
        await screencast.start().catch(() => { screencast.stop(); });
        return;
      }
      const match = url.pathname.match(/^\/live\/([0-9a-f-]+)\/(websockify)$/);
      if (!match) {
        refuseUpgrade(socket, 410, "live-view session closed");
        return;
      }
      const authorization = await liveSessions.authorize(
        match[1],
        readCookie(request, "tallis_live_controller"),
      );
      if (!authorization.ok) {
        refuseUpgrade(
          socket,
          authorization.status,
          authorization.status === 401 ? "live-view controller required" : "live-view session closed",
        );
        return;
      }
      proxyLiveWebSocket({
        request,
        socket,
        head,
        backendPort: liveBackendPort,
        path: match[2],
        session: authorization.session,
        liveSessions,
      });
    })().catch(() => socket.destroy());
  });
  // Sessions revoked from outside this process (revoke-all) keep no open stream or live screen: checked every
  // revokedSweepMs, and on demand in tests.
  const sweepRevoked = async () => {
    const before = sessions?.revokedBefore() ?? 0;
    // Every session with an open stream, and every session holding a live or a watch screen (a watch
    // page needs no stream of its own: review f1).
    const holders = [liveSessions.holder(), watchSessions.holder()].filter((id) => typeof id === "string");
    for (const id of new Set([...streams.keys(), ...holders])) {
      const entry = sessions?.get(id) ?? null;
      if (revoked(id) || (entry !== null && entry.iat !== null && entry.iat <= before)) await endSession(id);
    }
  };
  if (sessions !== null && revokedSweepMs > 0) {
    const sweep = setInterval(() => { sweepRevoked().catch(() => {}); }, revokedSweepMs);
    sweep.unref?.();
    server.once("close", () => clearInterval(sweep));
  }
  server.sweepRevoked = sweepRevoked;
  // At start (review f7): a view-only server left running by an earlier cell server has no session and
  // no expiry. It is stopped and its secret replaced; until that works, no watch session opens.
  server.stopOrphanWatch = () => watchSessions.release();
  server.once("close", () => { try { windows.close(); } catch { /* nothing open */ } });
  if (unsubscribeMetrics) server.once("close", () => unsubscribeMetrics());
  if (selfWatch) server.once("close", () => selfWatch.close());
  if (pushNotices) server.once("close", () => pushNotices.close());
  if (retention) server.once("close", () => retention.close());
  server.once("close", () => telegramRelay.endStreams());
  return server;
}

function sendNoContent(response) {
  response.writeHead(204, { "cache-control": "no-store" });
  response.end();
}

// The agent's own address for the email card, or null (no mail, or no handle yet).
function mailAddressOf(mail) {
  try { return mail?.settings?.view()?.address ?? null; } catch { return null; }
}

// 7e routes (contract 7e; lane onboarding-a). Nothing here sends, starts a job or opens a page: a card
// or a chip only fills the customer's composer in the chat. Memory text never goes into an event or
// metrics.json. Two routes beyond the contract's list, proposed for 7e: POST /suggestions/tap { id } (the
// tap counter) and GET /settings/suggestions (the switch's state); and PUT /settings/suggestions also
// takes { resetHidden: true } (the Memory view's reset of hidden chip kinds).
// shopping lane slice 2: GET /orders (newest first, plain text) and DELETE /orders/<id>.
function ordersRoute(request, response, url, orders, del = null) {
  if (orders === null) { sendJson(response, 503, { error: "orders are not set up in this cell" }); return; }
  if (request.method === "GET" && url.pathname === "/orders") { sendJson(response, 200, orders.list()); return; }
  const match = url.pathname.match(/^\/orders\/(ord_[a-f0-9]{32})$/);
  if (match && request.method === "DELETE") {
    // lane undo (7l): 200 with { deleted } when the cell keeps an Undo; 204 as before when it does not.
    if (del?.order) { const deleted = del.order(match[1]); if (deleted) sendJson(response, 200, { deleted }); else sendJson(response, 404, { error: "no such order" }); return; }
    if (orders.delete(match[1])) sendNoContent(response); else sendJson(response, 404, { error: "no such order" });
    return;
  }
  sendJson(response, 404, { error: "not found" });
}

async function memoryRoute(request, response, url, { memory, eventLog, mail, memoryImports = null, del = null, agentHost = null }) {
  if (memory === null) {
    sendJson(response, 503, { error: "memory is not set up in this cell" });
    return;
  }
  const method = request.method;
  const path = url.pathname;
  // 7i: import from another assistant. The paste is never logged; the preview writes nothing.
  if (isMemoryImportRoute(path)) { await memoryImportRoute(request, response, url, { memoryImports, readJson }); return; }
  if (method === "GET" && path === "/memory") { sendJson(response, 200, memory.list()); return; }
  if (method === "POST" && path === "/memory") {
    const body = await readJson(request, 16 * 1024);
    const { item, created } = memory.add({ key: body?.key ?? null, text: body?.text, revision: body?.revision });
    sendJson(response, created ? 201 : 200, item);
    return;
  }
  if (method === "GET" && path === "/memory/export") {
    const body = JSON.stringify(memory.export(), null, 2);
    response.writeHead(200, {
      "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store",
      "content-disposition": "attachment; filename=\"tallis-memory.json\"", "x-content-type-options": "nosniff",
    });
    response.end(body);
    return;
  }
  // lane memory-learns: what Tallis learned from what the customer did. GET the switch and the list; PUT the switch;
  // DELETE one (the chat's Undo, Settings' Forget: gone at once); POST .../shown (the chat showed its line once);
  // PATCH .../{share} (only for Tallis, the default, or usable on other sites).
  if (path === "/memory/learned") {
    if (method === "GET") { sendJson(response, 200, memory.learned()); return; }
    if (method === "PUT") {
      const body = await readJson(request, 1024);
      sendJson(response, 200, memory.setLearning(body?.on));
      return;
    }
    sendJson(response, 405, { error: "method not allowed" });
    return;
  }
  const learnedMatch = path.match(/^\/memory\/learned\/(lrn_[a-f0-9]{20})(\/shown)?$/);
  if (learnedMatch) {
    if (!learnedMatch[2] && method === "DELETE") {
      if (memory.forgetLearned(learnedMatch[1])) sendNoContent(response); else sendJson(response, 404, { error: "no such learned item" });
      return;
    }
    if (!learnedMatch[2] && method === "PATCH") {
      const body = await readJson(request, 1024);
      sendJson(response, 200, memory.setLearnedShare(learnedMatch[1], body?.share));
      return;
    }
    if (learnedMatch[2] && method === "POST") { sendJson(response, 200, memory.learnedShown(learnedMatch[1])); return; }
    sendJson(response, 405, { error: "method not allowed" });
    return;
  }
  const itemMatch = path.match(/^\/memory\/(mem_[a-f0-9]{1,32})$/);
  if (itemMatch && method === "PATCH") {
    const body = await readJson(request, 16 * 1024);
    // memory-share: the switch, or a correction; never both in one request.
    if (body && Object.hasOwn(body, "share")) {
      if (Object.hasOwn(body, "text")) { sendJson(response, 400, { error: "change the text or the switch, not both" }); return; }
      sendJson(response, 200, memory.setShare(itemMatch[1], { share: body.share, revision: body.revision }));
      return;
    }
    sendJson(response, 200, memory.correct(itemMatch[1], { text: body?.text, revision: body?.revision }));
    return;
  }
  if (itemMatch && method === "DELETE") {
    // lane undo (7l): 200 with { deleted } (null when it was already forgotten) when the cell keeps an Undo.
    if (del?.memory) { sendJson(response, 200, { deleted: del.memory(itemMatch[1]) }); return; }
    memory.forget(itemMatch[1]); sendNoContent(response); return;
  }
  if (method === "GET" && path === "/onboarding") {
    const view = memory.onboarding();
    if (view.state === "new") memory.onboardingShown();
    sendJson(response, 200, view);
    return;
  }
  if (method === "POST" && path === "/onboarding") {
    const body = await readJson(request, 16 * 1024);
    // blank-slate OM2 (decision 12b addendum): starters from whatever she gave (a skip gives nothing: the fallback cards).
    if (body?.skip === true) {
      memory.skip();
      startStarters({ writer: null, files: memory.files, answers: {}, lang: languageOf(response) });
      sendJson(response, 200, { state: "skipped", firstPrefill: null });
      return;
    }
    if (body?.reopen === true) { memory.reopen(); sendJson(response, 200, { state: "new", firstPrefill: null }); return; }
    const answers = {};
    for (const name of ["role", "target", "place", "helpWith"]) {
      if (body?.[name] === undefined || body[name] === null) continue;
      if (typeof body[name] !== "string") { sendJson(response, 400, { error: `${name} must be text` }); return; }
      answers[name] = body[name];
    }
    memory.answer(answers);
    welcomeMissionFor(agentHost, { memory, answers, lang: languageOf(response) });
    // Codex review P2: her first message too, when she sent one before the welcome was done (the cell's own model only).
    const firstMessage = eventLog?.after(0).find((event) => event.type === "customer_message")?.text ?? "";
    startStarters({ writer: agentHost?.ready ? agentHost.starters ?? null : null, files: memory.files, answers: memory.profile(), lang: languageOf(response), firstMessage });
    sendJson(response, 200, { state: "done", firstPrefill: firstPrefill(memory.profile(), languageOf(response), i18nOf(response)) });
    return;
  }
  if (method === "GET" && path === "/suggestions") {
    const context = url.searchParams.get("context") ?? "empty";
    const settings = memory.suggestionSettings();
    const now = memory.now();
    if (context === "empty") {
      const templates = () => emptySuggestions({ profile: memory.profile(), tried: memory.triedKinds(), settings, runsDone: memory.jobsDone(),
        mailAddress: mailAddressOf(mail), now, lang: languageOf(response), words: i18nOf(response) });
      // blank-slate UI4 (ui-simplify): after her first day, her own last jobs come first ("continue"); then OM2's starters
      // after the welcome (or, past 3 s, the template cards minus blanks); then the template cards (no blanks either: UI1).
      const going = settings.on === false ? [] : continueCards({ events: eventLog?.after(0) ?? [], now, lang: languageOf(response), words: i18nOf(response) });
      const starters = going.length ? null : await emptyCards({ files: memory.files, writer: agentHost?.starters ?? null, settings, now: () => memory.now(),
        fallback: () => emptySuggestions({ profile: memory.profile(), tried: memory.triedKinds(), settings, runsDone: memory.jobsDone(), mailAddress: mailAddressOf(mail), now, lang: languageOf(response), words: i18nOf(response), ready: true }) });
      const cards = going.length ? going : starters ?? templates();
      memory.shownCards(cards, "card");
      sendJson(response, 200, cards);
      return;
    }
    if (context === "after_run") {
      const chips = afterRunSuggestions({ events: eventLog?.after(0) ?? [], runId: url.searchParams.get("runId") ?? "", profile: memory.profile(), settings, now, lang: languageOf(response), words: i18nOf(response) });
      memory.shownCards(chips, "chip");
      sendJson(response, 200, chips);
      return;
    }
    sendJson(response, 400, { error: "context must be empty or after_run" });
    return;
  }
  if (method === "POST" && path === "/suggestions/dismiss") {
    const body = await readJson(request, 4096);
    memory.dismiss({ id: body?.id, scope: body?.scope });
    sendNoContent(response);
    return;
  }
  if (method === "POST" && path === "/suggestions/tap") {
    const body = await readJson(request, 4096);
    memory.tapped(body?.id);
    noteStarterTap({ files: memory.files, id: body?.id, now: () => memory.now() });   // OM5: linked to the job it starts
    sendNoContent(response);
    return;
  }
  if (method === "GET" && path === "/settings/suggestions") {
    const settings = memory.suggestionSettings();
    sendJson(response, 200, { on: settings.on, hiddenKinds: settings.hidden.chips });
    return;
  }
  if (method === "PUT" && path === "/settings/suggestions") {
    const body = await readJson(request, 4096);
    const resetHidden = body?.resetHidden === true;
    if (typeof body?.on !== "boolean" && !resetHidden) { sendJson(response, 400, { error: "on must be a boolean" }); return; }
    memory.setSuggestions({ ...(typeof body.on === "boolean" ? { on: body.on } : {}), resetHidden });
    sendNoContent(response);
    return;
  }
  sendJson(response, 404, { error: "not found" });
}

// 7d routes. settings: openCellMail's settings API, or null when the cell has no mail.
async function mailSettingsRoute(request, response, url, settings) {
  if (settings === null) {
    sendJson(response, 404, { error: "email is not set up in this cell" });
    return;
  }
  try {
    if (request.method === "GET" && url.pathname === "/mail/settings") {
      sendJson(response, 200, settings.view());
      return;
    }
    if (request.method === "POST" && url.pathname === "/mail/settings/handle") {
      const body = await readJson(request, 4 * 1024);
      sendJson(response, 200, await settings.setHandle(body?.handle));
      return;
    }
    // Notices: "Email me when Tallis needs me" { on, to? }; `to` must be an allowed address (7d, additive).
    if (request.method === "POST" && url.pathname === "/mail/settings/notices") {
      const body = await readJson(request, 1024);
      sendJson(response, 200, await settings.setNotices(body));
      return;
    }
    if (request.method === "POST" && url.pathname === "/mail/settings/allowed") {
      const body = await readJson(request, 4 * 1024);
      sendJson(response, 200, await settings.addAllowed(body?.address));
      return;
    }
    const remove = url.pathname.match(/^\/mail\/settings\/allowed\/([^/]{1,1024})$/);
    if (request.method === "DELETE" && remove) {
      let address;
      try { address = decodeURIComponent(remove[1]); } catch { sendJson(response, 400, { error: "the address is not URL-encoded" }); return; }
      sendJson(response, 200, await settings.removeAllowed(address));
      return;
    }
    sendJson(response, 404, { error: "not found" });
  } catch (error) {
    if ((Number.isInteger(error?.status) && error.status < 500) || error?.status === 503) {
      sendJson(response, error.status, { error: error.message, ...(error.refused ? { refused: error.refused } : {}) });
      return;
    }
    if (Number.isInteger(error?.statusCode)) throw error;
    // The provisioner was unreachable or answered something unexpected. A change to the allowed list is
    // kept and finished when the host answers (email 2d); nothing else changed here.
    sendJson(response, 502, { error: "The change could not be confirmed right now. Reload in a minute to see where it stands." });
  }
}

// CellConfig.mail checked, and its credential present and usable; null when the cell has no mail.
// Email self-serve: with no mail_credential mounted, a config that names the host's provisioner is a vended
// cell (its AWS credentials come from POST /credentials, memory only); without a provisioner it is refused.
export function readMailSettings(config, tenantId, secretsDir = "/run/secrets") {
  if (config.mail === undefined || config.mail === null) return null;
  const mail = checkMailConfig(config.mail, tenantId || null);
  if (!existsSync(`${secretsDir}/mail_credential`) && Object.hasOwn(mail, "provisionerUrl")) return mail;
  parseMailCredential(readPrivateCredential(`${secretsDir}/mail_credential`), { ini: false });
  return mail;
}

// Whether a checked mail config runs on vended credentials (no mail_credential mounted).
export function mailIsVended(mail, secretsDir = "/run/secrets") {
  return mail !== null && !existsSync(`${secretsDir}/mail_credential`);
}

// 7d: the host's MailProvisioner, when the host adapter gives one: its URL (CellMailConfig.provisionerUrl,
// email round 2b; the TALLIS_MAIL_PROVISIONER_URL env var is no longer read, Jev 0.25: my call) and
// mail_provision_credential mounted. Either one without the other stops the start, and so does the
// credential in a cell without mail; neither: the settings show, but the handle and the allowed list
// cannot change (503, email 2c).
// The token is checked (private, a provisioner token) and never kept here: the client reads its file
// at each call and sends it only in the Authorization header.
export async function readMailProvisioner(mail, secretsDir = "/run/secrets") {
  const credentialPath = `${secretsDir}/mail_provision_credential`;
  const url = mail?.provisionerUrl;
  const mounted = existsSync(credentialPath);
  if (url === undefined && !mounted) return null;
  if (url === undefined) {
    throw new Error(mail ? "mail_provision_credential is mounted but CellMailConfig.provisionerUrl is not set"
      : "mail_provision_credential is mounted but the cell has no mail");
  }
  if (!mounted) throw new Error("CellMailConfig.provisionerUrl is set but mail_provision_credential is not mounted");
  checkProvisionerUrl(url);
  readProvisionToken(credentialPath);
  const { HttpMailProvisioner } = await import("../../packages/mail/src/index.ts");
  return new HttpMailProvisioner({ url, credentialPath });
}

async function readRuntimeOptions() {
  let forgetLog = null;
  // Said on /health, so health.sh mails it (Codex review: a log that fails must not pass quietly).
  let forgetLogError = null;
  const configPath = process.env.TALLIS_CONFIG_PATH ?? "/run/tallis/config.json";
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  // lane trust (7o): a Delete everything that was asked finishes here, before any store opens. When it could not finish
  // (the browser's wipe failed), the agent host takes no work until it does (Codex review 2), and it is tried again each
  // minute, one try at a time; the folders are never emptied twice.
  const deleteWarn = (line) => process.stderr.write(`${line}\n`);
  const deletePending = await finishDeleteAll({ warn: deleteWarn }) === "deleting";
  // cell-hardening (st-key-proxy): in the cell image the model and risk keys are the key proxy's alone (its own OS user);
  // this process cannot read them and sends the proxy's token instead. The proxy checks both keys at its own start.
  const keyProxy = keyProxyOf();
  if (keyProxy) await waitForToken(keyProxy);
  const secrets = validateRuntimeSecrets({
    ...(keyProxy ? {} : {
      modelCredential: readFileSync("/run/secrets/model_credential", "utf8"),
      riskCredential: readFileSync("/run/secrets/risk_credential", "utf8"),
    }),
    agentCredential: readFileSync("/run/secrets/broker_agent_credential", "utf8"),
    customerSessionKey: readFileSync("/run/secrets/customer_session_key", "utf8"),
  });
  const tenantId = process.env.TALLIS_TENANT_ID ?? "";
  // The agent's own address (7c): only with CellConfig.mail and its mail_credential mounted. A mail
  // config that is not well formed, not this tenant's, or has no usable credential stops the start
  // (never a cell that looks like it has mail and silently has none). Checked here, never kept here:
  // the AWS clients read the file again at each call. Checked before the agent host opens, so a cell
  // set up half way starts nothing (email round 2b).
  const mailConfig = readMailSettings(config, tenantId);
  const provisioner = await readMailProvisioner(mailConfig);
  // 7e: the customer's memory (/data/memory). The agent reads its profile block from the same store at every
  // start and resume (a Runner dependency), never through a job, an event or the broker.
  // lane undo (7l): deleted items wait here 24 h for an Undo; the purge timer starts with the server.
  const undo = new UndoBin();
  // fleet-auto (decision 12b): each forget is logged, and applied again at each start, so a restore from backup keeps
  // forgotten things forgotten (forget-log.mjs). A log that cannot open leaves the cell working, and says so.
  try { forgetLog = new ForgetLog(); } catch (error) { forgetLogError = "it does not open"; process.stderr.write(`forget log: ${error.message}\n`); }
  const memory = new MemoryStore({ forgetLog });
  // files lane: the customer's files (/data/files). The agent reaches them only through its file tools.
  const files = new FileStore();
  files.sweep();
  void files.resumeText().catch((error) => process.stderr.write(`files: ${error.message}\n`));
  // brain lane (decision 31): the customer's brain (/data/brain). A brain that cannot open leaves the cell working
  // without it: no brain tools for the agent, and the /brain routes answer 503.
  let brain = null;
  try { brain = new BrainStore({ forgetLog }); } catch (error) { process.stderr.write(`brain: ${error.message}\n`); }
  if (forgetLog) {
    try {
      const again = applyForgetLog({ log: forgetLog, memory, brain });
      if (again.memory + again.learned + again.brain) process.stderr.write(`forget log: forgot again after a restore: ${again.memory} memory, ${again.learned} learned, ${again.brain} brain\n`);
    } catch (error) { forgetLogError = "it was not applied at the start"; process.stderr.write(`forget log: not applied (${error.message})\n`); }
  }
  // tables lane (7h): the customer's tables (/data/tables). Like the brain, a store that cannot open leaves the cell
  // working without it.
  let tables = null;
  try { tables = new TableStore(); } catch (error) { process.stderr.write(`tables: ${error.message}\n`); }
  // 7k: old chats from other assistants (/data/imported-chats). Like the brain, an archive that cannot open leaves the
  // cell working without it.
  let oldChats = null;
  try { oldChats = new OldChatsArchive(); } catch (error) { process.stderr.write(`old chats: ${error.message}\n`); }
  // time-and-ranking lane: a lasting preference the customer states in a message is kept in their memory, their words.
  // agent-process lane (flag agent-process): the runner and its tabs in the agent's own process (agent-process.mjs, its
  // own user). If that process goes, this one ends too, as after a crash: supervisord starts both again.
  const agentProcess = tallisAgentProcessOn(config) ? {
    socketPath: process.env.TALLIS_AGENT_SOCKET ?? AGENT_SOCKET,
    onLost: () => { process.stderr.write("cell server: the agent process went; ending so both start again\n"); process.exit(70); },
  } : null;
  // The watchdog owns process replacement even while an active job holds a browser slot.
  // No CDP dependency before HTTP startup, and no restart of the cell server.
  let watchdogHost = null;
  const browserWatchdog = new BrowserWatchdog({ cdpPort: Number(config.cdpPort ?? 9222), mayRestart: () => watchdogHost ? !watchdogHost.deleting : !deletePending });
  browserWatchdog.start();
  const agentHost = await openCellAgentHost({ config, tenantId, customerProfile: () => memory.profileText(), customerMemory: () => memory.profileItems(), files, brain, tables, oldChats, rememberPreference: (words) => memory.rememberPreference(words), memory, keyProxy, agentProcess });
  if (deletePending || accountClosed()) agentHost.deleting = true;
  watchdogHost = agentHost;
  if (deletePending) {
    let trying = false;
    const retry = setInterval(() => {
      if (trying) return;
      trying = true;
      void finishDeleteAll({ warn: deleteWarn })
        .then((state) => { if (state === "done") { clearInterval(retry); if (!accountClosed()) agentHost.cancelDeleteAll?.(); } })
        .catch((error) => deleteWarn(`delete-all: ${error.message}`))
        .finally(() => { trying = false; });
    }, 60_000);
    retry.unref();
  }
  const mail = mailConfig
    ? await openCellMail({ config: mailConfig, eventLog: agentHost.eventLog, host: agentHost, provisioner, files,
      publicOrigin: typeof config.publicOrigin === "string" ? config.publicOrigin : null, vended: mailIsVended(mailConfig), undo,
      timeZone: typeof config.timeZone === "string" ? config.timeZone : null,
      creditProbe: config.testFixture === true ? null : keyCreditProbe(keyProxy
        ? { keyPath: keyProxy.tokenPath, baseUrl: config.modelBaseUrl, via: keyProxy.model }
        : { keyPath: "/run/secrets/model_credential", baseUrl: config.modelBaseUrl }) })
    : null;
  // Lane routine-triggers: a routine that starts on a mail reads the stored mail it matched (never the agent's to call).
  if (mail) { agentHost.mailOf = (mailId) => mail.store.get(mailId) ?? null; agentHost.routines?.scanMail(); }
  mail?.start();
  // Recordings older than 14 days are dropped at start and every hour, even while recording is off.
  const recordings = new SessionRecordings();
  const prune = () => { try { recordings.prune(); } catch (error) { process.stderr.write(`recordings: ${error.message}\n`); } };
  prune();
  setInterval(prune, 3600_000).unref();
  const revocations = new SessionRevocations({ dir: `${process.env.TALLIS_LOGIN_DIR ?? "/data/login"}/revoked` });
  // Message the founder: notes go to the founder's inbox when the host mounted this tenant's pass; never from the
  // fixture cell.
  const feedbackNotes = new FeedbackNotes();
  const founderInbox = config.testFixture === true ? null : new FounderInbox({ notes: feedbackNotes, tenantId });
  founderInbox?.start();
  // wp-skills slice 2: the customer's shop, connected from the chat; its keys go to /data/site (mode 600).
  // The callback and return addresses use config.publicOrigin (the cell's https origin); without it, only a
  // fixture cell connects (with the chat's own origin), and only a fixture cell reads a loopback shop.
  const siteConnect = new SiteConnect({
    fixture: config.testFixture === true,
    allowLoopbackHttp: config.testFixture === true && config.storeLoopback === true,
    publicOrigin: typeof config.publicOrigin === "string" ? config.publicOrigin : null,
    eventLog: agentHost.eventLog,
    sessionAlive: (id) => !revocations.isRevoked(id),
    // Connections lane: a card is Restricted while the broker's day stop holds its site (site-guard).
    restriction: (address) => {
      const key = siteKeyOf(address);
      return (Array.isArray(agentHost.siteStops) ? agentHost.siteStops : []).find((stop) => stop.site === key) ?? null;
    },
    undo,
  });
  // google-connect: the calendar and files, connected from the chat; the refresh token goes to /data/account (mode 600).
  const { connect: accountConnect } = cellAccount({ config, eventLog: agentHost.eventLog, sessionAlive: (id) => !revocations.isRevoked(id) });
  // mcp-client: the connected apps; their tokens go to /data/connectors/<app> (mode 600).
  const connectors = cellConnectors({ config, eventLog: agentHost.eventLog, sessionAlive: (id) => !revocations.isRevoked(id) });
  return {
    mail,
    siteConnect,
    accountConnect,
    accountChanges: agentHost.accountChanges ?? null,
    connectors,
    connectorCalls: agentHost.connectorCalls ?? null,
    // access lane: the list's browser rows and Remove, from the agent host.
    access: {
      signIns: agentHost.siteSignIns,
      busy: () => agentHost.browserBusy(),
      reserve: () => agentHost.reserveBrowser(),
      signOut: (site) => agentHost.signOutSite(site),
      // lane undo: the site's cookies before a Remove, and putting them back on Undo.
      cookies: (site) => agentHost.siteCookies(site),
      restoreCookies: (cookies) => agentHost.restoreSiteCookies(cookies),
      held: () => agentHost.heldSites(),
      stops: () => (Array.isArray(agentHost.siteStops) ? agentHost.siteStops : []),
      history: agentHost.siteHistory,
      allows: agentHost.siteAllows,
      answerAllow: (body) => agentHost.answerSiteAllow(body),
      // trust-small (NA-07): each receipt names the agent whose job it was.
      agentOf: (jobId) => agentHost.agentNameOfJob(jobId),
    },
    undo,
    memory,
    forgetLog,
    forgetLogError,
    files,
    orders: agentHost.orders ?? null,
    brain,
    tables: agentHost.tables ?? null,
    oldChats,
    recordings: config.recordSessions === true ? recordings : null,
    tenantId,
    loginCodes: new LoginCodes({ dir: process.env.TALLIS_LOGIN_DIR ?? "/data/login", tenantId }),
    revocations,
    // Sign-in slice 1: the registry always (every session is listed); the handoff only with config.json signIn.
    sessions: new SessionRegistry({ dir: `${process.env.TALLIS_LOGIN_DIR ?? "/data/login"}/sessions` }),
    ...(config.signIn ? { signIn: { controlPlaneOrigin: config.signIn.controlPlaneOrigin, verifyKeys: config.signIn.verifyKeys } } : {}),
    // Push notifications: only with a control plane to ask; never from the fixture cell.
    // lane telegram: only with config.json telegram.bot (the bot's public user name; its token stays on the server).
    ...(config.telegram?.bot ? { telegram: new TelegramLinks({ bot: config.telegram.bot, tenantId }) } : {}),
    push: config.signIn && config.testFixture !== true ? new PushClient({ controlPlaneOrigin: checkControlPlaneOrigin(config.signIn.controlPlaneOrigin) }) : null,
    customerSessionVerifyKey: typeof config.customerSessionVerifyKey === "string" ? config.customerSessionVerifyKey : null,
    ...(Array.isArray(config.trustedProxies) ? { trustedProxyRanges: config.trustedProxies } : {}),
    feedback: feedbackNotes,
    founderInbox,
    customerSessionKey: secrets.customerSessionKey,
    agentCredential: secrets.agentCredential,
    agentHost,
    eventLog: agentHost.eventLog,
    looks: new LookStore({ customerId: tenantId }),
    languages: new LanguageStore(),
    restartBrowser: () => supervisorRestartChromium(),
    recordLanguage: config.language,
    // review-ask: config.json reviewUrl, else the REVIEW_URL setting (https; empty or absent = the line is off).
    reviewAsks: new ReviewAskStore({ url: config.reviewUrl || process.env.REVIEW_URL || null }),
    // weekly-summary: the week is the customer's (config.json timeZone), else UTC.
    weeks: new WeekCardStore({ dataDir: agentHost.stateRoot, timeZone: typeof config.timeZone === "string" ? config.timeZone : null }),
    ellisAsks: new EllisAskStore(),
    imageDigest: process.env.TALLIS_IMAGE_DIGEST ?? "unknown",
    ring: [0, 1, 2, 3].includes(config.ring) ? config.ring : null,
    flags: featureFlags(config),
    contractVersion: config.contractVersion,
    exitShared: config.exitShared === true,
    browserUsesLocalDns: config.browseExit !== "relay",
    // live-browser lane: our own file picker on the control screen (the cell's Chromium over CDP).
    filePicker: new FilePicker(),
    liveViewInactivitySeconds: readLiveViewInactivitySeconds(
      process.env.TALLIS_TEST_LIVE_EXPIRY_SECONDS,
    ),
  };
}

function readPort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`invalid TALLIS_CELL_PORT: ${value}`);
  }
  return port;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const host = process.env.TALLIS_CELL_BIND ?? "127.0.0.1";
  const port = readPort(process.env.TALLIS_CELL_PORT ?? "7200");
  // guest-job lane (decision 59): a demo cell serves only the guest desk (guest-server.mjs), never a customer's routes.
  if (process.env.TALLIS_CELL_ROLE === "guest") {
    import("./guest-server.mjs").then(({ startGuestCell }) => startGuestCell()).then((server) => {
      server.listen(port, host, () => process.stdout.write(`guest cell server listening on ${host}:${port}\n`));
    }).catch((error) => {
      process.stderr.write(`guest cell server: ${error.message}\n`);
      process.exitCode = 1;
    });
  } else readRuntimeOptions().then(async (options) => {
    const server = createCellServer({ browserScreen: xScreen(), ...options });
    const runtimeWaits = await listenRuntimeWaits(options.agentHost);
    if (runtimeWaits) server.once("close", () => runtimeWaits.close());
    options.undo?.start();
    void server.stopOrphanWatch().catch(() => {});
    server.listen(port, host, () => {
      process.stdout.write(`cell server listening on ${host}:${port}\n`);
    });
  }).catch((error) => {
    process.stderr.write(`cell server: ${error.message}\n`);
    process.exitCode = 1;
  });
}
