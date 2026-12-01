// Deterministic verifiers, one per kind and version. [F10] They read the full reads kept on disk
// (the artifacts), never the model's words. Missing, changed, ambiguous or incomplete signals give
// "unknown", never "done". After the click, never "not_done" either (lane recheck, review F1): a read again settles it.
import type { ArtifactRef, EvidenceRef, ExecutionAttempt, FullSnapshot, NetworkRequestInfo, Outcome, Verifier } from "@tallis/contracts";
import { join } from "node:path";
import { composerHashInput, type StoredReading } from "./snapshot.ts";
import { composeTarget, sameName } from "./site.ts";
import { pageSays } from "./page-says.ts";
import { newId, sha256, writeFileDurable } from "./util.ts";

export interface EvidenceStore {
  stateRoot: string;
  runDir: string;
  load(artifact: ArtifactRef): StoredReading | null;
}

type GatedNetwork = NetworkRequestInfo & { effect?: string; status?: number; afterClaim?: boolean; boundTo?: string; conversationUrn?: string; failed?: boolean;
  sensor?: boolean; afterRead?: boolean; leftAfter?: boolean; lateSend?: boolean };

type Gated = GatedNetwork & {
  unrelated?: boolean; quiet?: boolean; telemetry?: boolean; renderAfterSend?: boolean; afterSend?: boolean; unbound?: string;
  bodyShape?: { bodyKind: string; keys: string[] };
};

// Requests the action's click sent that left the browser and could change something (blocked ones never left). A
// sensor and the after-read's requests are evidence, not the action's request (lane recheck, review F3).
function mutationsIn(network: GatedNetwork[]): GatedNetwork[] {
  return (network as Gated[]).filter((n) => !n.unrelated && !n.sensor && !n.afterRead
    && (n.effect ? n.effect !== "read_only" : !["GET", "HEAD", "OPTIONS"].includes(n.method.toUpperCase())));
}

// Lane recheck (Codex hotfix review F1): after the click was dispatched, seeing no request leave never proves that
// nothing left (a worker, a socket, a page retry, a path the gate does not see; run_5becf413). So a verifier says
// unknown where it used to say not_done, and the recheck reads the page again to settle it (message and connect), or
// the customer does (every other kind). Only the tools' own no-click paths, before the click, record not_done.
const NOT_SEEN = "no request was seen leaving and the page did not change; that does not prove nothing left";

// The action's own request came back accepted (2xx), and did not fail after that answer began. [review f5, round 6 F2]
function accepted(network: GatedNetwork[]): boolean {
  return mutationsIn(network).some((m) => (m.status ?? 0) >= 200 && (m.status ?? 0) < 300 && !m.failed);
}

// Facts are a closed set per kind (the broker's schema): canonical https URLs, hashes, enums and
// booleans only. Counts and details stay in the artifact. A URL that is not canonical https (a local
// fixture) is left out rather than bent.
type Facts = Record<string, string | boolean>;
function url(u: string | undefined): string | undefined {
  if (!u) return undefined;
  try { const x = new URL(u); return x.protocol === "https:" && x.href === u && !/\s/.test(u) ? u : undefined; } catch { return undefined; }
}
function facts(entries: Record<string, string | boolean | undefined>): Facts {
  return Object.fromEntries(Object.entries(entries).filter(([, v]) => v !== undefined)) as Facts;
}

function snapshotEvidence(s: FullSnapshot, f: Facts): EvidenceRef {
  return { id: newId("ev"), kind: "snapshot", artifact: s.artifact, facts: f, capturedAt: s.capturedAt };
}

type Final = Pick<Outcome, "state" | "verifier" | "ambiguity">;

