// Waiting for an action to finish, the way Playwright MCP does: the requests the action started finish
// (or a navigation it started loads), with a cap, instead of waiting for the whole page to go quiet.
// LinkedIn keeps long-poll requests open, so "no request in flight" never happens there and every click
// waited for its full cap. The network gate is unchanged: it blocks exactly as before, and this only
// decides how long the tools wait before they read what the gate recorded.
import type { Page, Request } from "playwright-core";

export interface CompletionOptions {
  settleMs?: number;                 // Playwright MCP's config.timeouts.settle (default 500)
  capMs?: number;                    // how long to wait for the started requests (Playwright: 5000)
  loadTimeoutMs?: number;            // how long to wait for a started navigation's load (Playwright: 10000)
}

// What the callback returned, and the requests it started that had not finished within the cap (a
// claimed click whose send is among them has an unknown outcome). [review f2]
export interface Completion<R> {
  result: R;
  pending: Request[];
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Adapted from waitForCompletion, microsoft/playwright v1.63.0 packages/playwright-core/src/tools/backend/utils.ts (Apache-2.0).
// Changes: takes the Page instead of Playwright MCP's Tab; the three timeouts are options; the cap timer is
// cleared; a navigation no longer ends the wait early: its load and every other started request are both
// awaited (review f2); the requests still unfinished at the cap are returned, never silently dropped.
export async function waitForCompletion<R>(page: Page, callback: () => Promise<R>, o: CompletionOptions = {}): Promise<Completion<R>> {
  const settleMs = o.settleMs ?? 500;
  const requests: Request[] = [];
  const requestListener = (request: Request) => requests.push(request);
  page.on("request", requestListener);
  let result: R;
  try {
    result = await callback();
    await sleep(settleMs);
  } finally {
    page.off("request", requestListener);
  }

  const settled = new Set<Request>();
  const promises: Promise<unknown>[] = [];
  for (const request of requests) {
    const done = ["document", "stylesheet", "script", "xhr", "fetch"].includes(request.resourceType())
      ? request.response().then((r) => r?.finished())
      : request.response();
    promises.push(done.catch(() => {}).then(() => { settled.add(request); }));
  }
  const requestedNavigation = requests.some((request) => request.isNavigationRequest());
  if (requestedNavigation)
    await page.mainFrame().waitForLoadState("load", { timeout: o.loadTimeoutMs ?? 10000 }).catch(() => {});
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<void>((resolve) => { timer = setTimeout(resolve, o.capMs ?? 5000); });
  await Promise.race([Promise.all(promises), timeout]);
  clearTimeout(timer);
  if (requests.length)
    await sleep(settleMs);

  return { result, pending: requests.filter((r) => !settled.has(r)) };
}
