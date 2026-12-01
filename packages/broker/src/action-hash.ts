// The approved action's hash (lane approval-card, 2026-09-28; the "Verifiable Action Card" of the
// 2026-09-25 engineering brief). It is built only from what will leave and whom it goes to, as the
// browser read them from the page: the kind, the canonical target URL, the person the target's own page
// names (name, headline, and the profile id the gate binds), the exact text's hash, and the job and
// proposal ids. Never the model's words (its reason) and never where it was seen (snapshot, refs).
// The proposal id makes it one proposal's: an approval of another proposal can never match it.
import type { ConnectorRef, OutwardKind, Sha256, TargetProof, WebChange } from "@tallis/contracts";
import { canonicalJson, sha256 } from "./util.ts";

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

// Which part of the action differs, in plain words, for the refusal's reason (the first that differs).
export function actionDifference(approved: ActionIdentity, now: ActionIdentity): string | null {
  if (approved.proposalId !== now.proposalId || approved.jobId !== now.jobId) return "the approval is for another proposal";
  if (approved.kind !== now.kind) return "the action is not the approved kind";
  if (approved.canonicalUrl !== now.canonicalUrl || approved.observed.name !== now.observed.name
    || (approved.observed.siteId ?? null) !== (now.observed.siteId ?? null)) return "another person is on the page";
  if ((approved.observed.headline ?? null) !== (now.observed.headline ?? null)) return "the person's headline is not the approved one";
  if ((approved.textSha256 ?? null) !== (now.textSha256 ?? null)) return "the text is not the approved text";
  if ((approved.web?.formSha256 ?? null) !== (now.web?.formSha256 ?? null)) return "the form is not the approved form";
  if ((approved.upload?.sha256 ?? null) !== (now.upload?.sha256 ?? null) || (approved.upload?.fileId ?? null) !== (now.upload?.fileId ?? null)) return "the file is not the approved file";
  if (approved.connector || now.connector) {
    const a = approved.connector, b = now.connector;
    if (a?.serverId !== b?.serverId || a?.tool !== b?.tool) return "the app call is not the approved one";
    if (a?.argsSha256 !== b?.argsSha256) return "the app call's details are not the approved ones";
  }
  return null;
}