function networkEvidence(store: EvidenceStore, attempt: ExecutionAttempt, network: GatedNetwork[], final?: Final, reuse?: EvidenceRef): EvidenceRef {
  const id = reuse?.id ?? newId("ev");
  const rel = join(store.runDir, "evidence", `${id}.json`);
  // Method, URL, status and effect only; no request bodies. afterClaim: the profile read for the verifier.
  // blocked: it never left the browser; quiet: a blocked GET or HEAD that names no action (gate.ts claimQuiet); telemetry:
  // a blocked request on a named telemetry path (not ambiguity); renderAfterSend:
  // a blocked rendering POST after the send's 2xx that names no action (not ambiguity by itself). unbound: the
  // claimed kind's request refused as not bound to the target, and the rule that refused it. afterSend: a
  // pinned after-send housekeeping request blocked after the send's 2xx (not ambiguity by itself). bodyKind,
  // bodyKeys: a blocked request like a housekeeping rule but off its shape: its body's kind and plain key names
  // only (gate.ts bodyShape), never values, to pin a shape a live run shows. failed: the request that left failed
  // after its answer began. outcome: the attempt's final outcome and why,
  // as recorded with the broker (the receipt has no field for the why). [round 6: afterSend, bodyKeys]
  const muts = mutationsIn(network);
  const requests = (network as Gated[]).map((n) => ({
    method: n.method, url: n.url, resourceType: n.resourceType, effect: n.effect, status: n.status,
    ...(n.afterClaim ? { afterClaim: true } : {}), ...(n.unrelated || (n.afterRead && !n.leftAfter) ? { blocked: true } : {}), ...(n.quiet ? { quiet: true } : {}),
    ...(n.telemetry ? { telemetry: true } : {}),
    ...(n.renderAfterSend ? { renderAfterSend: true } : {}), ...(n.afterSend ? { afterSend: true } : {}), ...(n.boundTo ? { boundTo: n.boundTo } : {}),
    ...(n.unbound ? { unbound: n.unbound } : {}),
    ...(n.unrelated && n.bodyShape ? { bodyKind: n.bodyShape.bodyKind, bodyKeys: n.bodyShape.keys } : {}),
    ...(n.failed ? { failed: true } : {}),
    // Lane recheck (review F3): a sensor that left during the claim; a request of the after-read (left, or a late retry).
    ...(n.sensor ? { sensor: true } : {}), ...(n.afterRead ? { afterRead: true } : {}), ...(n.leftAfter ? { leftAfter: true } : {}),
    ...(n.lateSend ? { lateSend: true } : {}),
  }));
  const outcome = final ? { state: final.state, verifier: final.verifier, ...(final.ambiguity ? { ambiguity: final.ambiguity } : {}) } : undefined;
  // conversation: the conversation URN the claimed message was sent into, as the compose page's read proved it
  // (ids only). [live test 3, attempts 2-4]
  const conversation = muts.find((m) => m.conversationUrn)?.conversationUrn;
  const body = JSON.stringify({ attemptId: attempt.id, mutations: muts.length, ...(conversation ? { conversation } : {}), requests, ...(outcome ? { outcome } : {}) });
  writeFileDurable(join(store.stateRoot, rel), body);
  return {
    id, kind: "network",
    artifact: { id, path: rel, sha256: sha256(body), bytes: Buffer.byteLength(body) },
    // An evidence file added only for the outcome (none was written) carries no facts: every kind allows that.
    facts: reuse ? { ...reuse.facts } : final ? {} : { accepted: muts.some((m) => (m.status ?? 0) >= 200 && (m.status ?? 0) < 300) },
    capturedAt: reuse?.capturedAt ?? new Date().toISOString(),
  };
}

// The final outcome and its reason, written into the attempt's network evidence file before the broker
// records it (rewriting the verifier's file, or adding one when there is none). [live 1 attempt 5]
export function sealOutcome(store: EvidenceStore, attempt: ExecutionAttempt, network: NetworkRequestInfo[], outcome: Outcome): Outcome {
  const old = outcome.evidence.find((e) => e.kind === "network" && e.artifact.path === join(store.runDir, "evidence", `${e.id}.json`));
  const net = networkEvidence(store, attempt, network as GatedNetwork[], outcome, old);
  return { ...outcome, evidence: [...outcome.evidence.filter((e) => e !== old), net] };
}

const unknown = (verifier: string, ambiguity: string, evidence: EvidenceRef[]): Outcome => ({ state: "unknown", evidence, verifier, ambiguity });

