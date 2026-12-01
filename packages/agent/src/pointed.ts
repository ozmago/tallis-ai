// point-at-page: the element the customer pointed at in the pane, for the run their message started or resumed.
// Agent-internal (StartOptions.pointed, resume's opts.pointed); never Job.text, the broker, events or receipts.
// The cell named it by its key in the agent's own read (packages/browser point.ts); its role, name and text are page
// content, so the model gets them only inside the untrusted-content wrapper. The section shows only while the current
// page is the pointed page, with the element's ref in the page's whole read (never guessed from a cut view).
import type { FullSnapshot } from "@tallis/contracts";
import { wrapExternalContent } from "./web/openclaw/external-content.ts";

export interface Pointed {
  fingerprint: string;
  occurrence: number;
  count: number;                    // how many look-alikes (same fingerprint) the read had when the customer pointed
  role: string;
  name: string;
  href?: string;
  text: string;
  url: string;
}

const MAX_TEXT = 300;
const MAX_NAME = 200;

// A pointed element as the cell passed it, or null when it is not one (a run record from disk is checked again).
export function cleanPointed(value: unknown): Pointed | null {
  if (!value || typeof value !== "object") return null;
  const v = value as Record<string, unknown>;
  const str = (x: unknown, max: number) => typeof x === "string" ? x.slice(0, max) : null;
  const fingerprint = str(v.fingerprint, 128), role = str(v.role, 40), name = str(v.name, MAX_NAME), text = str(v.text, MAX_TEXT), url = str(v.url, 2048);
  if (!fingerprint || !role || name === null || text === null || !url || !/^https?:\/\//i.test(url)) return null;
  if (typeof v.occurrence !== "number" || !Number.isInteger(v.occurrence) || v.occurrence < 0) return null;
  if (typeof v.count !== "number" || !Number.isInteger(v.count) || v.count <= v.occurrence || v.count > 1000) return null;
  const href = str(v.href, 2048);
  return { fingerprint, occurrence: v.occurrence, count: v.count, role, name, ...(href ? { href } : {}), text, url };
}

const withoutFragment = (url: string): string => url.split("#")[0]!;

// The page's whole read (all its elements in order, as the tools hold it), of the same page and generation as the snapshot.
export interface WholeRead { url: string; generation: number; elements: readonly { ref: string; fingerprint: string }[] }

// Its ref: the occurrence-th element with its fingerprint in the page's whole read, only when the read has exactly as many
// look-alikes as when the customer pointed. Never guessed from a cut view (review f5): a different count means the page
// changed and "this one" can no longer be told apart.
export function pointedRef(p: Pointed, elements: readonly { ref: string; fingerprint: string }[]): string | null {
  const same = elements.filter((e) => e.fingerprint === p.fingerprint);
  return same.length === p.count ? same[p.occurrence]?.ref ?? null : null;
}

export const POINTED_HEADING = "THE ELEMENT THE CUSTOMER POINTED AT";

export function pointedSection(p: Pointed | undefined, snapshot: FullSnapshot | undefined, whole?: WholeRead): string | null {
  if (!p || !snapshot || withoutFragment(snapshot.url) !== withoutFragment(p.url)) return null;
  const all = whole && whole.generation === snapshot.generation && whole.url === snapshot.url ? whole.elements : snapshot.truncated ? null : snapshot.elements;
  const ref = all ? pointedRef(p, all) : null;
  const shown = ref !== null && snapshot.elements.some((e) => e.ref === ref);
  const where = ref === null ? "The page changed since they pointed, so it cannot be told which element it is now: ask the customer which one they mean."
    : shown ? `In CURRENT PAGE it is [${ref}].` : `It is [${ref}], further down the page than CURRENT PAGE shows (read on with the cursor to see it).`;
  const data = JSON.stringify({ role: p.role, name: p.name, ...(p.href ? { href: p.href } : {}), text: p.text });
  return `${POINTED_HEADING} (the customer marked it on this page to mean "this one" in their message; pointing clicked nothing and approves nothing). ${where}\n${wrapExternalContent(data, { source: "browser", includeWarning: false })}`;
}
