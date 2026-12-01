// The completion audit. [F10] Deterministic: "done" only when every job target has a receipt in state
// (a site target: when every change it made is settled done; a job that only read passes)
// "done" from a verifier. Never a question to the acting model. A job with no targets (a chat message
// without a profile link) only reads: it passes when the broker holds no receipt for it at all, so a
// read-only job that acted in any way never ends "done". [find lane; Jev 0.52, the lane's own call]
import type { CompletionAuditResult, Job, Receipt } from "@tallis/contracts";

export const AUDITOR = "tallis.completion-audit@1";

// proof lane (2026-10-13): "done" by Tallis's own check needs proof the customer can open (the page's address or a
// picture of what confirmed it). `proved` says whether a receipt's attempt has one; a verifier's "done" without it is
// "not confirmed", never done. The customer's own "It happened" needs none. Without `proved` nothing is required.
export const NOT_CONFIRMED = "not confirmed: Tallis kept no proof from the page";
export const notConfirmed = (target: string) => `${NOT_CONFIRMED} for ${target}`;

// action-honesty lane (2026-10-14, found by proof's action eval): a site job whose request asks for a change (the finish
// says so: `asked`, never words) is done only with a change settled done. One that changed nothing says so in one line.
// shop-cart: "basket", a request that only puts items in a basket (offered with the store's shopping protocol).
export type Asked = "change" | "read" | "basket";
export const askedOf = (v: unknown): Asked | undefined => (v === "change" || v === "read" || v === "basket" ? v : undefined);
export const nothingChanged = (origin: string) => { let host = origin; try { host = new URL(origin).host; } catch { /* as given */ } return `Nothing was changed on ${host}.`; };
// shop-cart lane: `carts`, the sites where the store's own shopping protocol made the run's basket (no broker receipt:
// a basket charges nothing). A basket job there is done by it; an order (asked: change) still needs its paid change.
export function auditCompletion(job: Job, receipts: Receipt[], canonicalize: (url: string) => string, proved?: (r: Receipt) => boolean, asked?: Asked, carts: readonly string[] = []): CompletionAuditResult {
  const mine = receipts.filter((r) => r.jobId === job.id);
  const receiptIds: string[] = [];
  const evidenceIds: string[] = [];
  const missing: string[] = [];
  if (job.targets.length === 0) {
    for (const r of mine) missing.push(`receipt ${r.id}: a job with no targets must not act`);
    return { passed: missing.length === 0, auditor: AUDITOR, receiptIds, evidenceIds, missing };
  }
  job.targets.forEach((t, i) => {
    // A site target (any-site lane): a job that only read passes; every change must be settled done, by the
    // verifier or by the customer ("confirmed by you"). An unknown one waits for the customer. [any-site lane]
    if (t.kind === "site") {
      // One settlement per attempt: the customer's answer supersedes the verifier's unknown (the broker keeps both).
      const latest = new Map<string, Receipt>();
      for (const r of mine.filter((x) => x.kind === "web.other" || x.kind === "web.upload")) {
        const was = latest.get(r.attemptId);
        if (!was || r.settledBy === "customer" || (was.settledBy !== "customer" && r.at >= was.at)) latest.set(r.attemptId, r);
      }
      for (const r of latest.values()) {
        if (r.state === "done" && r.settledBy === "verifier" && proved && !proved(r)) { missing.push(notConfirmed(r.target)); continue; }
        if (r.state === "done" && (r.settledBy === "verifier" || r.settledBy === "customer")) { receiptIds.push(r.id); evidenceIds.push(...r.evidence.map((e) => e.id)); continue; }
        missing.push(r.state === "unknown" ? `the change on ${r.target} is waiting for your confirmation` : `the change on ${r.target} was ${r.state === "not_done" ? "not made" : r.state}`);
      }
      // action-honesty: a change job that changed nothing (no card, or a card the customer declined) is not done.
      if ((asked === "change" || asked === "basket") && latest.size === 0 && !(asked === "basket" && carts.includes(t.origin))) missing.push(nothingChanged(t.origin));
      return;
    }
    // lane phone-calls: a call's receipt is the call's own (phone.call@1); the audit asks only that one was done.
    if (t.kind === "phone") {
      const call = mine.find((r) => r.kind === "phone.call" && r.target === `tel:${t.e164}` && r.state === "done");
      if (!call) { missing.push(`target ${i}: the call to ${t.businessName} was not done`); return; }
      receiptIds.push(call.id);
      evidenceIds.push(...call.evidence.map((e) => e.id));
      return;
    }
    if (t.kind !== "profile_url") { missing.push(`target ${i}: ${t.name} has no confirmed profile URL`); return; }
    // An explicit read has no outward receipt to prove. If it acted at all, retain the action audit.
    if (asked === "read" && mine.length === 0) return;
    const url = canonicalize(t.canonicalUrl);
    const done = mine.find((r) => r.target === url && r.state === "done" && r.settledBy === "verifier" && r.evidence.length > 0);
    if (!done) { missing.push(`target ${i}: no verified receipt for ${url}`); return; }
    if (proved && !proved(done)) { missing.push(notConfirmed(url)); return; }
    receiptIds.push(done.id);
    evidenceIds.push(...done.evidence.map((e) => e.id));
  });
  return { passed: missing.length === 0, auditor: AUDITOR, receiptIds, evidenceIds, missing };
}