// Does this page show that conversation? The same compose page, for the same person, the claim was made on (the
// claim proved its conversation there), or the conversation's own thread page (/messaging/thread/<its id>/).
// Anything else: no. [live test 3, attempts 2-4; review f5: Jev compose_ok 0.56 at confidence 0.56, my call:
// the lane asks to verify on the compose page; a fresh thread load is left for a later lane]
function conversationShown(pageUrl: string, conversationUrn: string, beforeUrl: string): boolean {
  const compose = composeTarget(pageUrl);
  if (compose) return compose.id === composeTarget(beforeUrl)?.id;
  const id = conversationUrn.match(/,([^,()\s]+)\)$/)?.[1];
  let path = "";
  try { path = new URL(pageUrl).pathname; } catch { return false; }
  const thread = path.match(/^\/messaging\/thread\/([^/]+)\/?$/)?.[1];
  if (!id || !thread) return false;
  try { return decodeURIComponent(thread) === id; } catch { return false; }
}

export function connectVerifier(store: EvidenceStore): Verifier {
  const name = "linkedin.connect";
  const version = "1";
  const id = `${name}@${version}`;
  return {
    name, version, kinds: ["linkedin.connect", "linkedin.connect_note"],
    async verify({ attempt, before, after, network }) {
      const net = networkEvidence(store, attempt, network as GatedNetwork[]);
      const a = after.safety;
      const f = facts({ canonicalUrl: url(a.primaryIdentity?.canonicalUrl), pageKind: a.pageKind, connectionState: a.connectionState ?? "unknown", accepted: accepted(network as GatedNetwork[]), safetySha256: a.sha256 });
      const evidence = [snapshotEvidence(after, f), net];
      const fullBefore = store.load(before.artifact);
      const fullAfter = store.load(after.artifact);
      if (!fullBefore || !fullAfter) return unknown(id, "a full read is missing", evidence);
      if (fullBefore.capped || fullAfter.capped) return unknown(id, "a read was incomplete (capped)", evidence);
      if (a.warning) return unknown(id, `site warning after the click: ${a.pageKind}`, evidence);
      const row = fullAfter.targetConnection;
      if (row && row.canonicalUrl === attempt.canonicalTarget && before.safety.primaryIdentity?.canonicalUrl === attempt.canonicalTarget
        && sameName(row.name, before.safety.primaryIdentity.name) && !['pending', 'connected'].includes(before.safety.connectionState ?? '')
        && accepted(network as GatedNetwork[])) {
        evidence[0] = snapshotEvidence(after, facts({ canonicalUrl: url(row.canonicalUrl), pageKind: a.pageKind, connectionState: row.state, accepted: true, safetySha256: a.sha256 }));
        return { state: 'done', evidence, verifier: id };
      }
      if (a.pageKind !== "profile" || !a.primaryIdentity) return unknown(id, "the page after the click is not the profile", evidence);
      if (a.primaryIdentity.canonicalUrl !== attempt.canonicalTarget) return unknown(id, "the profile after the click is not the target", evidence);
      // The person the claim was for, as the page showed them before the click. [live 1 review f3]
      const who = before.safety.primaryIdentity;
      if (!who || who.canonicalUrl !== attempt.canonicalTarget) return unknown(id, "the page before the click did not show the target", evidence);
      if (!sameName(who.name, a.primaryIdentity.name)) return unknown(id, "the profile after the click is not the person the claim was for", evidence);
      const was = before.safety.connectionState;
      const now = a.connectionState;
      if (now === "pending" || now === "connected") {
        if (was === "pending" || was === "connected") return unknown(id, `already ${was} before the click`, evidence);
        if (!accepted(network as GatedNetwork[])) return unknown(id, "the page changed but no request of the action was accepted", evidence);
        return { state: "done", evidence, verifier: id };
      }
      if (now === "none" && mutationsIn(network as GatedNetwork[]).length === 0 && a.dialogs.length === 0) {
        return unknown(id, `${NOT_SEEN}: the profile still shows Connect`, evidence);
      }
      return unknown(id, `connection state after the click is ${now ?? "missing"}`, evidence);
    },
  };
}

