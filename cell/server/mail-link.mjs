// magic-link lane (BUGS SH5; the person's words: "The site sent me a sign-in link by email, I tapped it, and Tallis still
// says check your inbox."). The mail's button opens in the person's own browser; Paste link brings the link to the tab
// that waits for it. Only an http(s) link on the same site as the waiting page opens (its registrable domain; a
// loopback fixture: its host and port), with no user name or password in it; anything else opens nothing. The link
// itself is never kept or logged (it signs in whoever opens it).
import { siteKeyOf } from "../../packages/browser/src/site-target.ts";
import { linkLandedInPage, signInStepInPage } from "../../packages/browser/src/sign-in-watch.ts";

export const LINK_MAX = 4096;

// { ok: true, url } (the address to open), or { ok: false, code }: "bad_link" (not a web address) or "other_site".
export function linkOnSite(link, pageUrl) {
  const text = typeof link === "string" ? link.trim() : "";
  let u;
  try { u = text && text.length <= LINK_MAX ? new URL(text) : null; } catch { u = null; }
  if (!u || (u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return { ok: false, code: "bad_link" };
  const site = siteKeyOf(pageUrl);
  if (!site || siteKeyOf(u.href) !== site) return { ok: false, code: "other_site" };
  return { ok: true, url: u.href };
}

// The cell's answers for a refused link, in its own words (the chat says them from its catalog by code).
export const LINK_WORDS = Object.freeze({
  bad_link: "That is not a link. Copy the link from the mail, then tap Paste link.",
  other_site: "That link is for another site, so it was not opened. Copy the link from the mail this site sent.",
  link_used: "That link was used already. Ask the site for a new one, then hold it and Copy link.",
});

// magic-link round 2 (BUGS SH8, SH7): a pasted link opens in a tab of its own, in the background, never over the page
// that waits (a device approval's page goes on by itself once its link is used anywhere). Once that tab settles:
//   the waiting page moved on by itself          -> the tab of its own closes                 { ok: true, how: "itself" }
//   the link signed in (no sign-in on its page)  -> the waiting tab goes where it landed       { ok: true, how: "followed" }
//   else (a used or expired link, a sign-in page) -> nothing changes                            { ok: false, code: "link_used" }
// The tab of its own always closes, and the waiting tab stays in front. `windows`: BrowserWindows (cdp, shown, nav).
// `waiting`: the tab checked against ({ id, url }); `may()`: still the holder, no run. The link is never logged.
export async function openMailLink({ windows, url, waiting, may = () => true, settleMs = 15_000, graceMs = 2000, stepMs = 250, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const cdp = await windows.cdp();
  const movedOn = async () => {
    const shown = await windows.shown().catch(() => null);
    const now = shown?.tabs.find((tab) => tab.id === waiting.id);
    return !!now && now.url !== waiting.url;
  };
  // The waiting page read as the page check reads it (an approval wait: SH8).
  const approveWait = async () => {
    let session = null;
    try {
      ({ sessionId: session } = await cdp.send("Target.attachToTarget", { targetId: waiting.id, flatten: true }));
      const { frameTree } = await cdp.send("Page.getFrameTree", {}, session);
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", { frameId: frameTree.frame.id, worldName: "tallis-mail-link" }, session);
      const { result } = await cdp.send("Runtime.evaluate", { expression: `(${signInStepInPage.toString()})()`, contextId: executionContextId, returnByValue: true }, session);
      return result?.value?.step === "wait" && result.value.approve === true;
    } catch { return false; } finally { if (session) await cdp.send("Target.detachFromTarget", { sessionId: session }).catch(() => {}); }
  };
  // Opened blank and hidden from the chat's tab list first, then sent to the link (Codex review: its address is the link).
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank", background: true });
  ASIDE_TABS.add(targetId);
  let sessionId = null;
  try {
    ({ sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true }));
    await cdp.send("Page.navigate", { url }, sessionId);
    // Settled: loaded, on a web address, the same address twice in a row (a sign-in link redirects once or twice).
    let last = "", same = 0, landed = null, at = "";
    for (const end = Date.now() + settleMs; Date.now() < end; await sleep(stepMs)) {
      const { frameTree: tree } = await cdp.send("Page.getFrameTree", {}, sessionId).catch(() => ({ frameTree: null }));
      const now = tree?.frame?.url ?? "";
      const world = tree ? await cdp.send("Page.createIsolatedWorld", { frameId: tree.frame.id, worldName: "tallis-mail-link" }, sessionId).catch(() => null) : null;
      const read = world ? await cdp.send("Runtime.evaluate", { expression: LANDED, contextId: world.executionContextId, returnByValue: true }, sessionId).catch(() => null) : null;
      const value = read?.result?.value;
      if (!/^https?:/i.test(now) || value?.ready !== true) { same = 0; continue; }
      same = now === last ? same + 1 : 0;
      last = now;
      if (same >= 1) { landed = value; at = now; break; }
    }
    // A device or sign-in approval: the waiting page goes on by itself and is never replaced, whatever the link's own
    // page says (Codex review: a "Device approved" page that offers Sign in is no used link).
    if (await approveWait()) return { ok: true, how: "itself" };
    if (!landed || !landed.signedIn || !linkOnSite(at, waiting.url).ok) return (await movedOn()) ? { ok: true, how: "itself" } : { ok: false, code: "link_used" };
    // The waiting page has a few seconds to go on by itself before it follows the link.
    for (const end = Date.now() + graceMs; Date.now() < end; await sleep(stepMs)) if (await movedOn()) return { ok: true, how: "itself" };
    const busy = () => { const error = new Error("Your agent is using the browser."); error.code = "AGENT_WORKING"; return error; };
    if (!may()) throw busy();
    // The waiting tab by its id, still on the page it was checked against (Codex review: never another tab or page).
    const { targetInfos = [] } = await cdp.send("Target.getTargets", {});
    if (targetInfos.find((info) => info.targetId === waiting.id)?.url !== waiting.url) {
      const error = new Error("The page changed. Try again."); error.code = "NAV_REFUSED"; error.reason = "page_changed"; throw error;
    }
    let follow = null;
    try {
      ({ sessionId: follow } = await cdp.send("Target.attachToTarget", { targetId: waiting.id, flatten: true }));
      if (!may()) throw busy();                                 // asked again just before the step goes out
      await cdp.send("Page.navigate", { url: at }, follow);
    } finally { if (follow) await cdp.send("Target.detachFromTarget", { sessionId: follow }).catch(() => {}); }
    return { ok: true, how: "followed" };
  } finally {
    if (sessionId) await cdp.send("Target.detachFromTarget", { sessionId }).catch(() => {});
    await cdp.send("Target.closeTarget", { targetId }).catch(() => {});
    ASIDE_TABS.delete(targetId);
    // Codex review: the waiting tab comes back to the front only while the person still holds the browser (a run that
    // took it meanwhile keeps the tab it chose).
    if (may()) await cdp.send("Target.activateTarget", { targetId: waiting.id }).catch(() => {});
    windows.changed?.();
  }
}
// The tabs of their own a pasted link is open in right now: never listed to the chat (their address is the link).
export const ASIDE_TABS = new Set();
const LANDED = `(() => document.readyState !== "complete" ? { ready: false } : { ready: true, ...(${linkLandedInPage.toString()})((${signInStepInPage.toString()})()) })()`;