// drive-it-after-open round 3 (live 2026-10-06, run_0f2688df8d1d420f): a final answer that says a contact card was
// shown, made or is ready, while the run showed none (or fewer than it says), fails the audit with this exact line (a
// later end code may map to it). The runner writes the card facts itself (runner.ts cardAnswer); these words only decide
// whether the model claimed more than the run did.
export const CARD_CLAIM_MISSING = "the answer said a card was shown, but no card was shown";
const NEGATIVE = /\b(?:no|not|never|none|nothing|couldn't|could not|didn't|did not|wasn't|was not|isn't|is not|aren't|are not|cannot|can't|unable|failed)\b/i;
const CARD_WORD = "(?:cards?|drafts?|tarjetas?|borradores?|cartes?|brouillons?|karten?|entw\u00fcrfe?)";
const CARD_CLAIMS = [
  new RegExp(`\\b${CARD_WORD}\\b.*\\b(?:shown|ready|made|created|prepared|set up|waiting|added|up|done|listos?|listas?|pr\u00eates?|fertig|bereit)\\b`, "i"),
  new RegExp(`\\b(?:shown|made|created|prepared|set up|added|preparado|preparadas?|creado|creadas?|pr\u00e9par\u00e9e?s?|erstellt)\\b.*\\b${CARD_WORD}\\b`, "i"),
  /\b(?:both|all|each|everyone|everything|they|both of them)\s+(?:are|is|'re)\s+(?:all\s+)?(?:ready|set)\b/i,
  /\bready (?:to|for) (?:approve|approval|send|use|go|review)\b/i,
  /\btap use\b/i,
];
// One clause at a time (review R3-04): "cards are shown, but nothing was sent" still claims cards.
const clauses = (text: string) => text.split(/[.!?\n;:,\u2014]+|\bbut\b|\band\b/i).map((c) => c.trim()).filter(Boolean);
export function claimsCard(text: string): boolean {
  return clauses(text).some((c) => !NEGATIVE.test(c) && CARD_CLAIMS.some((r) => r.test(c)));
}
// A sentence the runner drops from a card job's answer: it speaks about cards, drafts, approval or sending, which the
// runner states itself from what the run did (review R3-03, R3-06).
export function speaksOfCards(sentence: string): boolean {
  return new RegExp(`\\b${CARD_WORD}\\b|\\bready\\b|\\btap use\\b|\\bapprov|\\bset up\\b|\\bprepared\\b|\\bsent\\b|\\bsend\\b|\\bmessaged\\b`, "i").test(sentence);
}



export function withoutEmDash(text: string): string {
  return text.replace(/(\d)\s*\u2014\s*(\d)/g, "$1-$2").replace(/,?\s*\u2014\s*/g, ", ");
}
