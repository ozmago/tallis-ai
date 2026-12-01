// point-at-page: the element of the agent's own read under a point the customer clicked in the pane.
//
// The pane shows the page 1 to 1 from the window's top left (native-pane, decision 17), so a point in the frame is a point
// in the page's viewport. The page is read the way the agent reads it (one accessibility snapshot of the body through
// aria.ts), and the point names the element of that read that holds it: the smallest element around the point, or else
// the first element in the nearest block around the point (a card's title link when the customer pointed at its price).
// Nothing here clicks, types or scrolls. The element is named by its key (snapshot.ts elementKeys), so a run's own read
// of the same page finds it again whatever its refs are.
//
// Everything that comes from the page (names, text, the hit itself) is page content: untrusted, shown as text only.
import type { ElementHandle, Page } from "playwright-core";
import { tmpdir } from "node:os";
import { SnapshotBuilder, type Reading } from "./snapshot.ts";
import type { SiteProfile } from "./site.ts";

export interface PointedElement {
  fingerprint: string;
  occurrence: number;
  count: number;                    // how many elements of the read share its fingerprint (look-alikes): a run whose read
                                    // has another number cannot tell which one it is (review f5)
  role: string;
  name: string;
  href?: string;
  text: string;                     // the block's own text around the point, at most TEXT_MAX characters
  url: string;                      // the page's URL when it was pointed at
  title: string;
}

export const TEXT_MAX = 300;
export const LABEL_MAX = 80;
const HANDLE_MS = 1000;
const CLIMB = 8;                    // block levels looked at above the point when no element holds it

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();
const clip = (text: string, max: number): string => text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

// What the chip shows: the element's role and name, or its block's text when it has no name.
export function pointLabel(p: Pick<PointedElement, "role" | "name" | "text">): string {
  const name = oneLine(p.name);
  return clip(name ? `${p.role} "${name}"` : oneLine(p.text) || p.role, LABEL_MAX);
}

// The element under (x, y) in the page's viewport (CSS pixels), or null when the point holds none of the read's elements
// (outside the page, on a side bar the read leaves out, or on a page with nothing to read). The read is a whole one, so
// its refs replace any other read's in this page (Playwright's aria-ref): the cell never points while a run drives.
export async function pointAt(page: Page, point: { x: number; y: number }, site: SiteProfile): Promise<PointedElement | null> {
  const x = Math.round(point.x), y = Math.round(point.y);
  if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) return null;
  // The agent's own read (the same pipeline as a run's, focusable boxes included: review f7), by a builder of its own that
  // keeps nothing: no profile names, no URNs, no artifact.
  const builder = new SnapshotBuilder(page, { site, stateRoot: tmpdir(), runDir: `tallis-point-${process.pid}`, runId: "point", maxTokens: 4000 });
  builder.collectUrns = false;
  let reading: Reading;
  try { reading = await builder.read(); } catch { return null; } finally { builder.dispose(); }
  const elements = reading.elements;
  if (elements.length === 0) return null;
  const handles = await Promise.all(elements.map((e) => {
    const ariaRef = reading.meta.get(e.ref)?.ariaRef;
    return ariaRef ? page.locator(`aria-ref=${ariaRef}`).elementHandle({ timeout: HANDLE_MS }).catch(() => null) : Promise.resolve(null);
  }));
  try {
    const found = await page.evaluate(hitIn, { x, y, climb: CLIMB, els: handles as (ElementHandle<Node> | null)[] }).catch(() => null);
    if (!found || found.index < 0 || found.index >= elements.length) return null;
    const e = elements[found.index]!;
    const same = elements.filter((other) => other.fingerprint === e.fingerprint);
    return {
      fingerprint: e.fingerprint, occurrence: same.indexOf(e), count: same.length, role: e.role, name: e.name, ...(e.href ? { href: e.href } : {}),
      text: clip(oneLine(found.text), TEXT_MAX), url: reading.raw.url, title: clip(oneLine(reading.raw.title), 200),
    };
  } finally {
    await Promise.all(handles.map((h) => h?.dispose().catch(() => {})));
  }
}

// In the page: which of the read's elements holds the point. The innermost element that contains the node under the
// point; else, climbing from that node, the first block that contains any element gives its first one. Its text: the
// element's own, or the block's.
function hitIn({ x, y, climb, els }: { x: number; y: number; climb: number; els: (Node | null)[] }): { index: number; text: string } | null {
  const hit = document.elementFromPoint(x, y);
  if (!hit) return null;
  const textOf = (node: Node): string => ((node as HTMLElement).innerText ?? node.textContent ?? "").slice(0, 2000);
  let best = -1;
  els.forEach((el, i) => {
    if (!el || !el.contains(hit)) return;
    if (best < 0 || els[best]!.contains(el)) best = i;
  });
  if (best >= 0) return { index: best, text: textOf(els[best]!) };
  let block: Element | null = hit;
  for (let level = 0; block && block !== document.body && block !== document.documentElement && level < climb; level += 1) {
    const inside = els.findIndex((el) => el !== null && block!.contains(el));
    if (inside >= 0) return { index: inside, text: textOf(block) };
    block = block.parentElement;
  }
  return null;
}