export function messageVerifier(store: EvidenceStore): Verifier {
  const name = "linkedin.message";
  const version = "1";
  const id = `${name}@${version}`;
  return {
    name, version, kinds: ["linkedin.message"],
    async verify({ attempt, before, after, network }) {
      const net = networkEvidence(store, attempt, network as GatedNetwork[]);
      const a = after.safety;
      const fullBefore = store.load(before.artifact);
      const fullAfter = store.load(after.artifact);
      // Only messages the customer wrote count; an incoming copy of the same text is not a send. [f5]
      // A sent message matches line by line: its lines (a <br> or a block each end one) normalised as the
      // claimed text's hash was (composerHashInput: trailing spaces per line trimmed). [multi-line message]
      const count = (r: StoredReading | null) => r ? (r.messages ?? []).filter((m) => !m.incoming && sha256(composerHashInput(m.text)) === attempt.textSha256).length : -1;
      const nBefore = count(fullBefore);
      const nAfter = count(fullAfter);
      const f = facts({
        canonicalUrl: url(a.canonicalUrl), pageKind: a.pageKind, recipientCanonicalUrl: url(a.primaryIdentity?.canonicalUrl),
        renderedTextSha256: attempt.textSha256, textMatches: nAfter === nBefore + 1, accepted: accepted(network as GatedNetwork[]), safetySha256: a.sha256,
      });
      const evidence = [snapshotEvidence(after, f), net];
      if (!attempt.textSha256) return unknown(id, "the attempt has no text hash", evidence);
      if (a.warning) return unknown(id, `site warning after the click: ${a.pageKind}`, evidence);
      if (a.pageKind !== "messaging" || !a.primaryIdentity) return unknown(id, "the page after the click is not the thread", evidence);
      if (a.primaryIdentity.canonicalUrl !== attempt.canonicalTarget) return unknown(id, "the thread's recipient is not the target", evidence);
      if (!fullBefore || !fullAfter) return unknown(id, "a full read is missing", evidence);
      if (fullBefore.capped || fullAfter.capped) return unknown(id, "a read was incomplete (capped)", evidence);
      if (nAfter === nBefore + 1) {
        if (!accepted(network as GatedNetwork[])) return unknown(id, "the thread shows the text but no request of the action was accepted", evidence);
        // The accepted request named the target (its recipient URN or the proven conversation), and the
        // evidence file says which (boundTo). [review f1; Jev evidence_done 0.75]
        const named = mutationsIn(network as GatedNetwork[]).filter((m) => m.boundTo && (m.status ?? 0) >= 200 && (m.status ?? 0) < 300);
        if (!named.length) return unknown(id, "the accepted request did not name the target's recipient or conversation", evidence);
        // Sent into the conversation the compose page's read proved: the text must show in that conversation, on
        // the compose page that shows it or on that conversation's own thread page. [live test 3, attempts 2-4]
        const conversation = named.find((m) => m.conversationUrn)?.conversationUrn;
        if (conversation) {
          const inIt = conversationShown(after.url, conversation, before.url);
          if (!inIt) return unknown(id, `the page after the click does not show the conversation ${conversation}`, evidence);
          return { state: "done", evidence, verifier: id };
        }
        return { state: "done", evidence, verifier: id };
      }
      if (nAfter === nBefore && mutationsIn(network as GatedNetwork[]).length === 0) {
        return unknown(id, `${NOT_SEEN}: the thread does not show the text`, evidence);
      }
      return unknown(id, `the exact text appears ${nAfter} times after and ${nBefore} before`, evidence);
    },
  };
}

// web.upload (files-2 slice 5): the file box holds exactly the approved file (its name and size, read from the box after
// it was set) is proof it was put; the site may have sent it on at once, within the claim. Not done only when the box
// does not hold it and no request that could change something left; otherwise unknown. Facts by hash only.
export function webUploadOutcome(store: EvidenceStore, o: { attempt: ExecutionAttempt; after: FullSnapshot; network: unknown[]; set: { name: string; size: number; sha256: string | null } | null; expected: { name: string; bytes: number; sha256: string } }): Outcome {
  const id = "web.upload@1";
  const net = networkEvidence(store, o.attempt, o.network as GatedNetwork[]);
  const a = o.after.safety;
  // review F5: the box's file hashed in the page must be the approved file.
  const held = o.set !== null && o.set.name === o.expected.name && o.set.size === o.expected.bytes && o.set.sha256 === o.expected.sha256;
  const f = facts({ canonicalUrl: url(a.canonicalUrl), pageKind: a.pageKind, safetySha256: a.sha256, accepted: accepted(o.network as GatedNetwork[]), ...(held ? { fileSha256: o.expected.sha256 } : {}) });
  const evidence = [snapshotEvidence(o.after, f), net];
  if (held) return { state: "done", evidence, verifier: id };
  // Review F2: a box that holds the file proves only that it was put there; one that does not proves nothing was sent
  // no more than an empty network list does (F1).
  if (mutationsIn(o.network as GatedNetwork[]).length === 0) return unknown(id, `${NOT_SEEN}: the file box does not hold the file; check the site and say whether it happened`, evidence);
  return unknown(id, "the file box does not show the file, but a request left: check the site and say whether it happened", evidence);
}

