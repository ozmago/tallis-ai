// proof lane (2026-10-13, contract 7t): the proof the browser kept after an outward click (the page's address and a
// cropped picture of what confirmed it, every form field painted over) goes with its receipt to the chat, and its
// picture is served to the customer only. Read from <stateRoot>/proofs/<attemptId>.json and .png; a picture whose hash
// does not match the proof's is never served. Never in the broker, Jev or what the model reads.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PROOF_DIR, proofImageById, readProof } from "../../packages/browser/src/proof.ts";

const ROUTE = /^\/chat\/proofs\/(prf_[A-Za-z0-9]{1,64})\.png$/;
export const isProofRoute = (pathname) => ROUTE.test(pathname);

// The proof view for a receipt's event, or null.
export function proofOf(stateRoot, receipt) {
  if (typeof receipt?.attemptId !== "string") return null;
  return readProof(stateRoot, receipt.attemptId);
}

// proofId -> attemptId, learned from the proofs folder (read again on a miss: a new proof since the last look).
export class ProofIndex {
  constructor(stateRoot) { this.stateRoot = stateRoot; this.byId = new Map(); }

  scan() {
    let names = [];
    try { names = readdirSync(join(this.stateRoot, PROOF_DIR)); } catch { return; }
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        const r = JSON.parse(readFileSync(join(this.stateRoot, PROOF_DIR, name), "utf8"));
        if (typeof r?.proofId === "string" && typeof r.attemptId === "string" && `${r.attemptId}.json` === name) this.byId.set(r.proofId, r.attemptId);
      } catch { /* a proof being written, or broken: not served */ }
    }
  }

  image(proofId) {
    if (!this.byId.has(proofId)) this.scan();
    const attemptId = this.byId.get(proofId);
    if (!attemptId) return null;
    return proofImageById(this.stateRoot, attemptId, proofId);
  }
}

// GET /chat/proofs/<proofId>.png (under /chat/: the front door passes it; a customer route: the agent's credential was refused before this).
export function proofRoute(request, response, url, { index, sendJson }) {
  const match = ROUTE.exec(url.pathname);
  if (!match || request.method !== "GET") { sendJson(response, 405, { error: "GET only" }); return; }
  const bytes = index?.image(match[1]) ?? null;
  if (!bytes) { sendJson(response, 404, { error: "proof not found" }); return; }
  response.writeHead(200, {
    "content-type": "image/png",
    "content-length": bytes.length,
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "cache-control": "private, no-store",
  });
  response.end(bytes);
}
