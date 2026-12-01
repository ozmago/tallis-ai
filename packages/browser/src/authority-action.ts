// Browser-local pure action identity. Keep parity with broker action-hash/authority-action via its test.
import type { AuthorityStep, OutwardActionInput } from "@tallis/contracts";
import type { ConnectorRef, OutwardKind, Sha256, TargetProof, WebChange } from "@tallis/contracts";
import { stableJson as canonicalJson, sha256 } from "./util.ts";

export const ACTION_HASH_VERSION = "tallis.action@1";

// The ask reason when Preview is the only reason to ask. The cell compares a decision's reason with it to
// show the agent's note instead of a reason that says nothing new (Jev 0.89). Keep it fixed.
export const PREVIEW_ASK_REASON = "Preview is on: every action asks first.";

export interface ActionIdentity {
  proposalId: string;
  jobId: string;
  kind: OutwardKind;
  canonicalUrl: string;
  observed: Pick<TargetProof["observed"], "name" | "headline" | "siteId">;
  textSha256?: Sha256;
  // web.other on a site target (any-site lane): the control and the whole form as the page showed them. Only in the
  // hash when present, so every earlier action keeps its hash.
  web?: { control: WebChange["control"]; formSha256: Sha256 };
  // web.upload (files-2 slice 5): the file box's words and the exact file (the store's cleaned name, size, hash).
  upload?: UploadIdentity;
  // mcp.tool (mcp-client lane): the app, the tool and the arguments' hash.
  connector?: ConnectorRef;
}
export interface UploadIdentity { fileId: string; name: string; bytes: number; sha256: Sha256; control: string }

export function actionSha256(a: ActionIdentity): Sha256 {
  return sha256(canonicalJson({
    v: ACTION_HASH_VERSION,
    proposalId: a.proposalId,
    jobId: a.jobId,
    kind: a.kind,
    target: a.canonicalUrl,
    name: a.observed.name,
    headline: a.observed.headline ?? null,
    siteId: a.observed.siteId ?? null,
    textSha256: a.textSha256 ?? null,
    ...(a.web ? { web: { role: a.web.control.role, name: a.web.control.name, formSha256: a.web.formSha256 } } : {}),
    ...(a.upload ? { upload: { fileId: a.upload.fileId, name: a.upload.name, bytes: a.upload.bytes, sha256: a.upload.sha256, control: a.upload.control } } : {}),
    ...(a.connector ? { connector: { serverId: a.connector.serverId, tool: a.connector.tool, argsSha256: a.connector.argsSha256 } } : {}),
  }));
}

// The card's hash for a pending outward action, as the cell builds it (approval_needed.actionSha256).
export function cardSha256For(proposalId: string, input: { jobId: string; kind: OutwardKind; canonicalUrl: string; targetProof: TargetProof; textSha256?: Sha256; web?: WebChange; upload?: UploadIdentity; connector?: ConnectorRef }): Sha256 {
  return actionSha256({
    proposalId, jobId: input.jobId, kind: input.kind, canonicalUrl: input.canonicalUrl, observed: input.targetProof.observed,
    ...(input.textSha256 !== undefined ? { textSha256: input.textSha256 } : {}),
    ...(input.web ? { web: { control: input.web.control, formSha256: input.web.formSha256 } } : {}),
    ...(input.upload ? { upload: input.upload } : {}),
    ...(input.connector ? { connector: input.connector } : {}),
  });
}


export const AUTHORITY_REFUSED = 'This step is outside this task. Leave it out and continue with the requested work.';
export interface AuthorityMoney { amount: number; currency: string }
export function authorityAction(input: OutwardActionInput, money?: AuthorityMoney): AuthorityStep {
  const url = new URL(input.canonicalUrl);
  const noun = input.kind.split('.').at(-1)!;
  const kind = money ? 'spend' : input.web?.fields.some(f => f.label === 'Grant: kind') ? 'grant'
    : input.kind === 'web.other' && /^connect$/i.test(input.web?.control.name ?? '') ? 'contact'
    : input.kind === 'web.other' && /^(?:send(?: reply| message| now| request)?|reply)$/i.test(input.web?.control.name ?? '') && input.web?.fields.some(f => /^(?:Reply|Message|Write a message)$/.test(f.label)) ? 'message'
    : noun === 'message' || noun.endsWith('_note') ? 'message' : noun === 'connect' || noun === 'call' ? 'contact' : 'change';
  const actionSha256 = cardSha256For('authority', input);
  return { id: `astep_${sha256(canonicalJson({ actionSha256, runId: input.runId, snapshotId: input.snapshotId, generation: input.generation, elementFingerprint: input.elementFingerprint }))}`,
    kind, site: /^https?:$/.test(url.protocol) ? url.origin : `${url.protocol}${url.host ? `//${url.host}` : ''}`, targetUrl: url.href, actionSha256,
    ...(['message', 'contact'].includes(kind) ? { person: input.targetProof.observed.name || input.canonicalUrl } : {}), ...(money ?? {}) };
}
