import type { Page } from 'playwright-core';
import { createHash } from 'node:crypto';

// Native observations only; never model/page-supplied authorization.
export interface PageReadBinding { url: string; contextId: string; sourceTargetId: string; account: string | null; sessionHash: string }
export async function observedBrowserAccount(page: Page): Promise<string | undefined> {
  return page.locator('header, nav').evaluateAll(nodes => {
    for (const node of nodes) {
      const labels = [node.getAttribute('aria-label') ?? '', ...(node as HTMLElement).innerText.split('\n'), ...Array.from(node.querySelectorAll('span'), el => el.textContent ?? ''), ...Array.from(node.querySelectorAll('[aria-label]'), el => el.getAttribute('aria-label') ?? '')];
      for (const label of labels) {
        const match = /^(?:signed in as|account:)\s*(.{1,512})$/i.exec(label.trim());
        if (match) return match[1]!.trim();
      }
    }
    return undefined;
  }).catch(() => undefined);
}
export async function browserContextId(page: Page): Promise<string | null> {
  let cdp;
  try { cdp = await page.context().newCDPSession(page); return (await cdp.send('Target.getTargetInfo')).targetInfo.browserContextId ?? ''; }
  catch { return null; }
  finally { await cdp?.detach().catch(() => {}); }
}
export function exactReadUrl(a: string, b: string): boolean {
  try { return new URL(a).href === new URL(b).href; } catch { return false; }
}
// Keep only a digest of the applicable native session state. Missing labels do not
// prove account continuity; any observable credential/storage rotation fails closed.
export async function browserSessionHash(page: Page, url: string): Promise<string | null> {
  try {
    if (new URL(page.url()).origin !== new URL(url).origin) return null;
    const cookies = (await page.context().cookies(url)).map(({name,value,domain,path,httpOnly,secure,sameSite}) => ({name,value,domain,path,httpOnly,secure,sameSite})).sort((a,b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const storage = await page.evaluate(() => Object.entries(localStorage).sort(([a],[b]) => a.localeCompare(b)));
    return createHash('sha256').update(JSON.stringify({cookies,storage})).digest('hex');
  } catch { return null; }
}
export async function contextMatchesBinding(page: Page, binding: PageReadBinding): Promise<boolean> {
  let cdp;
  try {
    cdp = await page.context().newCDPSession(page);
    const current = (await cdp.send('Target.getTargetInfo')).targetInfo;
    const source = (await cdp.send('Target.getTargetInfo', {targetId:binding.sourceTargetId})).targetInfo;
    return (current.browserContextId ?? '') === binding.contextId && (source.browserContextId ?? '') === binding.contextId;
  } catch { return false; }
  finally { await cdp?.detach().catch(() => {}); }
}
// Before opening the job tab, observe session continuity in the selected native
// tab. This uses no model text and makes no request to the selected website.
export async function selectedSessionMatchesBinding(page: Page, binding: PageReadBinding): Promise<boolean> {
  if (!await contextMatchesBinding(page,binding)) return false;
  for (const source of page.context().pages()) {
    let cdp;
    try {
      cdp = await source.context().newCDPSession(source);
      if ((await cdp.send('Target.getTargetInfo')).targetInfo.targetId !== binding.sourceTargetId) continue;
      return (await observedBrowserAccount(source) ?? null) === binding.account
        && await browserSessionHash(source,binding.url) === binding.sessionHash;
    } catch { return false; }
    finally { await cdp?.detach().catch(() => {}); }
  }
  return false;
}
export async function pageMatchesBinding(page: Page, binding: PageReadBinding): Promise<boolean> {
  return exactReadUrl(page.url(), binding.url) && await contextMatchesBinding(page,binding)
    && (await observedBrowserAccount(page) ?? null) === binding.account
    && await browserSessionHash(page,binding.url) === binding.sessionHash && exactReadUrl(page.url(), binding.url);
}
