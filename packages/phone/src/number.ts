// Target proof for a call (lane phone-calls, build step 2): Tallis calls only a number it read on the business's own
// page or listing. The page is one Tallis read in this run (a browser snapshot or a fetched page), never the
// customer's words. The number counts as read when the page shows its digits: in full international form (+ or
// 00), or as the national number exactly (the country code left off). A national number with a trunk 0 proves
// nothing (Codex review 5: "020 7946 0958" would prove a number under more than one code); such a page needs its +
// form. Only numbers under the calling codes the cell allows are called at all (the launch scope).
import type { TargetProof } from "@tallis/contracts";
import { E164, sha256 } from "@tallis/broker";

export interface ReadPage {
  id: string;                      // the snapshot or fetch id the proof names
  url: string;                     // the page's own https address
  title?: string;
  text: string;                    // the page's text as read
}

const digitsOf = (s: string) => s.replace(/\D/g, "");

// Every phone-like run of digits on the page (separators: spaces, dots, dashes, slashes, brackets).
export function numbersOn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/(?:\+|\b00)?\d(?:[\s.\-\/()]{0,3}\d){6,16}/g)) {
    const raw = m[0];
    const d = digitsOf(raw);
    out.add(raw.trim().startsWith("+") ? `+${d}` : d.startsWith("00") ? `+${d.slice(2)}` : d);
  }
  return [...out];
}

// The number as the model gave it, made E.164 when it already is one (+ or 00 and the country code).
export function e164Of(number: string): string | null {
  const t = number.trim();
  const d = digitsOf(t);
  const e = t.startsWith("+") ? `+${d}` : d.startsWith("00") ? `+${d.slice(2)}` : null;
  return e && E164.test(e) ? e : null;
}

export const codeOf = (e164: string, codes: readonly string[]): string | null => codes.find((c) => /^[1-9][0-9]{0,2}$/.test(c) && e164.startsWith(`+${c}`)) ?? null;

export function pageShows(text: string, e164: string, codes: readonly string[]): boolean {
  const code = codeOf(e164, codes);
  if (!code) return false;
  const national = e164.slice(1 + code.length);
  return numbersOn(text).some((n) => n === e164 || (!n.startsWith("+") && national.length >= 6 && n === national));
}

export type PhoneProof =
  | { ok: true; proof: TargetProof; snapshotId: string; elementFingerprint: string }
  | { ok: false; why: string };

// The proof the broker checks (phoneTargetStep): the page, the number on it, the business's name as the model read it
// there. targetIndex -1: a number Tallis read, not a target the customer gave.
export function provePhone(input: { jobId: string; page: ReadPage | undefined; e164: string; businessName: string; callingCodes: readonly string[] }): PhoneProof {
  const { page, e164 } = input;
  if (!page) return { ok: false, why: "Tallis calls only businesses, at a number it read on their own page or listing. Open that page first." };
  let url: URL;
  try { url = new URL(page.url); } catch { return { ok: false, why: "the page has no address" }; }
  if (url.protocol !== "https:") return { ok: false, why: "the page is not a secure (https) page" };
  if (!E164.test(e164)) return { ok: false, why: "give the number in full international form, with + and the country code" };
  if (!codeOf(e164, input.callingCodes)) return { ok: false, why: `Tallis calls only numbers under these country codes for now: ${input.callingCodes.map((c) => `+${c}`).join(", ") || "none"}` };
  if (!pageShows(page.text, e164, input.callingCodes)) return { ok: false, why: "this number is not on that page. Tallis calls only a number shown on the business's own page or listing" };
  const name = input.businessName.trim().slice(0, 120);
  if (!name) return { ok: false, why: "the business has no name" };
  const proof: TargetProof = {
    jobId: input.jobId, targetIndex: -1, intent: { kind: "phone", e164, businessName: name, sourceUrl: page.url },
    observed: { canonicalUrl: page.url, name, snapshotId: page.id, safetySha256: sha256(page.text) },
    match: "exact_url", matchedFacts: [e164],
  };
  return { ok: true, proof, snapshotId: page.id, elementFingerprint: sha256(`phone:${e164}:${sha256(page.text)}`) };
}