// web.other on a site target (any-site lane): no site code. Done only with the page's own confirmation (verifier-status
// lane, 2026-10-14; "The site said Settings saved. Why does Tallis still ask me if it happened?"): a live region's line
// that appeared with the click and reads as success (page-says.ts), every request of the click that left answered 2xx,
// the page after it on the same origin, a plain page (no sign-in, no warning), both reads whole. A new failure line, a
// request answered otherwise, or no line: unknown, the customer settles it ("It happened" / "It did not") and the receipt
// says "confirmed by you". Never not_done after the click (lane recheck, review F1). Facts: the page after the click, by
// hash only; the line itself stays in the after read on disk (its `live`). Known limit (Codex review): a success line
// is not tied to the approved control; a "Draft saved" or other pending line blocks done, the 2xx rule and the claim's
// at most 4 requests to the site bound the rest.
export function webOtherVerifier(store: EvidenceStore): Verifier {
  const name = "web.other";
  const version = "2";
  const id = `${name}@${version}`;
  return {
    name, version, kinds: ["web.other"],
    async verify({ attempt, before, after, network }) {
      const net = networkEvidence(store, attempt, network as GatedNetwork[]);
      const a = after.safety;
      const f = facts({ canonicalUrl: url(a.canonicalUrl), pageKind: a.pageKind, safetySha256: a.sha256, contentSha256: after.contentSha256, accepted: accepted(network as GatedNetwork[]) });
      const evidence = [snapshotEvidence(after, f), net];
      const muts = mutationsIn(network as GatedNetwork[]);
      if (muts.length === 0) {
        return unknown(id, `${NOT_SEEN}: check the site and say whether it happened`, evidence);
      }
      const fullBefore = store.load(before.artifact);
      const fullAfter = store.load(after.artifact);
      if (!fullBefore || !fullAfter) return unknown(id, "a full read is missing: check the site and say whether it happened", evidence);
      const says = pageSays(fullBefore.live ?? [], fullAfter.live ?? []);
      // The line itself is never quoted here (Codex review: a page's error may hold a key or a person's details).
      if (says.says === "failed") return unknown(id, "the page showed an error or warning line after the click: check the site and say whether it happened", evidence);
      if (fullAfter.liveCut) return unknown(id, "the page's status lines were too many or too long to read whole: check the site and say whether it happened", evidence);
      if (a.warning || a.pageKind !== "other") return unknown(id, `the page after the click is a ${a.pageKind} page: check the site and say whether it happened`, evidence);
      const refused = muts.find((m) => !((m.status ?? 0) >= 200 && (m.status ?? 0) < 300) || m.failed);
      if (refused) return unknown(id, `the site answered ${refused.failed ? "and then failed" : `HTTP ${refused.status ?? "nothing"}`} to ${refused.method}: check the site and say whether it happened`, evidence);
      if (fullBefore.capped || fullAfter.capped) return unknown(id, "a read was incomplete (capped): check the site and say whether it happened", evidence);
      if (originOf(after.url) === undefined || originOf(after.url) !== originOf(before.url)) return unknown(id, "the page after the click is on another site: check the site and say whether it happened", evidence);
      if (says.says === "nothing") return unknown(id, "the page showed no confirmation: check the site and say whether it happened", evidence);
      return { state: "done", evidence, verifier: id };
    },
  };
}

function originOf(u: string): string | undefined {
  try { const o = new URL(u).origin; return o === "null" ? undefined : o; } catch { return undefined; }
}
