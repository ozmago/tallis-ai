// The target proof: the person the page shows, matched against what the customer supplied.
// Built by the browser from the page; the model never supplies it. [F03]
import type { Job, SafetyFrame, TargetProof } from "@tallis/contracts";
import { normalizeSpace, stableJson } from "./util.ts";
import { onSite, siteScopeOf } from "./site-target.ts";

export function buildTargetProof(
  job: Job,
  targetIndex: number,
  safety: SafetyFrame,
  snapshotId: string,
  canonicalize: (url: string) => string,
  pageText = "",
): TargetProof {
  const intent = job.targets[targetIndex];
  const identity = safety.primaryIdentity;
  const observed = {
    canonicalUrl: identity?.canonicalUrl ?? safety.canonicalUrl,
    name: identity?.name ?? "",
    snapshotId,
    safetySha256: safety.sha256,
  } as TargetProof["observed"];
  if (identity?.headline) observed.headline = identity.headline;
  if (!intent) {
    return { jobId: job.id, targetIndex, intent: { kind: "profile_url", canonicalUrl: "" }, observed, match: "none", matchedFacts: [] };
  }
  // A site target: the page is on its registrable domain (a fixture: its exact origin). No person is named; the
  // page itself is what the customer pasted. [any-site lane]
  if (intent.kind === "site") {
    const scope = siteScopeOf(intent.origin);
    const match = scope && onSite(safety.canonicalUrl, scope) ? "same_origin" : "none";
    return { jobId: job.id, targetIndex, intent, observed: { ...observed, canonicalUrl: safety.canonicalUrl, name: "" }, match, matchedFacts: [] };
  }
  if (!identity) return { jobId: job.id, targetIndex, intent, observed, match: "none", matchedFacts: [] };
  if (intent.kind === "profile_url") {
    const match = canonicalize(intent.canonicalUrl) === identity.canonicalUrl ? "exact_url" : "none";
    return { jobId: job.id, targetIndex, intent, observed, match, matchedFacts: [] };
  }
  // lane phone-calls: a phone target is proven by packages/phone from the page it was read on, never here.
  if (intent.kind === "phone") return { jobId: job.id, targetIndex, intent, observed, match: "none", matchedFacts: [] };
  const norm = (s: string) => normalizeSpace(s.toLowerCase());
  const nameMatches = norm(intent.name) === norm(identity.name);
  const haystack = norm(`${identity.headline ?? ""} ${pageText}`);
  const matchedFacts = intent.facts.filter((f) => f.trim() && haystack.includes(norm(f)));
  const match = nameMatches && matchedFacts.length > 0 && matchedFacts.length === intent.facts.length ? "name_and_facts" : "none";
  return { jobId: job.id, targetIndex, intent, observed, match, matchedFacts };
}

// The parts of a proof that must not change between the proposal and the claim. The snapshot id
// and frame hash inside `observed` name where it was seen, so they are not compared here.
export function proofKey(p: TargetProof): string {
  return stableJson({
    jobId: p.jobId, targetIndex: p.targetIndex, intent: p.intent, match: p.match, matchedFacts: p.matchedFacts,
    canonicalUrl: p.observed.canonicalUrl, name: p.observed.name, headline: p.observed.headline ?? null, siteId: p.observed.siteId ?? null,
  });
}
