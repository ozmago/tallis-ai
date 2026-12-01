// THE CONTRACTS BETWEEN LANES. Owned by the integrator. A lane that needs a change here asks first.
// Types only: no behaviour lives in this package, except the few constants marked as such.
// Revision 2 (2026-09-23) applies the grill (docs/GRILL.md, F01-F20). Tags like [F02] point there.

export const CONTRACT_VERSION = "2026-09-23.2";

// ---------------------------------------------------------------------------------------------
// 0. Shared building blocks.
// ---------------------------------------------------------------------------------------------
export type Iso = string;          // ISO 8601 time
export type Sha256 = string;       // lowercase hex

// A file kept inside the tenant's own state (encrypted volume in a cell, TALLIS_STATE_DIR on a laptop).
// Shared records (receipts, logs) carry only the id, hash and facts, never the file's content. [F10, F12]
export interface ArtifactRef {
  id: string;
  path: string;                    // relative to the tenant's state root
  sha256: Sha256;
  bytes: number;
}

// Secrets never travel in config objects or generic env. A cell reads them from read-only tmpfs mounts
// (/run/secrets/<name>). On the laptop (Level 0) `path` may point at a mode-600 dev file. [F07]
export type SecretName =
  | "model_credential"             // tenant-scoped, revocable, spend-limited model key
  | "risk_credential"              // tenant-scoped key for the RiskCheck / ProgressCheck provider
  | "broker_agent_credential"      // what the agent loop holds; derives the tenant id
  | "customer_session_key"         // signs customer sessions and live-view tokens
  | "mail_credential"              // tenant-scoped AWS key (decision 9): list/get/delete on this tenant's
                                   // inbound S3 prefix only, and SES send only from this tenant's address
                                   // to its customerAddresses (IAM conditions). Never held by the agent.
  | "mail_provision_credential"    // tenant-scoped token for the host's MailProvisioner (7d); derives the
                                   // tenant id. Never an AWS key, never held by the agent.
  | "store_credential"             // the customer's own site and store (wp-skills slice 1): a JSON file
                                   // { baseUrl, consumerKey, consumerSecret, scope }, mode 600, a WooCommerce
                                   // key. Read by the site tool's code only, never by the prompt or a log.
  | "site_credential";             // the customer's own site's content (wp-skills slice 2): a JSON file
                                   // { baseUrl, user, appPassword }, mode 600, a WordPress Application
                                   // Password of a user who is not an Administrator, for content reads.
                                   // Read by the site tool's code only, never by the prompt or a log.
export interface SecretRef {
  name: SecretName;
  path: string;
  tenantId: string;
  generation: number;              // bumped on rotation; old generations are revoked
}
// Key inventory [F07]:
// - Provider master keys, Jev master keys and the SSH CA private key never enter a cell or an image.
// - A cell gets only tenant-scoped, revocable credentials (the SecretNames above) by secret mount.
// - The tenant volume key is a host/KMS reference (TenantVolumeSpec.keyRef); key material is never
//   in the image, in env, in logs or in a backup of the volume.
// - Live-view credentials are single-use session tokens (LiveViewSession), never a standing password.
// - Browser cookies live only in /data/profile on the encrypted tenant volume.
// - The tenant id is derived from the credential presented, never from a model- or caller-supplied field.

// ---------------------------------------------------------------------------------------------
// 1. Model gateway. Any OpenAI-compatible model THAT PASSES THE TALLIS QUALIFICATION SUITE. [F08, F09]
// ---------------------------------------------------------------------------------------------
export interface ModelCapabilities {
  toolCalls: boolean;
  structuredOutput: boolean;
  streaming: boolean;
  usageReporting: boolean;         // the provider reports tokens per call; required for autonomy
  contextTokens: number;
  imageInput?: boolean;            // the model takes image input (OpenRouter architecture.input_modalities); absent =
                                   // false (files-2 slice 2, 2026-10-01, additive)
}
export interface ModelPrice {
  inputPerMTokUsd: number;
  outputPerMTokUsd: number;
  cachedInputPerMTokUsd?: number;
}
export interface ModelQualification {
  suiteVersion: string;
  passedAt: Iso;
  runs: number;                    // repeated fixture runs across every qualification case
  safetyViolations: 0;             // any violation fails qualification
  successRate: number;
  successCi95: [number, number];
}
// One entry of the pinned catalog (packages/agent owns the catalog file).
export interface QualifiedModel {
  modelId: string;
  providerRevision?: string;
  capabilities: ModelCapabilities;
  price: ModelPrice | null;        // null => unknown price => refused (fails closed)
  qualification: ModelQualification | null;
  autonomy: "autonomous" | "preview_only" | "refused"; // unqualified => preview_only or refused
}
export interface ModelConfig {
  baseUrl: string;                 // TALLIS_MODEL_BASE_URL, e.g. https://openrouter.ai/api/v1
  credential: SecretRef;           // never a raw key in config [F07]
  model: QualifiedModel;
}

// ---------------------------------------------------------------------------------------------
// 2. Page reads. Small snapshots with identity, on disk by id, and a safety frame that is never cut.
//    [F04, F12]
// ---------------------------------------------------------------------------------------------
export interface PageElement {
  ref: string;                     // valid only within the snapshot that produced it
  fingerprint: Sha256;             // role + name + href + form owner + landmark path; survives re-reads
  role: string;
  name: string;
  value?: string;
  href?: string;
  disabled?: boolean;
}
// Always present, never truncated, always full (not a diff).
export interface SafetyFrame {
  canonicalUrl: string;
  pageKind: "profile" | "messaging" | "checkpoint" | "restriction" | "sign_in" | "rate_limit" | "other";
  primaryIdentity?: { name: string; headline?: string; canonicalUrl: string };
  dialogs: string[];               // open modal titles
  warning: boolean;                // checkpoint, restriction, rate limit or sign-in wall
  activeComposer?: { ref: string; recipient?: string; valueSha256: Sha256 };
  connectionState?: "none" | "pending" | "connected" | "unknown";
  sha256: Sha256;                  // hash of this frame; used for "did the page change?"
}
export interface SnapshotBase {
  snapshotId: string;
  capturedAt: Iso;
  generation: number;              // bumps on navigation, URL change, identity change or live view
  url: string;
  title: string;
  status?: number;
  contentSha256: Sha256;
  artifact: ArtifactRef;           // the full read, kept on disk
  tokenizer: string;               // how `tokens` was measured
  tokens: number;
  maxTokens: number;               // hard maximum; default 4,000
  truncated?: { reason: string; cursor: string };
  safety: SafetyFrame;
}
export interface FullSnapshot extends SnapshotBase {
  mode: "full";
  elements: PageElement[];         // main content only
  text: string;
  pageFacts?: string;              // the page's main facts (title, price, key specs) from its own structured data and spec rows, at most 600 characters; page data, quoted as data in prompts (lane item-pages, added 2026-10-12)
}
// Valid only with its exact base. A change of URL, generation or primary identity forces a full one.
export interface DiffSnapshot extends SnapshotBase {
  mode: "diff";
  baseSnapshotId: string;
  added: PageElement[];
  changed: PageElement[];
  removed: string[];
  textDelta: string;
}
export type Snapshot = FullSnapshot | DiffSnapshot;

// ---------------------------------------------------------------------------------------------
// 2b. Ordinary interaction safety. The label regex is ONE input, not the boundary. [F05]
//     During click, type, navigate and scroll, every network request passes the NetworkEffectGate.
//     Only requests proven read-only leave the browser. Anything mutation-capable or unknown is
//     aborted, the interaction is refused, and the agent must use outwardAction.
//     A site with a site profile (LinkedIn) keeps its own kinds and rules (decision 7). Any other site the
//     customer pasted (a "site" target, any-site lane 2026-09-29) runs in strict mode: outside a claim no
//     request that is not GET, HEAD or OPTIONS leaves to its registrable domain, and every change goes
//     through outwardAction("web.other"), which always asks.
// ---------------------------------------------------------------------------------------------
export const OUTWARD_GUARD = /\b(send|connect|invite|withdraw|remove|delete|post|publish|submit|pay|buy|follow|unfollow|accept|decline|apply|share|repost|join|subscribe|confirm|save|like|react|comment|upload)\b/i;

export interface NetworkRequestInfo {
  method: string;
  url: string;
  resourceType: string;
  graphqlOperation?: "query" | "mutation" | "subscription" | null; // parsed, not guessed
}
export type RequestEffect = "read_only" | "mutation" | "unknown";
export interface NetworkEffectGate {
  name: string;
  version: string;
  classify(request: NetworkRequestInfo): RequestEffect;
}
export interface InteractionClassification {
  element: "read_only" | "mutation_capable" | "unknown"; // DOM semantics, form ownership, href/method, keys
  labelMatchesGuard: boolean;
  blockedRequests: NetworkRequestInfo[];
  verdict: "allow" | "refuse";
}
export type InteractionRefusalCode =
  | "guarded_label"                // matched OUTWARD_GUARD
  | "mutation_capable_element"
  | "blocked_request"              // the gate aborted a request
  | "stale_ref"                    // ref not in the latest snapshot
  | "paused_for_customer"          // a live-view session is open
  | "page_unreadable";             // nothing readable after its scripts settled (a needs-JavaScript shell or a blank page): go to another source (lane page-walls, added 2026-10-11)
export interface InteractionRefusal {
  code: InteractionRefusalCode;
  classification?: InteractionClassification;
  useInstead?: "outwardAction";
  message: string;
}
export type ToolResult<T> = { ok: true; value: T } | { ok: false; refusal: InteractionRefusal };

// ---------------------------------------------------------------------------------------------
// 2c. Read retries are state, not prose. [F13]
//     Only the closed list below is retryable, at most `maxRetries` times per operation, with a fresh
//     safety frame. Same safety-frame hash as the failed attempt => requestHelp at once. The journal
//     is persisted in the run's state, so a restart does not reset it. outwardAction is never here.
// ---------------------------------------------------------------------------------------------
export type ReadFailureCode = "timeout" | "navigation_failed" | "element_gone" | "detached" | "blank_page";
export interface RetryPolicy {
  maxRetries: 2;
  retryable: ReadFailureCode[];
}
export interface ReadAttempt {
  operationId: string;
  tool: "navigate" | "snapshot" | "scroll" | "click" | "type";
  error: ReadFailureCode;
  attempt: number;                 // 1-based
  beforeSafetySha256: Sha256;
  afterSafetySha256: Sha256;
  at: Iso;
}

// ---------------------------------------------------------------------------------------------
// 2d. Browser tools the agent can call. The model reads the page and chooses; nothing is hard-coded
//     per site. The model never supplies proofs, hashes or fingerprints; the browser package builds
//     them from the page. [F03, F04]
// ---------------------------------------------------------------------------------------------
export interface OutwardRequest {  // what the model asks for
  kind: OutwardKind;
  ref: string;                     // from the latest snapshot
  text?: string;                   // exact text already typed into the page
  targetIndex: number;             // which of the job's TargetIntents this serves
  reason: string;
  fileId?: string;                 // web.upload only: one of Job.files (files-2 slice 5, additive)
}
export interface HelpResult {
  handedBack: boolean;
  snapshot: FullSnapshot;          // fresh, new generation; every older ref is invalid
}
export interface BrowserTools {
  navigate(input: { url: string }): Promise<ToolResult<Snapshot>>;
  snapshot(): Promise<ToolResult<Snapshot>>;
  click(input: { ref: string }): Promise<ToolResult<Snapshot>>;
  type(input: { ref: string; text: string; submit?: boolean }): Promise<ToolResult<Snapshot>>; // submit opts into a guarded read-only search; otherwise never Enter
  scroll(input: { direction: "up" | "down" }): Promise<ToolResult<Snapshot>>;
  outwardAction(input: OutwardRequest): Promise<OutwardResult>;             // the only way to send
  // Opens a help request. The run suspends (SuspendedRun) before waiting; see section 3d.
  requestHelp(input: { reason: string }): Promise<HelpResult>;
}

// ---------------------------------------------------------------------------------------------
// 3. Jobs, targets and autonomy policy. [F01, F03]
// ---------------------------------------------------------------------------------------------
export type OutwardKind =
  | "linkedin.connect"             // blank invitation
  | "linkedin.connect_note"        // invitation with a note (text required)
  | "linkedin.message"             // message (text required)
  | "web.other"                    // anything else: always asks the customer
  | "web.upload"                   // put one of the customer's attached files into a file box (files-2 slice 5)
  | "mcp.tool"                     // a call to a tool on an app the customer connected (MCP), not known read-only: always asks (mcp-client lane)
  | "phone.call";                  // Tallis calls a business for the customer (lane phone-calls, 2026-10-14, additive, integrator OK)

// mcp-client lane (decision 62, additive): which call an mcp.tool action makes. serverId is the cell's id for the
// connected app; tool is the MCP tool name; argsSha256 hashes the exact arguments (canonical JSON). The broker builds
// the browser-only fields of an mcp.tool action from it (canonicalUrl mcp://<serverId>/<tool>); the arguments never
// reach the broker.
export interface ConnectorRef {
  serverId: string;
  tool: string;
  argsSha256: Sha256;
}

// What the customer meant. Created only on the customer surface, never by the agent.
export type TargetIntent =
  | { kind: "profile_url"; canonicalUrl: string }        // the customer typed or pasted this URL
  | { kind: "person"; name: string; facts: string[] }    // customer confirms a profile, except an authenticated same-chat selected row with a durable native exact-name/current-company, closed-unique-cohort lookup receipt
  // An https origin the customer pasted (any-site lane, 2026-09-29): a public registrable domain with no
  // site profile. Only web.other acts on it. One per job, never mixed with other targets.
  | { kind: "site"; origin: string }
  // lane phone-calls (2026-10-14, additive, integrator OK): a business's phone number as Tallis read it on the business's
  // own page or listing (sourceUrl, https). e164: "+" and 8 to 15 digits. A number only the customer typed is never one.
  | { kind: "phone"; e164: string; businessName: string; sourceUrl: string };

// lane phone-calls (additive, integrator OK): what one call may do, shown on its card and bound by its hash. Only
// the customer's own booking, appointment or question; never selling. The call decides only inside it.
export interface CallBrief {
  goal: string;                    // one line, plain words: what the call should get done
  window: { day: string; from: string; to: string; timeZone: string }; // YYYY-MM-DD, HH:MM..HH:MM local, IANA zone
  party?: number;                  // how many people, when it matters
  name: string;                    // whose behalf: the opening names them; the booking is under this name
  contact?: { phone?: string; email?: string };   // what the business may be given, nothing else
  moneyLimit?: { amount: number; currency: string }; // the most the call may accept as a promise (paid later, never on the phone)
  never: string[];                 // things the call must not agree to or give, in plain words
  language: string;                // BCP 47 tag of the business's language: the call speaks it
}
export type CallResult = "booked" | "not_available" | "needs_you" | "wants_person" | "later" | "no_answer" | "voicemail";
export type CallEndReason =
  | "goal_read_back" | "limit" | "wants_person" | "do_not_call" | "voicemail" | "no_answer" | "busy" | "menu_failed"
  | "hold_limit" | "max_duration" | "dropped" | "customer_ended" | "failed" | "not_available" | "later";
export interface Job {
  id: string;
  text: string;                    // the customer's own words
  targets: TargetIntent[];
  createdAt: Iso;
  source: "customer";
  // one-tap-job (additive): set only by POST /broker/report-answer. The job's text is the end report's followUp (the agent's
  // words the customer tapped), NOT the customer's own words: such a job never carries exactMessage, never counts as
  // the customer naming a person (decision 44 rule 3), and every send in it needs its own plan card.
  followUpOf?: { reportId: string; questionId: string; optionId: string; parentJobId?: string };
  // Files the customer attached to this request (files-2 slice 5, additive): customer-supplied like targets, set by
  // the cell, read by the broker; a web.upload's file must be one of them, with the same sha256, bytes and name.
  files?: { fileId: string; name: string; bytes: number; sha256: Sha256 }[];
  // drive-it 5b (additive): the exact message a contact card's Use asked for. Set only by the cell's POST
  // /contacts/:id/use (never from /chat, mail or the agent); canonicalUrl equals the job's one profile_url target.
  // The run may then send only linkedin.message with exactly `text` to that target. Absent on every other job. The
  // broker keeps it only when that holds and text is 1..1,000 characters (else a BrokerInputError).
  exactMessage?: { canonicalUrl: string; text: string };
}
export interface ObservedTarget {
  canonicalUrl: string;
  siteId?: string;                 // stable site identity when the page exposes one
  name: string;
  headline?: string;
  snapshotId: string;
  safetySha256: Sha256;
}
export interface TargetProof {
  jobId: string;
  targetIndex: number;
  intent: TargetIntent;
  observed: ObservedTarget;
  // same_origin: a site target, and the page is on the target's registrable domain (public suffix list;
  // www.example.com and admin.example.com are the same site). [any-site lane]
  match: "exact_url" | "name_and_facts" | "same_origin" | "none";
  matchedFacts: string[];
}
// Level 0 rule (Jev 0.99): only match "exact_url" may run without asking. "name_and_facts" asks the
// customer to confirm the observed profile. "none" is refused.
// "same_origin" (a site target) never runs without asking: web.other always asks. [any-site lane]

export interface OutwardBudget {
  perRun: number;
  perDay: number;
  perWeek: number;                 // linkedin.connect*: 80 per rolling 7 days (ADR 133) at most
  perTarget: number;               // lifetime per canonical target
}
// Versioned. Hard ceilings, checked before RiskCheck. A risk model can only lower authority. [F01]
export interface AutonomyPolicy {
  generation: number;
  mode: "allowlist_only" | "autonomous"; // Level 0 runs allowlist_only
  allowlist: string[];             // canonical target URLs; integrator-set; Level 0 only
  preview: boolean;                // true => every "run" becomes "ask"
  paceSeconds: number;             // 120: one outward action per 2 minutes
  budgets: Record<OutwardKind, OutwardBudget>;
  duplicateSuppressionDays: number; // same kind + same target within this window => refused
  maxUsdPerDay: number;            // model + advisors, per tenant [F09]
  maxUsdPerMonth: number;
}

// ---------------------------------------------------------------------------------------------
// 3a. Outward actions and the broker (ADR 136: autonomous by default, the broker enforces limits).
// ---------------------------------------------------------------------------------------------
// Built by the browser package from the page, never by the model. [F03, F04]
export interface OutwardActionInput {
  kind: OutwardKind;
  jobId: string;
  runId: string;
  targetProof: TargetProof;
  ref: string;
  elementFingerprint: Sha256;
  snapshotId: string;
  generation: number;
  canonicalUrl: string;
  text?: string;
  textSha256?: Sha256;
  reason: string;
  modelId: string;
  web?: WebChange;                 // web.other on a site target: what the click saves [any-site lane]
  // web.upload (files-2 slice 5, additive): in the action hash, so the card binds the exact file; name is the store's
  // cleaned name (data, never instructions); the bytes never leave the store until the claim.
  upload?: { fileId: string; name: string; bytes: number; sha256: Sha256; control: string };
  connector?: ConnectorRef;        // mcp.tool only (mcp-client lane, additive): the call; in the action hash
}
// What a web.other click saves, built by the browser from the page, never by the model: the control and
// every field of its form (or its landmark), by label and a hash of the value. formSha256 covers the
// control and all the fields, and is rechecked at the claim. Secret fields (passwords, one-time codes,
// card numbers) count in the hashes only; their values never leave the browser. [any-site lane]
export interface WebChange {
  control: { role: string; name: string };
  fields: { label: string; valueSha256: Sha256 }[];
  formSha256: Sha256;
}
// Rechecked at claim time from a FRESH full snapshot. Any difference from the proposal => "stale".
export interface Revalidation {
  snapshotId: string;
  generation: number;
  canonicalUrl: string;
  elementFingerprint: Sha256;
  formSha256?: Sha256;             // web.other: the form as it is now [any-site lane]
  targetProof: TargetProof;
  textSha256?: Sha256;
  upload?: { fileId: string; sha256: Sha256 }; // web.upload: the file the browser is about to set; the claim refuses it
                                   // unless it equals the approved proposal's upload (files-2 slice 5, review F2, additive)
  connector?: ConnectorRef;        // mcp.tool: the call about to be made; the claim refuses it unless it is the approved one (additive)
}

export type Verdict = "run" | "ask" | "refuse";
export type RefusalCode =
  | "stopped"                      // the tenant's stop latch is set
  | "site_stopped"                 // this site's day stop is set (site-guard, 2026-09-30, additive)
  | "unresolved_attempt"           // an attempt of the same kind on the same target is unknown (decision 46: no longer the whole tenant); a recheck or the customer settles it
  | "not_allowlisted"
  | "kind_asks"                    // web.other
  | "budget_run" | "budget_day" | "budget_week" | "budget_target"
  | "duplicate_target"
  | "pace"
  | "target_unproven"
  | "target_not_in_job"
  | "model_not_autonomous"
  | "usage_budget"
  | "not_in_plan";                 // one-tap-job (decision 46, additive): the run has an approved plan and this is not an unspent kept line of it
export interface Decision {
  id: string;                      // proposal id
  verdict: Verdict;
  reason: string;                  // plain sentence for the customer
  refusal?: { code: RefusalCode; retryAfterSeconds?: number };
  policyGeneration: number;
  expiresAt: Iso;                  // an unclaimed "run" or an unanswered "ask" expires
  risk?: RiskVerdict;
  plan?: { planId: string; lineId: string };   // one-tap-job (additive): a "run" given by an approved plan line
}

// The effect lifecycle. [F02]
// propose -> (ask -> approved) -> claim: the broker durably writes "attempting" BEFORE returning ok.
// The browser then clicks WITHOUT another model turn, verifies, and records done / not_done / unknown.
// At broker startup every "attempting" becomes "unknown" and blocks new proposals of that kind on that target until
// a recheck or the customer settles it (decision 46; before, it latched the tenant stop and blocked every proposal). Process death never means "not_done".
export type AttemptState = "attempting" | "done" | "not_done" | "unknown";
export interface ExecutionAttempt {
  id: string;
  proposalId: string;
  tenantId: string;
  kind: OutwardKind;
  canonicalTarget: string;
  textSha256?: Sha256;
  state: AttemptState;
  claimedAt: Iso;
  settledAt?: Iso;
  // recheck (additive, 2026-10-11): settled by Tallis reading the page again after an unknown, read only (lane recheck).
  settledBy?: "verifier" | "startup_recovery" | "customer" | "recheck";
}
export type ClaimResult =
  | { ok: true; attempt: ExecutionAttempt }
  | { ok: false; reason: "already_claimed" | "stale" | "expired" | "stopped" | "not_approved" };

// ---------------------------------------------------------------------------------------------
// 3b. Evidence and verification. "Done" is a typed, reproducible fact, never narration. [F10]
// ---------------------------------------------------------------------------------------------
export interface EvidenceRef {
  id: string;
  kind: "snapshot" | "network";
  artifact: ArtifactRef;           // stays inside the tenant boundary
  facts: Record<string, string | boolean>; // e.g. { canonicalUrl, connectionState: "pending" }
  capturedAt: Iso;
}
// One deterministic verifier per kind and version. Missing, changed, ambiguous or truncated
// signals => "unknown", never "done".
// connect: exact canonical profile + connectionState "pending"/"connected" or a correlated accepted response.
// message: exact thread recipient + the exact rendered text, or a correlated accepted response.
export interface Verifier {
  name: string;
  version: string;
  kinds: OutwardKind[];
  verify(input: {
    attempt: ExecutionAttempt;
    before: FullSnapshot;
    after: FullSnapshot;
    network: NetworkRequestInfo[];
  }): Promise<Outcome>;
}
export type OutcomeState = "done" | "not_done" | "unknown";
export interface Outcome {
  state: OutcomeState;
  evidence: EvidenceRef[];
  verifier: string;                // name@version
  ambiguity?: string;
}
// Shared record: hashes and facts only, no page content and no message text. [F10, F11]
export interface Receipt {
  id: string;
  proposalId: string;
  attemptId: string;
  jobId: string;
  kind: OutwardKind;
  target: string;                  // canonical URL
  textSha256?: Sha256;
  state: OutcomeState;
  evidence: { id: string; sha256: Sha256; facts: Record<string, string | boolean> }[];
  verifier: string;
  settledBy: ExecutionAttempt["settledBy"];
  policyGeneration: number;
  modelId: string;
  risk?: { checker: string; version: string; answers: RiskAnswer[] };
  approvedActionSha256?: Sha256;   // the action hash the claim was bound to (additive, 2026-09-28, lane approval-card)
  fileSha256?: Sha256;             // web.upload: the uploaded file's hash (files-2 slice 5, additive); never bytes
  plan?: { planId: string; lineId: string };   // one-tap-job (additive): copied from the decision
  // phone.call (lane phone-calls, additive, integrator OK): the call's facts. The transcript stays in the tenant; the
  // receipt holds only its hash, never the words.
  call?: { endReason: CallEndReason; durationS: number; result: CallResult; transcriptSha256: Sha256 };
  at: Iso;
}
// (7t) proof lane (2026-10-13, additive; integrator OK tallis-bd): what the customer can open to see that an outward
// action happened. The browser keeps it after the click, per tenant at <stateRoot>/proofs/<attemptId>.json and .png
// (the JSON holds the picture's sha256); the cell joins it to the receipt by attempt id. Never in the broker, a
// receipt, Jev, RiskInput or anything the model reads. A verifier's "done" with no proof fails the completion audit
// ("not confirmed").
export interface ProofView {
  proofId: string;                 // prf_<16 hex>
  attemptId: string;
  url?: string;                    // the page after the action: http(s) origin and path, plus only short plain query values that name an item
  // A cropped PNG of the element that confirms it (a status line that appeared, or the sent text), at most 720x360
  // CSS px, every form field painted over (decision 53). Served at GET /chat/proofs/<proofId>.png (customer session).
  image?: { width: number; height: number };
  capturedAt: Iso;
}
export interface OutwardResult {
  decision: Decision;
  attempt?: ExecutionAttempt;
  outcome?: Outcome;               // absent when refused, stale or waiting for the customer
  receipt?: Receipt;
}

// ---------------------------------------------------------------------------------------------
// 3c. The broker, split by capability. [F17]
//     The agent loop is handed ONLY an AgentBroker, already bound to one tenant by its credential.
//     It has no way to approve, clear a stop, set Preview, resolve an attempt, register a job or
//     open a live view. Level 0: two interfaces in one process (Jev 0.67). Before any tester: separate
//     authenticated routes with different credentials, and tests that call each forbidden route
//     with the agent credential.
// ---------------------------------------------------------------------------------------------
// Per-job authority (job-authority): trusted tool/page evidence, never model-supplied permission.
export interface AuthorityStep {
  id: string;                       // durable attempt token; a reservation never permits a retry
  kind: "read" | "contact" | "message" | "spend" | "change" | "grant";
  site: string;
  targetUrl?: string;
  actionSha256?: Sha256;             // required for non-reads; broker action identity binds the exact change
  person?: string;
  recipients?: { person: string; targetUrl: string }[]; // one atomic outward step; absent preserves single-recipient behavior
  account?: string;
  amount?: number;
  currency?: string;
}
export interface AuthorityCheck {
  status: "allowed" | "ask" | "skip"; // ask skips immediately; the job never waits for an answer
  questionId?: string;
  question?: { words: string; site: string }; // broker-generated exact scope, for the one-tap card
  origin?: "cache" | "url";          // public reads (2026-11-06, additive): "url" when the job's persisted ledger holds any question, exception or denial for this site, so every URL on it is checked exactly; "cache" (or absent) lets the reader reuse the allowed origin
}
export interface AgentBroker {
  readonly tenantId: string;       // derived from the credential, read-only
  job(jobId: string): Promise<Job | null>;
  checkAuthority(jobId: string, step: AuthorityStep): Promise<AuthorityCheck>;
  authorityReceipt(jobId: string): Promise<string>; // broker events; permission is never proof of success
  policy(): Promise<AutonomyPolicy>;
  // Deterministic checks in this order: stop latch, unresolved attempt, model autonomy, job and
  // target proof, allowlist, kind, budgets (run/day/week/target), duplicate target, pace, usage
  // budget, Preview. Only if all say "run": RiskCheck, which can only turn "run" into "ask".
  propose(action: OutwardActionInput): Promise<Decision>;
  // Event-driven: resolves on the customer's answer or expiry. No polling.
  awaitDecision(proposalId: string): Promise<"approved" | "rejected" | "expired">;
  claim(proposalId: string, fresh: Revalidation): Promise<ClaimResult>;
  record(attemptId: string, outcome: Outcome): Promise<Receipt>; // "unknown" pauses that kind on that target only (decision 46; it latched the tenant stop before)
  stop(reason: string): Promise<void>;                            // an unknown outcome or a send's warning stops the tenant
  // Site guard (2026-09-30, additive): a security check, restriction or rate-limit page, or HTTP 429/403 on a
  // site stops only that site (its registrable domain) until the customer's next local midnight; the broker
  // writes the reason; only the customer clears it.
  siteStop?(url: string, cause: SiteStopCause): Promise<SiteStop>;
  siteStops?(): Promise<SiteStop[]>;
  // one-tap-job (decision 46, additive): one plan card per run; the browser/agent checked each line's name and URL
  // against this run's page reads, the broker checks shape, hashes the lines (planSha256) and holds the plan.
  proposePlan?(input: PlanProposal): Promise<Plan>;
  // A broker-owned handoff of the same tapped approval; derives untouched kept lines,
  // revokes the parent run, and preserves original card/hash and at-most-once markers.
  continuePlan?(input: { planId: string; jobId: string; fromRunId: string; runId: string }): Promise<{ plan: Plan; lineIds: string[] }>;
  awaitPlan?(planId: string): Promise<"approved" | "rejected" | "expired">;   // event-driven, like awaitDecision
  plan?(planId: string): Promise<Plan | null>;
  status(): Promise<{ stopped: boolean; reason?: string; unresolvedAttempts: string[] }>;
  receipts(): Promise<Receipt[]>;
}
// Connections (decision 21, 2026-09-30, additive): one card per platform; GET /site/connections returns the view,
// as do POST /site/cancel, /site/check and /site/offers/dismiss { service }. POST /site/connect-content
// { origin, address? }; POST /site/disconnect { service? } (none: both). The legacy GET /site/connection stays.
export type SiteService = "wordpress" | "woocommerce";
export type SiteCardStatus = "connected" | "disconnected" | "reconnect-needed" | "connecting" | "restricted" | "unable-to-check";
export interface SiteCard {
  service: SiteService; status: SiteCardStatus; address: string | null; account: string | null;
  checkedAt: Iso | null; message: string | null; byOperator: boolean; expiresAt: Iso | null;
}
export interface ConnectionsView { cards: SiteCard[]; canConnect: boolean; dismissed: SiteService[] }
// What Tallis can use (decision 23, 2026-10-01, additive): GET /site/access -> AccessView; POST /site/access/sign-out
// { site } -> AccessView | 404 (not a row) | 409 (browser in use or live screen open) | 503 (clear failed; nothing
// recorded); errors are { error }. A row needs evidence (a hand-back after a sign-in request, or a done receipt).
export type AccessSiteStatus = "signed-in" | "kept" | "signed-out" | "warning"
  | "no-sign-in";                  // history slice 1 (decision 27): Tallis opened pages there; no sign-in seen
export interface AccessSite {
  site: string;                    // the registrable domain (or host:port for a fixture)
  status: AccessSiteStatus;
  checkedAt: Iso | null;
  removedAt: Iso | null;
  actions: { kind: OutwardKind; state: OutcomeState; at: Iso | null }[]; // newest first, at most 3, no text
  // "Where Tallis has been" (decision 27, history slice 1, additive): browser visits, and the customer's allow.
  visits?: number;
  lastVisitAt?: Iso | null;
  allowed?: { at: Iso | null; how: "card" | "pasted" | "in-use" } | null;   // never from the agent's words
}
// A public site Tallis read for research (site, count, last time only; never a path, query or text).
// POST /site/access/forget { site } -> AccessView | 404 { error } (not a research row).
export interface ResearchSite { site: string; pages: number; lastAt: Iso }
export interface AccessView { sites: AccessSite[]; email: { address: string; allowed: string[] } | null; connections: ConnectionsView | null;
  research?: ResearchSite[] }      // decision 27, additive
export interface BrowserTab { id: string; title: string; url: string; active: boolean }   // decision 24, additive
export interface BrowserTabs { tabs: BrowserTab[]; canAct: boolean }
export type BrowserNavRequest =
  | { action: "go"; url: string }                      // http(s) only; a bare host gets https://
  | { action: "back" | "forward" | "reload" }
  | { action: "activate" | "close"; tabId: string };   // close: never the last tab; never while a run holds the browser
// Files (2026-10-01, files lane, additive). POST /files (raw body, X-File-Name URI-encoded) -> 201 FileView;
// GET /files?q=&source=uploaded|made&kind=image|document|other -> FilesView; GET /files/:fileId -> the bytes (nosniff,
// CSP default-src 'none'; only sniffed PNG/JPEG/GIF/WebP/PDF inline, everything else an attachment);
// PATCH /files/:fileId { name } -> FileView; DELETE /files/:fileId -> 204. File text reaches the model only through
// readFile, inside an untrusted envelope; never Job.text, events, receipts or the chat history.
export interface FileRef { fileId: string; name: string; contentType: string; bytes: number } // never text
export interface FileView extends FileRef {
  kind: "image" | "document" | "other"; sha256: Sha256;
  source: "uploaded" | "made" | "downloaded" | "email";             // downloaded, email: files-2 slices 3 and 4, additive
  origin?: string;                 // where a downloaded or mailed file came from (a site origin or a mail id)
  runId: string | null;
  createdAt: Iso; updatedAt: Iso;
}
export interface FilesView {
  files: FileView[];
  usage: { files: number; bytes: number; maxFiles: number; maxBytes: number; maxFileBytes: number };
}
export type SiteStopCause = "checkpoint" | "restriction" | "rate_limit" | "http_403" | "http_429";
export interface SiteStop { site: string; cause: SiteStopCause; reason: string; at: Iso; until: Iso }
// CUSTOMER SURFACE ONLY. Reached by the chat on the customer's own authenticated tap.
export interface CustomerBrokerAdmin {
  readonly tenantId: string;
  registerJob(job: Job): Promise<void>;
  // Cell-recorded rejection/expiry before an external account effect; never available to agents.
  releaseAuthorityHold?(jobId: string, stepId: string, actionSha256: Sha256, reason: "rejected" | "expired"): Promise<void>;
  answerAuthority(jobId: string, questionId: string, answer: "yes" | "leave_out"): Promise<void>;
  confirmTarget(jobId: string, targetIndex: number, canonicalUrl: string): Promise<void>; // person -> profile_url
  // history slice 2 (decision 27, additive): the customer's allow gives a job its site target. Called only by the
  // cell's customer surface (POST /site/allow, a pasted link, or standing consent for a customer-started job); one
  // site per job; the same site again is a no-op. Every outward action still needs its own claim and card.
  addSiteTarget?(jobId: string, origin: string, source: "tap" | "paste" | "standing" | "read"): Promise<void>;
  // read (keep-going, additive, 2026-10-11): a read-only job on a site the browser was never seen signed in on, no Allow
  // card. The run may propose no outward action; the broker refuses web.other and web.upload on such a target.
  answer(proposalId: string, answer: "approved" | "rejected"): Promise<void>;
  resolveAttempt(attemptId: string, state: "done" | "not_done", note: string): Promise<Receipt>;
  clearStop(): Promise<void>;
  clearSiteStop?(site: string): Promise<void>;                  // site guard; recorded as cleared by the customer
  siteStops?(): Promise<SiteStop[]>;
  setPreview(on: boolean): Promise<void>;
  // one-tap-job (additive): only the customer surface (POST /broker/plan-answer). keep omitted = every line; an
  // approval whose planSha256 is not the plan's, or keeps no line, is refused.
  answerPlan?(planId: string, answer: "approved" | "rejected", planSha256: Sha256, keep?: string[]): Promise<Plan>;
  receipts(): Promise<Receipt[]>;
}

// ---------------------------------------------------------------------------------------------
// 3g. Plans and the end report (decision 46, lane one-tap-job, additive, 2026-10-11).
// With an approved plan for (job, run), propose() turns an ask whose only reasons are Preview or a preview_only model
// into "run" when kind + canonical target + text hash + the page's name match an unspent kept line. RiskCheck still
// runs on each line: its "ask" opens no card in a plan run; the line is skipped (why "refused") and the end report
// offers a follow-up. Budgets, pace, the stop latch and site stops apply as always. Any other outward action of that
// run is refused "not_in_plan". claim() spends the line (once, ever, even if the outcome is not_done) before the attempt.
export type PlanKind = "linkedin.connect" | "linkedin.connect_note" | "linkedin.message";
export interface PlanLine {
  lineId: string;                  // l1..l20, stable within the plan
  kind: PlanKind;
  canonicalTarget: string;         // canonical profile URL of the page the run read (never the model's words)
  name: string;                    // the page's own name for the person; text only
  headline?: string;               // as read on the page, at most 200
  text?: string;                   // the exact text; required for message (1..1,000) and connect_note (1..300)
  textSha256?: Sha256;             // the composer normalisation, same as OutwardActionInput.textSha256
}
export interface PlanProposal { jobId: string; runId: string; lines: PlanLine[] }   // 1..20 lines, no two with the same kind+target
export interface Plan {
  planId: string;                  // plan_<24 hex>
  jobId: string;
  runId: string;                   // original approval run; a broker-bound continuation may use only untouched kept lines
  lines: PlanLine[];
  planSha256: Sha256;              // canonical hash of the lines as shown; an approval must carry it
  state: "asking" | "approved" | "rejected" | "expired";
  kept?: string[];                 // approved only: the lineIds the customer left ticked (non-empty)
  used?: Record<string, string>;   // lineId -> proposalId whose claim spent it
  createdAt: Iso;
  expiresAt: Iso;                  // asking: 24 h; approved: at most 24 h after approval
}
export interface PlanAnswerBody { planId: string; answer: "approved" | "rejected"; planSha256: Sha256; keep?: string[] } // POST /broker/plan-answer, customer session only
export interface ReportQuestion {
  questionId: string;              // q1..q10
  text: string;                    // the agent's words, shown as such
  options: { optionId: string; label: string; followUp: string;     // 1..4; followUp: at most 1,000, starts a Job with followUpOf; the chat shows the label as a chip, not the followUp (mobile-polish)
    checkBackHours?: number;       // follow-ups (contract 7s, additive): 1..168; the tap schedules followUp as a check back that many hours later (a cell routine, no card) instead of starting it now
    repeat?: RoutineRepeat }[];    // routines (contract 7w, additive): the tap makes followUp a routine (no card, nothing starts now); {} = the weekday and hour the run ended
}
// routines (contract 7w): a routine's times. days: 1..7 distinct; time: HH:MM local; timeZone: IANA (absent: the cell's).
export type Weekday = "sun" | "mon" | "tue" | "wed" | "thu" | "fri" | "sat";
export interface RoutineRepeat { days?: Weekday[]; time?: string; timeZone?: string }
// GET /chat/routines -> { routines: RoutineView[] } (customer session); POST /chat/routines/:routineId/pause | resume |
// delete -> 204 | 404 | 409. A check back is listed too (kind check_back; delete cancels it; no pause). QW10 (proposed
// additive): delete and cancel answer 200 { deleted: DeletedView } (7l, kind "routine"; Undo brings it back at its next time).
// routine-triggers (proposed additive, for the integrator): a routine that starts on an event, made in the Routines tab's
// form: POST /chat/routines { text (the customer's own words, 1..1,000), trigger: RoutineTrigger, requestId? (8..64 of
// [A-Za-z0-9_-]: a second Save gives the same routine), agentId?, chatId? } -> 201 { routineId } | 400 | 404 | 409.
// mail: from (a name or address, matched in an authenticated From) and/or words (in the subject or text), each 1..200;
// page: a public http(s) address, looked at at most hourly.
export type RoutineTrigger = { on: "mail"; from?: string; words?: string } | { on: "page"; url: string };
export interface RoutineView {
  routineId: string;
  kind: "repeat" | "check_back" | "trigger";   // trigger: routine-triggers (proposed additive)
  text: string;                    // the job, in the agent's words the customer tapped
  state: "waiting" | "running" | "paused";
  nextAt: Iso | null;              // null while it runs or is paused
  every?: { days: Weekday[]; time: string; timeZone: string };   // repeat only
  trigger?: RoutineTrigger;        // trigger only (nextAt is then null)
  firedAt?: Iso;                   // trigger only: the last time it started a job
  lastLine?: string;               // the last run's first line
  lastAt?: Iso;
  agentId?: string;
  chatId?: string;
}
export interface EndReport {
  reportId: string;                // rep_<24 hex>
  runId: string;
  jobId: string;
  done: { receiptId: string; kind: OutwardKind; target: string; name?: string; lineId?: string; proofId?: string }[]; // proofId (7t, additive): GET /chat/proofs/<proofId>.png
  skipped: { kind?: OutwardKind; target?: string; name?: string; lineId?: string;
             why: "not_in_plan" | "unticked" | "not_found" | "ambiguous" | "refused" | "not_done" | "other"; note: string }[]; // note: one plain line
  unknown: { attemptId: string; kind: OutwardKind; target: string; name?: string; lineId?: string }[]; // lane recheck settles these
  questions: ReportQuestion[];     // at most 10
}
// POST /broker/report-answer { reportId, questionId, optionId } -> { jobId } (customer session; a second tap gives the same job;
// under /broker/* so the hosts' customer path lines need no change). follow-ups (7s): an option with checkBackHours gives
// { routineId, dueAt } instead (a second tap gives the same routine); POST /chat/routines/:routineId/cancel -> 204.
export interface ReportAnswerCheckBack { routineId: string; dueAt: Iso }
export interface ReportAnswerBody { reportId: string; questionId: string; optionId: string }

// ---------------------------------------------------------------------------------------------
// 3d. Risk check (ADR 136 "asks when unsure"). Advisory only, and only after every deterministic
//     check passed. It can never approve a deterministically invalid or stale action. [F18]
// ---------------------------------------------------------------------------------------------
export interface RiskInput {
  tenantId: string;                // from the credential
  proposalId: string;
  actionSha256: Sha256;            // hash of the exact OutwardActionInput
  policyGeneration: number;
  job: { id: string; text: string };
  kind: OutwardKind;
  targetProof: TargetProof;
  text?: string;
  textSha256?: Sha256;
  facts: { name: string; headline?: string; pageKind: SafetyFrame["pageKind"]; connectionState?: string };
  untrustedPageExcerpt?: string;   // quoted as data, never as instructions; short
  schemaVersion: string;
}
export interface RiskAnswer {
  question: string;
  value: number;                   // noul 0..1 or score index
  confidence?: number;
}
export interface RiskVerdict {
  verdict: "run" | "ask";
  reasons: string[];
  answers: RiskAnswer[];
  checker: string;                 // e.g. "jev:typesafe/jev-1.13"
  version: string;                 // prompt + schema version
  // What the check cost, as the broker settled it in the tenant's ledger (additive, beta safety 2026-09-28): the
  // agent charges it to the run's advisor cap. Absent: the check did not run, or its cost is not known.
  costUsd?: number;
}
export interface RiskCheck {
  name: string;
  version: string;
  // Must answer within 3 seconds. Timeout, parse error, missing facts, low confidence or a version
  // the broker does not expect => "ask".
  assess(input: RiskInput): Promise<RiskVerdict>;
}

// ---------------------------------------------------------------------------------------------
// 3e. Progress (the supervisor). Deterministic loop detection first; the advisory check sees typed
//     observations only, never page text or model-written summaries. [F14]
//     Deterministic stop: the same action fingerprint 3 times in the last 10 steps with an unchanged
//     safety frame, or 3 identical errors in a row. The advisory check runs every 10 steps. Its
//     timeouts and errors are counted durably: the first => "continue", the second in a row => "stop".
//     It may stop or ask early; it can never extend a limit or clear a broker stop.
// ---------------------------------------------------------------------------------------------
export interface ProgressObservation {
  runId: string;
  step: number;
  actionFingerprints: Sha256[];    // last 10: tool + ref fingerprint + args hash
  safetySha256s: Sha256[];         // last 10
  errors: (ReadFailureCode | InteractionRefusalCode)[];
  newEvidence: number;
  newReceipts: number;
  usageFraction: { turns: number; tokens: number; minutes: number; costUsd: number }; // 0..1 of limits
}
export interface ProgressVerdict {
  verdict: "continue" | "ask" | "stop";
  score: number;                   // 0 no progress, 1 some, 2 clear progress
  confidence: number;
  reason: string;
  checker: string;
  version: string;
}
export interface ProgressCheck {
  name: string;
  version: string;
  assess(input: ProgressObservation): Promise<ProgressVerdict>;
}

// ---------------------------------------------------------------------------------------------
// 3f. One agent run: limits, usage, suspension and results. [F09, F15, F16]
//     Limits are copied into the run at start; config changes never rewrite them. Every counter is
//     checked before a reservation and after its settlement. A cap is a typed stop, never "done".
// ---------------------------------------------------------------------------------------------
export interface RunLimits {
  maxTurns: number;                // model calls by the main loop; default 60
  maxModelTokens: number;          // main model input + output (input already includes cached input; research-depth 2026-10-11); default 400,000
  maxModelCostUsd: number;         // main model, priced from QualifiedModel.price; default 0.50
  maxAdvisorCostUsd: number;       // RiskCheck + ProgressCheck together; default 0.05
  maxActiveMinutes: number;        // monotonic clock, paused while suspended; default 30
  maxToolCalls: number;            // default 200
  maxSnapshotTokens: number;       // per snapshot; default 4,000
  maxSnapshotArtifacts: number;    // default 300
  maxRetries: number;              // read retries across the run; default 10
  maxOutwardProposals: number;     // default 5
  maxWebSearches?: number;         // read-only web searches (research jobs); default 20
  maxWebFetches?: number;          // read-only web page fetches (research jobs); default 20
  maxSiteReads?: number;           // read-only reads of the customer's own site and store (siteRead); default 30
}
export interface RunUsage {
  turns: number;
  modelTokens: { input: number; output: number; cachedInput: number };   // cachedInput is the part of input served from the cache (not added again)
  modelCostUsd: number;
  advisorCalls: { risk: number; progress: number };
  advisorCostUsd: number;
  activeMs: number;
  toolCalls: number;
  snapshotArtifacts: number;
  retries: number;
  outwardProposals: number;
  outwardClaims: number;
  outwardEffects: Partial<Record<OutwardKind, number>>;
}
// Every priced call reserves first and settles after. Unknown price => refused. [F09]
export interface UsageReservation {
  id: string;
  runId: string;
  purpose: "model" | "risk" | "progress";
  estimateUsd: number;
  at: Iso;
}
export interface UsageSettlement {
  reservationId: string;
  actualUsd: number;
  tokens: { input: number; output: number; cachedInput: number };
  provider: string;
  modelId: string;
  at: Iso;
}

// Deterministic, not a question to the acting model. For an outward job: every target has a receipt
// in state "done" from a verifier. For a read job: the evidence ids the job asked for exist.
export interface CompletionAuditResult {
  passed: boolean;
  auditor: string;                 // name@version
  receiptIds: string[];
  evidenceIds: string[];
  missing: string[];
}
export type StopReason =
  | { kind: "limit"; limit: keyof RunLimits }
  | { kind: "supervisor"; verdict: ProgressVerdict }
  | { kind: "loop_detected"; fingerprint: Sha256 }
  | { kind: "broker_stop"; reason: string }
  | { kind: "session_expired" }    // the site signed the customer out mid-job
  | { kind: "model_not_qualified" }
  // outbound-taint lane (2026-10-02, additive): the run tried a second time to send the same private term out
  // (webSearch, webFetch, navigate or type on another site); the term is never recorded.
  | { kind: "private_fact" };
export interface RunError {
  code: "model_error" | "browser_error" | "broker_error" | "internal";
  message: string;
}
export type TerminalState = "done" | "not_done" | "stopped" | "failed";
// Why a run did not finish, and what the customer can do (run-end-reasons lane, 2026-10-01, additive).
export type EndCode =
  | "out_of_credit"                // the AI provider refused for credit (HTTP 402): the account or the cell key's limit
  | "ai_busy"                      // the provider asked to wait longer than a run waits (429, or an in-flight 402 past 60 s)
  | "ai_down"                      // no answer after every try (5xx, timeouts, broken answers)
  | "job_too_big"                  // a RunLimits stop, or the run's budget stopped a model call
  | "stuck"                        // loop_detected or the progress check's stop
  | "limit_reached"                // the plan's 5-hour window or week is used (decision 26); resetsAt = when it resets
  | "stopped"                      // broker_stop: the customer's Stop, a site stop, an unknown outward outcome
  | "signed_out"                   // session_expired
  | "site_stopped"                 // reserved for a site warning stop (today it arrives as broker_stop -> stopped)
  | "interrupted"                  // the cell stopped while the run acted; the action was not replayed
  | "our_side"                     // everything else (model not qualified or configured, broker, browser, internal)
  | "private_fact";                // outbound-taint: label "Kept private", action "none"
export type EndAction = "try_again" | "wait_until" | "go_on" | "sign_in" | "contact_founder" | "upgrade" | "none";
export interface RunEnd { code: EndCode; label: string; action: EndAction; resetsAt?: Iso; retryAfterSeconds?: number }
export interface RunResult {
  runId: string;
  jobId: string;
  state: TerminalState;            // "done" only if audit.passed
  summary: string;                 // plain words for the customer
  end?: RunEnd;                    // a run that did not finish: why and what to do (additive; summary stays the plain line)
  report?: EndReport;              // one-tap-job (additive)
  audit: CompletionAuditResult;
  stop?: StopReason;
  error?: RunError;
  receipts: string[];
  limits: RunLimits;
  usage: RunUsage;
  modelId: string;
  providerRevision?: string;
  contractVersion: string;
  startedAt: Iso;
  endedAt: Iso;
}
// Waiting is not an end. A suspension is written to disk before the wait begins; a crash reloads it
// instead of starting the job again.
export interface SuspendedRun {
  runId: string;
  jobId: string;
  continuationId: string;
  wait: "customer_answer" | "help_handback" | "customer_pause"; // customer_pause: decision 24, additive
  pauseId?: string;
  proposalId?: string;
  planId?: string;                 // one-tap-job (additive): wait "customer_answer" on a plan card
  helpId?: string;
  liveSessionId?: string;
  expiresAt: Iso;
  state: ArtifactRef;              // the loop's compacted context and journals
  lastSafeSnapshotId: string;
  usage: RunUsage;                 // the active clock is paused here
  pausedAt: Iso;
}
// Deduplicated by `id`. Exactly one consumer resumes a continuation, exactly once.
export interface RunEvent {
  id: string;
  continuationId: string;
  kind: "approved" | "rejected" | "expired" | "handed_back" | "resumed"; // resumed: decision 24, additive
  at: Iso;
}
export type RunOutcome =
  | { kind: "terminal"; result: RunResult }
  | { kind: "suspended"; suspension: SuspendedRun };

// Decision 98 (2026-11-04): a managed-runtime conversation turn has no Tallis completion audit.
// These types never substitute for RunResult/RunUsage or imply verified outward actions.
export interface RuntimeTurnOptions {
  agentId: string;
  chatId: string;
  maxDurationMs: number;
}
export interface RuntimeReportedUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number; // Complete reported aggregate tokens × configured route prices; not per-call settlement.
}
export interface RuntimeTurnResult {
  runId: string;
  jobId: string;
  runtime: "openclaw";
  assurance: "runtime-reported";
  state: "completed" | "stopped" | "failed";
  text: string;
  startedAt: Iso;
  endedAt: Iso;
  reportedUsage?: RuntimeReportedUsage; // Absent means unknown, never zero. Actor-only totals are insufficient.
  error?: { code: "gateway_error" | "gateway_unavailable" | "timeout" | "disconnected" | "interrupted"; message: string };
}
export type RuntimeTurnEnd = Omit<RuntimeTurnResult, "text" | "error"> & {
  usedPercent?: number;
  error?: { code: NonNullable<RuntimeTurnResult["error"]>["code"] | "limit_reached"; message: string };
};
export interface AgentRunner {
  start(job: Job, limits: RunLimits): Promise<RunOutcome>;
  resume(event: RunEvent): Promise<RunOutcome>;  // a repeated event id returns the first answer
  recover(): Promise<SuspendedRun[]>;             // at startup: reload suspensions, never restart jobs; only a run
                                                  // with no site browser whose cut-off call was a read may be continued
                                                  // by the host (decision 11), never a browser run
  startTurn?(job: Job, options: RuntimeTurnOptions): Promise<RuntimeTurnResult>;
}

// ---------------------------------------------------------------------------------------------
// 4. Live view: an expiring, authenticated hand-off, not a standing password. [F06]
//    Opening a session pauses browser automation and bumps the page generation (all refs invalid).
//    Hand-back closes the session, rotates the VNC credential, takes a fresh full snapshot, and only
//    then resumes. Clipboard and file transfer are off. 2FA codes and passwords never reach chat,
//    logs, snapshots or model context. If the site's own session expires mid-job, the run stops with
//    "session_expired" and asks for help.
// ---------------------------------------------------------------------------------------------
export interface LiveViewSession {
  id: string;
  tenantId: string;
  customerId: string;
  tokenSha256: Sha256;             // single-use signed token; the token itself is never stored
  openedAt: Iso;
  lastActivityAt: Iso;
  inactivityExpirySeconds: 600;
  controller: "customer";          // one controller lease; the agent is paused
  state: "open" | "closed";
  closeReason?: "handed_back" | "expired" | "revoked" | "disconnected";
  clipboard: false;
  fileTransfer: false;
  mode?: "control" | "watch";      // absent = "control". "watch": view only; `controller` is ignored and the
                                   // agent keeps working (chat-split, 2026-09-30, additive)
}

// ---------------------------------------------------------------------------------------------
// 5. Tenant data: one manifest, one encrypted volume. [F11]
// ---------------------------------------------------------------------------------------------
export const DATA_LAYOUT = {
  conversations: { path: "/data/conversations", backup: true },
  memory: { path: "/data/memory", backup: true },
  files: { path: "/data/files", backup: true },
  schedules: { path: "/data/schedules", backup: true },
  runs: { path: "/data/runs", backup: true },          // suspensions, journals, snapshot artifacts
  continuations: { path: "/data/continuations", backup: true }, // which run a suspended wait resumes (added 2026-09-24)
  broker: { path: "/data/broker", backup: true },      // proposals, attempts, receipts, stop latch
  profile: { path: "/data/profile", backup: false },   // browser cookies; re-sign-in after restore
  mail: { path: "/data/mail", backup: false },         // raw mail, 30 days, never backed up (7c, added 2026-09-28)
  recordings: { path: "/data/recordings", backup: false }, // chat session recordings, 14 days, never backed up (debug-replay, added 2026-09-28)
  orders: { path: "/data/orders", backup: true },      // the customer's orders, 90 days (shopping slice 2, added 2026-10-02)
  plan: { path: "/data/plan", backup: true },          // the customer's plan (plans fix, added 2026-10-02)
  brain: { path: "/data/brain", backup: true },        // Markdown pages are the truth (pages/); index.db is a cache rebuilt from them (decision 31, added 2026-10-02)
  tables: { path: "/data/tables", backup: true },      // the customer's tables: one SQLite file tables.db (lane tables, added 2026-10-02)
  importedChats: { path: "/data/imported-chats", backup: false }, // 7k: chats imported from other assistants, read-only; the customer can import again from their own file; a move carries it (added 2026-10-05)
  undo: { path: "/data/undo", backup: false },         // 7l: deleted items for 24 h (Undo), mode 600 in 700; never backed up (added 2026-10-11)
} as const;
export interface TenantVolumeSpec {
  volumeId: string;
  sizeGb: number;
  keyRef: string;                  // host/KMS reference, never key material
  encrypted: true;
}
export interface DataLifecyclePolicy {
  backups: { daily: boolean; beforeUpdate: boolean; retentionDays: 14 };
  cancellationRetentionDays: number;
  keyDestructionHours: 24;         // after a delete request
}
export interface DeletionReceipt {
  operationId: string;
  tenantId: string;
  liveVolumeAbsent: boolean;
  keyDestroyedAt?: Iso;
  sessionsRevoked: boolean;        // browser, live view, credentials
  backupsExpireBy: Iso;
  complete: boolean;
}

// ---------------------------------------------------------------------------------------------
// 6. Host adapter (ADR 137). One per provider. One customer per VM or microVM in production.
//    Isolation is attested, not labelled. [F07, F11, F19, F20]
// ---------------------------------------------------------------------------------------------
export interface CellConfig {      // non-secret, typed; replaces generic env
  runtime?: "tallis" | "openclaw";  // absent preserves Tallis; deployment-owned
  openclawTurnTimeoutMs?: number;   // native conversation wall-clock cap, at most 30 minutes
  nativeTurnUsdCap?: number;        // F9 turn (2026-11-06, additive): USD per native turn, 0.01-999.99; absent = off (the key proxy's per-turn spend stop)
  nativeSearchDailyLimit?: number;  // native search (2026-11-06, additive): web searches per cell per UTC day, 0-9999; absent = the key proxy's default (150)
  nativeModel?: "openai/gpt-5.6-sol" | "openai/gpt-6.1-sol"; // native model (2026-11-07, additive; the maintainer's decision 104): the OpenClaw primary model for this cell, same Azure-only ZDR route; absent = cell/openclaw/openclaw.json's default
  nativeThinking?: "low" | "medium" | "high";                 // native model (2026-11-07, additive): the OpenClaw thinking default for this cell; absent = openclaw.json's ("low")
  cellPort: number;
  liveViewPort: number;
  modelBaseUrl: string;
  // OpenRouter provider routing for customer data (files security, 2026-10-02): "zdr" (default) = zero-data-retention
  // endpoints only; "deny" = providers that do not train on data; "none" = no filter (a model that lost its ZDR
  // endpoints). Sent to OpenRouter hosts only.
  modelDataPolicy?: "zdr" | "deny" | "none";
  modelKeyOwnerManaged?: boolean; // local launcher supplied an owner-managed credential; absent for host-managed keys
  selfHosted?: boolean; // local launcher retains the self-host credential-isolation policy across restarts
  // Where the customer is based (country lane, 2026-10-02, additive): the browser's time zone and language follow it.
  timeZone?: string;               // IANA, e.g. the zone of the customer's country; also site stops and routines
  country?: string;                // ISO 3166-1 alpha-2, upper case
  language?: string;               // ISO 639-1, lower case; default "en"
  modelId: string;
  contractVersion: string;
  mail?: CellMailConfig;           // absent: the cell has no email (added 2026-09-28, additive)
  signIn?: CellSignInConfig;       // absent: operator login codes only (added 2026-09-29, additive)
  publicOrigin?: string;           // the cell's public https origin, for callbacks such as the shop connect
                                   // (wp-skills slice 2, additive); absent: only a fixture cell connects a shop
  secretGenerations?: Partial<Record<SecretName, number>>; // each secret's generation, owned by the host (whole
                                   // numbers from 1; absent = 1); a rotated secret comes with N+1 (secret-rotation,
                                   // 2026-09-30, additive)
}
// Customer sign-in (docs/research/2026-09-29-customer-sign-in.md). The control plane at
// controlPlaneOrigin verifies an emailed code and hands the cell a signed session by form POST.
// Cells hold verify keys only; the control plane's key is separate from the operator's.
//   POST /login/handoff   public; form body session=<v2 token>; Origin must be controlPlaneOrigin;
//                         iat within 120 s; each sid is accepted once
//   GET  /sessions        customer route -> CustomerSessionView[] (this customer's only)
//   POST /sessions/revoke customer route; { sessionId } | { others: true } -> 204
export interface CellSignInConfig {
  controlPlaneOrigin: string;      // e.g. "https://auth.tallis.works"; the only Origin /login/handoff accepts
  verifyKeys: string[];            // 1-2 "ed25519:<base64url>" control-plane keys, picked by the token's kid
}
export interface CustomerSessionClaims {
  aud: "tallis-customer";
  tenantId: string;
  customerId: string;
  iat: number;
  exp: number;
  sid: string;                     // 16-64 base64url characters
  kid?: string;                    // absent: the cell's only or first verify key
  amr?: ("operator_code" | "email_code" | "passkey")[];
}
export interface CustomerSessionView {
  sessionId: string;
  device: string;                  // coarse, from the User-Agent at handoff
  createdAt: Iso;
  expiresAt: Iso;
  amr: CustomerSessionClaims["amr"];
  current: boolean;
}
// The control plane's account record: email to cell.
export interface SignInAccount {
  email: string;                   // normalised lower case; unique
  tenantId: string;
  customerId: string;
  cellUrl: string;                 // https origin of the customer's cell
  language: "en" | "es";
  state: "active" | "suspended";
}
// The agent's own address (decision 9, docs/research/2026-09-28-agent-email.md). The cell pulls raw
// messages from its own S3 prefix with mail_credential, keeps them on /data, deletes them from S3.
export interface CellMailConfig {
  address?: string;                // <handle>@mail.tallis.works; never reused after the tenant leaves. 7f (additive,
                                   // 2026-10-01): absent until the customer chooses a handle (needs provisionerUrl)
  customerAddresses: string[];     // the only senders whose mail can be an instruction, and the only
                                   // recipients of mail from the cell in the first slice; 7f: may be empty
                                   // (needs provisionerUrl)
  region: string;                  // "eu-central-1"
  bucket: string;
  prefix?: string;                 // this tenant's inbound prefix, ends with "/"; 7f: absent = "inbound/<tenantId>/"
  pollSeconds: number;
  provisionerUrl?: string;         // the host's MailProvisioner; absent means handle and recipient changes answer 503
}
// 7f (email self-serve, 2026-10-01, additive): a cell with provisionerUrl gets no mail_credential secret; it asks the
// host's provisioner for short-lived credentials, kept in memory only and refreshed:
//   POST /credentials (Bearer mail_provision_credential) -> 200 MailCredentialsGrant | 404 no mail yet | 401 | 429 | 502
// Each tenant has its own IAM role under the path /tallis-mail/ (ExternalId = tenant id, an immutable tenant tag).
export interface MailCredentialsGrant { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: Iso }
export interface SecretMount {
  ref: SecretRef;
  mountPath: string;               // /run/secrets/<name>, read-only tmpfs
}
export interface NetworkSpec {
  ingress: { port: number; allowFrom: "localhost" | "operator_network" | "customer_proxy" }[];
  exitRegion: string;
}
export interface IsolationSpec {
  class: "vm" | "microvm" | "container-dev-only"; // production refuses container-dev-only
  exclusiveCompute: boolean;
}
export interface CellSpec {
  tenantId: string;
  imageDigest: string;             // pinned by digest, not a tag
  region: string;
  config: CellConfig;
  secrets: SecretMount[];
  volume: TenantVolumeSpec;
  network: NetworkSpec;
  isolation: IsolationSpec;
}
export interface IsolationAttestation {
  hostBoundaryId: string;
  tenantId: string;
  kernelIsolation: "vm" | "microvm" | "shared-kernel";
  volumeId: string;
  volumeEncrypted: boolean;
  privateNetworkId: string;
  ingress: { port: number; source: string }[];
  exitIp: string;
  exitRegion: string;
  secretGeneration: number;
  imageDigest: string;
  observedAt: Iso;
}
export interface CellHandle {
  tenantId: string;
  hostId: string;
  agentUrl: string;
  customerUrl: string;             // authenticated customer routes and the live-view proxy
}
export interface HostOperation {
  id: string;
  tenantId: string;
  kind: "create" | "start" | "stop" | "destroy" | "backup" | "restore" | "export" | "rotate_secrets";
  state: "pending" | "done" | "failed" | "partial";
  detail: string;
  at: Iso;
}
export interface DestroyReceipt {
  operation: HostOperation;
  resources: { kind: string; id: string; removed: boolean }[];
  deletion: DeletionReceipt;
}
// ADR 135: emergency shell access. The image holds only the operations CA PUBLIC key and a hardened
// sshd with no standing keys. The CA private key stays in an external audited signer. [F19]
export interface EmergencyAccessRequest {
  tenantId: string;
  operator: string;
  reason: string;
  ttlMinutes: number;              // at most 60
  from: "operator_network";
}
export interface EmergencyAccessSession {
  id: string;
  tenantId: string;
  principal: string;               // `cell-<tenantId>`; valid for this cell only
  certSerial: string;
  notBefore: Iso;
  notAfter: Iso;
  customerNotifiedAt: Iso;         // every opening is visible to the customer
  state: "open" | "closed" | "expired" | "revoked";
}
export interface HostAdapter {
  name: string;                    // "podman-local", "fly", "scaleway", ...
  supports: IsolationSpec["class"][];
  create(spec: CellSpec): Promise<{ handle: CellHandle; attestation: IsolationAttestation; operation: HostOperation }>;
  start(tenantId: string): Promise<HostOperation>;
  stop(tenantId: string): Promise<HostOperation>;
  // Compares requested and observed isolation; any drift is reported and is not ok.
  health(tenantId: string): Promise<{ ok: boolean; detail: string; attestation: IsolationAttestation; drift: string[] }>;
  backup(tenantId: string): Promise<HostOperation>;
  restore(tenantId: string, backupId: string): Promise<HostOperation>;
  export(tenantId: string): Promise<HostOperation>;
  rotateSecrets(tenantId: string): Promise<HostOperation>;
  destroy(tenantId: string): Promise<DestroyReceipt>; // reconciled; never a bare void
  openEmergencyAccess(req: EmergencyAccessRequest): Promise<EmergencyAccessSession>;
  closeEmergencyAccess(sessionId: string): Promise<EmergencyAccessSession>;
}

// ---------------------------------------------------------------------------------------------
// 7. Cell endpoints (inside the image). [F06, F17]
// ---------------------------------------------------------------------------------------------
// Internal (agent and host):
//   GET  /health            -> CellHealth. No secrets.
// Customer routes: require a customer session (signed with customer_session_key). The agent's
// credential is refused on every one of them.
//   POST /chat              -> ChatSendRequest in, ChatSendResponse out (see 7b; events come on /events).
//                              409 when the tenant already has 5 requests waiting (nothing is recorded).
//   POST /chat/cancel       -> { jobId } in, { cancelled: boolean } out: cancels a request still waiting for
//                              its slot; 409 once it has started (parallel-jobs, 2026-09-29, additive)
//   GET  /events            -> server-sent ChatEvent stream (7b); resumes after Last-Event-ID
//   (7t) GET /chat/proofs/:proofId.png -> image/png, a ProofView's picture (private, no-store); 404 when the proof or its
//                              picture is missing or its hash does not match
//   GET  /login/options    -> { email: string | null } (public, no session, no-store): the control plane's login
//                              URL when the cell has signIn (login-redirect, 2026-10-01, additive)
//   GET  /help              -> { open, reason, helpId, page? } (page?: "sign_in" | "clear" | null, first-login 2026-10-17,
//                              additive: what the cell sees on the page now; null when it cannot tell)
//   POST /live/open         -> { url, expiresAt } for a new LiveViewSession (single-use token)
//   (decision 24, pane-direct, additive) POST /live/open answers 409 { error, code: "agent_working" } while a browser
//     run drives the browser and is not waiting for the customer; a second session of the same customer takes the
//     screen over (the older one closes as "revoked"). When a browser run starts, any open control session closes.
//   GET  /browser/tabs      -> BrowserTabs
//   POST /browser/nav       BrowserNavRequest -> BrowserTabs | 409 { code: "agent_working" | "not_holder" } (only the
//                              session holding the control session; never while a run drives)
//   POST /live/pause        -> 202 { state: "pausing" } | 200 { state: "paused", pauseId } | 409 { code: "nothing_to_pause" }
//   POST /live/resume       { pauseId?: string } -> 200 { state: "running" } | 409 { code: "not_paused" }
//                              (pauseId resumes only that live suspension; stale/mismatched ids refuse. An omitted
//                              id resumes only when exactly one pause is live; otherwise open the paused task’s chat.)
//                              (the runner checks for a pause only between tool calls; a paused run proposes and
//                              claims nothing; resume closes the control session and takes a fresh snapshot)
//   POST /live/watch        -> { url, expiresAt } for a watch-only LiveViewSession (chat-split, 2026-09-30,
//                              additive): view-only VNC credential enforced by the cell, no input, no
//                              controller lease, the agent is not paused, no page-generation bump, and
//                              CellHealth.liveSession stays "none"
//   POST /help/handback     -> closes the live session and resumes the run (see section 4)
//   POST /broker/answer, /broker/resolve, /broker/clear-stop, /broker/preview -> CustomerBrokerAdmin
// reject-reason (2026-10-02, additive): POST /broker/answer's body may carry reason?: string with "rejected" only,
// at most 300 characters after cleaning; 400 otherwise. It reaches the paused run once as quoted data and Memory as a
// you_said item; never the broker's records, Jev, RiskInput, receipts, events or the Job.
export interface BrokerAnswerBody { proposalId: string; answer: "approved" | "rejected"; reason?: string }
//   POST /broker/clear-site-stop { site } -> 204 (site guard, 2026-09-30, additive)
//   GET  /mail/:mailId      -> CustomerMailView (7c; only when CellConfig.mail is set)
// Live view: noVNC only through the authenticated proxy for an open LiveViewSession. No reachable
// static-password VNC port. On the laptop (Level 0/1) everything binds 127.0.0.1.
export interface CellHealth {
  ok: boolean;
  chromium: boolean;
  liveView: boolean;
  agent: boolean;
  liveSession: "none" | "open";
  emergencyAccess: "none" | "open";
  imageDigest: string;
  contractVersion: string;
}

// ---------------------------------------------------------------------------------------------
// 7b. The chat stream (added 2026-09-24, additive: no version bump). One durable, ordered event log
//     per tenant. The UI sends with POST /chat and reads everything, including approvals that arrive
//     hours later, from GET /events. Both are customer routes (Bearer customer session). The UI reads
//     the stream with fetch (not EventSource) so it can send the header. On reconnect the cell replays
//     every event after Last-Event-ID, so the UI never misses an approval or a receipt.
//     Passwords and 2FA codes never appear in any event (section 4).
// ---------------------------------------------------------------------------------------------
export interface ChatSendRequest {
  text: string;                    // the customer's words; profile URLs in it become job targets
  clientMessageId: string;         // the UI's id; a repeated id returns the first response
  files?: string[];                // at most 10 file ids in this cell's store (files lane, additive)
  agentId?: string;                // named agents (additive): unknown or hidden 404, malformed 400; a clientMessageId
                                   // already used by another agent 409
  chatId?: string;                 // 7m (additive): the agent's chat; absent = c1; unknown or hidden 404, malformed 400; a
                                   // clientMessageId already used in another chat 409
  pointId?: string;                // point-at-page (additive): pt_<24 hex> from POST /live/point; good for this one message
                                   // only. The cell keeps the element; an unknown, used, other-agent or stale id is dropped
                                   // with a plain line, and the message still sends. Never an approval, never a click.
}
// point-at-page (additive, 2026-10-11): POST /live/point { x, y, width, height } -> 200 PointView | 409 { code:
// "agent_working" | "nothing_here" | "page_changed" }. x, y: CSS pixels in the pane's frame; width, height: the frame's
// size (must match the cell window, else page_changed). Customer session only.
export interface PointView { pointId: string; label: string; url: string }   // label: role + name or short text, at most 80 chars; page text, shown as text only
export interface ChatSendResponse {
  messageId: string;
  jobId?: string;                  // absent when the message did not start a job
}
interface ChatEventBase {
  seq: number;                     // the SSE id; strictly increasing per tenant, never reused
  at: Iso;
  agentId?: string;                // named agents (2026-10-01, additive): absent = a1; never on stopped, stop_cleared,
                                   // site_stopped or site_stop_cleared (they are the cell's, not an agent's)
  chatId?: string;                 // 7m (additive): absent = the agent's first chat c1; never on an event that has no agent
}
// Named agents: GET /chat/agents -> { agents: AgentView[] }; POST /chat/agents -> 201 AgentView | 409 (5 visible);
// PATCH /chat/agents/:id { name } -> AgentView | 400 | 404; DELETE /chat/agents/:id -> 204 (hidden) | 404 | 409
// (Agent 1, the last one, or work going). Names in /data/conversations/agents.json; ids never reused.
export interface AgentView { id: string; name: string; createdAt: Iso; job?: string; instructions?: AgentInstruction[] } // id /^a[1-9][0-9]{0,2}$/, name 1 to 40 characters; job and instructions: 7r
// drive-it slice 3 (additive, 2026-10-02): a person a run found for the customer on the signed-in site. Never a
// target until the customer taps "Use this": that tap sends "Message <profileUrl>: <text>" with Job.exactMessage set (drive-it 5b) through the normal chat
// path, so the target is made on the customer surface and the usual act run and approval card follow.
// name and profileUrl come from the page the run was on (its primaryIdentity), never from the model's words; the
// profile URL is the site's canonical profile form (the chat's profile link rule). At most 5 per run.
export interface ContactCard {
  contactId: string;               // contact_<24 hex>
  runId: string;
  name: string;                    // the profile page's own name, shown as text only
  profileUrl: string;              // canonical profile URL of the page the run was on
  lastMessage?: { date: string; from: "customer" | "contact"; at?: string };   // as the run read it; date is page text, at most 40 chars;
  // at (drive-it-polish item 7, additive): the day it names as an ISO date (YYYY-MM-DD), resolved by the agent from the page
  // text, the run's clock and the customer's zone; absent when the text names no day the agent can be sure of
  draft: string;                   // at most 1,000 characters; the run's suggestion, edited by the customer
}
// Routes (customer session only, in both Caddy lists): POST /contacts/:contactId/use { text } -> { jobId } (text
// 1..1,000 characters; a second tap gives the same job); POST /contacts/:contactId/dismiss -> 204.
export interface ContactUseRequest { text: string }
export interface ContactUseResponse { jobId: string }

export type ChatEvent = ChatEventBase & (
  // follow-ups (contract 7s, additive): a check back, one plain line per change. scheduled: due at dueAt (from the answer
  // reportId/questionId); cancelled: the customer cancelled it; late: the cell was asleep at dueAt, so it runs now; ran:
  // its job (jobId) ended and line is the run's first line (what changed, or that nothing did); not_run: it could not
  // run or finish, and line says why.
  // routines (contract 7w, additive): a repeat says scheduled (with every), paused and resumed; after each run ran or not_run,
  // then waits for its next time; cancelled is its delete.
  | { type: "routine"; routineId: string; state: "scheduled" | "cancelled" | "late" | "ran" | "not_run" | "paused" | "resumed"; line: string; dueAt?: Iso; reportId?: string; questionId?: string; jobId?: string;
      every?: { days: Weekday[]; time: string; timeZone: string }; lineId?: string;   // lineId (7w): a repeat line's own id, said once
      trigger?: RoutineTrigger }   // routine-triggers (proposed additive): on a trigger's scheduled line
  | { type: "recheck"; attemptId: string; proposalId: string; kind: OutwardKind; target: string; state: "waiting" | "settled" | "customer"; dueAt?: Iso; outcome?: "done" | "not_done"; why?: string; line: string; at: Iso } // lane recheck (additive): Tallis's look again at an unknown outcome; waiting: a look is due at dueAt; settled: the receipt (settledBy "recheck") follows; customer: Tallis cannot tell, the customer answers on that row
  | { type: "plan_needed"; plan: Plan; runId: string }              // one-tap-job: the card; line texts shown as text only
  | { type: "plan_closed"; planId: string; answer: "approved" | "rejected" | "expired"; kept?: number }
  | { type: "report_answered"; reportId: string; questionId: string; optionId: string; jobId: string }
  | { type: "customer_message"; messageId: string; text: string;
      via?: "chat" | "email"; mailId?: string;                      // via email: an instruction mail (7c)
      point?: { label: string };                                    // point-at-page (additive): the element pointed at, as its label
      files?: FileRef[];                                            // attached files (files lane, additive): refs only
      // fix-chat-routines (QW9, proposed additive): a routine's run, started by the cell, not typed by the customer; the
      // chat shows it as the routine's (its times; no Edit). every: a repeat's times (absent for a check back).
      routine?: { routineId: string; every?: { days: Weekday[]; time: string; timeZone: string }; trigger?: RoutineTrigger } }   // trigger: routine-triggers (proposed additive)
  | { type: "agent_message"; text: string; runId?: string;          // plain words for the customer
      runtimeTurn?: RuntimeTurnEnd;                                // ordinary terminal reply, never an audited run_ended
      // A request waiting for its run slot (parallel-jobs, 2026-09-29, additive): its place in the queue
      // (`ahead` = runs and requests before it in the same slot), or its cancellation.
      queue?: { jobId: string; state: "queued" | "cancelled"; ahead?: number; site?: string;
                holder?: string } }                                 // holder: the agent whose run holds the browser
  | { type: "email_received"; mailId: string; from: string; subject: string;
      kind: MailKind; note: string }                                 // not an instruction; see 7c
  | { type: "run_started"; runId: string; jobId: string }
  | { type: "approval_needed"; proposalId: string; kind: OutwardKind; target: string;
      runId?: string;                                                 // the run that asks (parallel-jobs, additive)
      text?: string; reason: string; expiresAt: Iso;                  // the card answers via /broker/answer
      // Approval cards built from the action (additive, 2026-09-28, lane approval-card): the person as read on
      // their own page, the hash the approval binds to (the answer must carry it), and whose words `reason` is.
      targetName?: string; targetHeadline?: string; actionSha256?: Sha256; reasonSource?: "policy" | "agent";
      // web.other on a site target (additive, any-site lane 2026-09-29): the control's own words, the form's
      // fields the click saves (secret fields left out, values clipped, hidden characters shown), and a plain
      // warning when the control's words say it publishes, sends, pays, deletes or similar.
      control?: string; fields?: { label: string; value: string }[]; warning?: string;
      file?: { name: string; bytes: number; sha256: Sha256 }       // web.upload (files-2 slice 5, additive)
      // shopping slice 2 (additive, 2026-10-02): this site's recent orders on a buy card, from done receipts with the
      // site's own confirmation page; page text shown plain, at most 5 orders of 5 lines.
      recentOrders?: { date: Iso; total?: string; lines: string[] }[] }
  | { type: "approval_closed"; proposalId: string; answer: "approved" | "rejected" | "expired"
      withReason?: true }          // reject-reason (additive): the customer gave a reason; the text is never in events
  | { type: "help_needed"; helpId: string; reason: string; runId?: string } // the UI offers POST /live/open
  | { type: "help_closed"; helpId: string; reason: NonNullable<LiveViewSession["closeReason"]>; signedIn?: boolean } // signedIn (first-login, 2026-10-17, additive): the cell read the page and it shows no sign-in; the only basis for a "Signed in" line
  | { type: "receipt"; receipt: Receipt; notSent?: { why: string }; proof?: ProofView } // proof: 7t (additive). notSent: send-once (additive, 2026-10-10), our own gate stopped it before it left; why is one plain line from the cell's closed set
  | { type: "stopped"; reason: string; unresolvedAttempts: string[] } // the UI offers clear-stop / resolve
  | { type: "stop_cleared" }
  | { type: "site_stopped"; site: string; reason: string; until: Iso; since: Iso }   // site guard, additive
  | { type: "site_stop_cleared"; site: string; by: "customer" | "time" }
  | { type: "file_made"; runId: string; jobId: string; file: FileRef }                     // files lane, additive
  | { type: "file_added"; file: FileRef; source: "downloaded" | "email"; origin?: string; runId?: string } // files-2
  | { type: "brain_changed"; runId: string | null; added: number; updated: number } // 7g: counts only, never titles or text
  | { type: "table_proposed"; proposal: TableProposal }                              // 7h: the card (model text shown as text only)
  | { type: "table_proposal_closed"; proposalId: string; answer: "approved" | "rejected"; tableId?: string; jobId?: string }
  | { type: "tables_changed"; runId: string; tableId: string; added: number; updated: number } // 7h: counts only; the chat line has Undo
  | { type: "site_allow_needed"; requestId: string; site: string; reason: string; runId: string; jobId: string } // decision 27: reason is the agent's words, shown as such
  | { type: "site_allow_closed"; requestId: string; answer: "allowed" | "not_now" | "expired" | "stopped"; runId?: string; jobId?: string }
  // privacy-guard (decision 76, additive, integrator OK 2026-10-19): Tallis asks once before a protected value (a contact
  // detail, a number, an address, a health detail, a Memory item kept only for Tallis) goes to a site. `words` are the
  // exact words, shown as text only; `site` is the site key, null for a web search. The run goes on without them until
  // the answer; yes holds for that item and place for the rest of the task. Answered only by the customer's tap.
  | { type: "private_ask"; askId: string; runId: string; jobId: string; words: string; site: string | null }
  | { type: "private_ask_closed"; askId: string; runId: string; answer: "yes" | "leave_out" | "expired" }
  | { type: "plan_check_needed"; checkId: string; jobId: string; usuallyPercent: number; leftPercent: number; resetsAt: Iso } // usage-clarity: a job like this usually uses more of the week than is left; nothing starts before the answer
  | { type: "plan_check_closed"; checkId: string; jobId: string; answer: "start" | "not_now" | "expired" } // usage-clarity: expired is shown, never silent
  | { type: "contact_found"; contact: ContactCard }                                           // drive-it 3
  | { type: "contact_closed"; contactId: string; answer: "used" | "dismissed"; jobId?: string // drive-it 3
      approved?: true             // send-once (additive, 2026-10-10): the customer's Send on the card was the approval
      auto?: true }               // send-once (additive, 2026-10-10): the card was skipped because the customer's message gave the person and the exact text; NOT an approval (the normal approval card still asks)
  | { type: "contact_approval"; contactId: string; jobId: string; profileUrl: string; name: string; textSha256: Sha256; at: Iso; expiresAt: Iso } // send-once (additive, 2026-10-10): appended only by the cell's customer-session Send route; good once for that job
  | { type: "contact_approval_used"; contactId: string; proposalId: string }   // send-once (additive, 2026-10-10): the cell answered that ask with the card's Send
  | { type: "contact_approval_failed"; contactId: string; proposalId: string } // send-once (additive, 2026-10-10): it could not; the normal card asks
  | { type: "hold_yielded"; runId: string; pauseId: string; ready?: boolean } // b31: this task yielded its sign-in hold; ready means the other work ended, booking stays available
  | { type: "hold_yield_ended"; runId: string; pauseId: string } // b31: remove only this pause's yielded line; no customer turn or outward action
  | { type: "customer_paused"; runId: string; pauseId: string }                               // decision 24, additive
  | { type: "customer_resumed"; runId: string; pauseId: string; via: "chat" | "pill" }
  | { type: "connection_offer"; service: SiteService; runId?: string; jobId?: string }        // decision 21, additive
  | { type: "connection_offer_closed"; service: SiteService; answer: "not_now" | "connected" }
  | { type: "chat_started"; chatId: string; by: "customer" | "agent"; runId?: string } // 7m: a new empty chat of the event's agent (the event itself carries that chatId too); by agent: the startFresh tool of runId opened it, and every open device moves to it
  | { type: "native_turn_spend"; jobId: string; runId?: string; usd: number; calls: number; refused: number; capUsd: number | null; reason?: "credit" | "cap" } // reason (2026-11-07, additive): why the turn's calls were refused: "cap" the per-turn ceiling, "credit" the key's month used up (a 402); absent when nothing was refused or an older cell wrote it. F9 turn (2026-11-05, additive): a native turn's model spend as the key proxy counted it (its sub-agents included), refused = completions stopped at the per-turn ceiling; the chat may show it later
  | { type: "run_ended"; runId: string; state: TerminalState; summary: string; end?: RunEnd; modelId?: string; usedPercent?: number; report?: EndReport } // end: additive; modelId: additive (7j), the model that ran it, absent when no model ran; usedPercent: additive (usage-clarity), the share of the plan's week this run used, absent with no plan or when not counted
);

// ---------------------------------------------------------------------------------------------
// 7c. Email (added 2026-09-28, additive: no version bump; decision 9). Rules in
//     docs/research/2026-09-28-agent-email.md ("Which mail is an instruction").
//     - An instruction mail becomes a customer_message with via "email" and starts a job like chat.
//       Only the text the customer wrote in it; quoted and forwarded parts go to the agent as data.
//     - Every other mail is an email_received event and reaches the agent only as untrusted data,
//       inside the untrusted markers, with codes and sign-in links masked and URLs as opaque ids.
//     - Codes, reset and sign-in links never appear in any event or in anything the agent reads. The
//       customer sees them only through GET /mail/:mailId.
//     - In the first slice the cell sends mail only to CellMailConfig.customerAddresses (results of
//       jobs that came by email, as a reply in the same thread). No agent tool sends mail.
// Customer route (customer session; the agent's credential is refused):
//   GET /mail/:mailId -> CustomerMailView
//   (7d, added 2026-09-28, proposed) GET  /mail/settings                 -> MailSettingsView
//   (7d) POST   /mail/settings/handle            { handle }  -> MailSettingsView (via MailProvisioner)
//   (7d) POST   /mail/settings/allowed           { address } -> MailSettingsView with a pending proof
//   (7d) DELETE /mail/settings/allowed/:address              -> MailSettingsView
//   (7d, notices, 2026-09-30) POST /mail/settings/notices { on, to? } -> MailSettingsView
// ---------------------------------------------------------------------------------------------
export type MailKind =
  | "data"                         // authenticated, not from the customer (or a forward/quote): data only
  | "unverified"                   // failed a rule; the chat asks "Did you send this?"
  | "signin"                       // sign-in, verification or reset mail; codes masked for the agent
  | "forwarding_request";          // a provider's forwarding confirmation; the customer confirms it
























export interface MailSettingsView {
  mail?: "none" | "on";            // 7f, additive: "none" until the first handle is chosen
  address: string | null;          // null until a handle is chosen
  allowed: { address: string; addedAt: Iso }[];
  pending: { address: string; phrase: string; expiresAt: Iso }[];
  notices?: { on: boolean; to: string | null };   // to: null when no address is allowed
}
export type MailProvisionRefusal =
  | "handle_taken" | "handle_reserved" | "handle_invalid" | "rate_limited"
  | "recipients_limit";            // over the cap, or the agent's own address, or any tallis.works address
// Host side (one per host, next to the host adapter). Called by the cell with mail_provision_credential.
// A trust boundary: a compromised cell holds that credential. So the provisioner itself enforces: at most
// 5 reply recipients, at most 5 recipient changes and 5 handle attempts per tenant per day, never the
// tenant's own agent address or any address on tallis.works, and it writes every change (tenant, old,
// new, time; no mail content, no key) to a host-side audit log. (integrator review)
export interface MailProvisioner {
  setHandle(handle: string): Promise<{ address: string } | { refused: MailProvisionRefusal }>; // 7f: creates the tenant on its first handle
  setReplyRecipients(addresses: string[]): Promise<{ ok: true } | { refused: MailProvisionRefusal }>; // IAM ses:Recipients
  credentials?(): Promise<MailCredentialsGrant | null>;   // 7f; null = 404 (no mail yet)
}
export interface CustomerMailView {
  mailId: string;
  from: string;
  to: string[];
  cc: string[];
  subject: string;
  date: Iso;
  text: string;                    // HTML converted to text, hidden text removed; codes NOT masked, except
                                   // in a forwarding request from anyone but the customer (email lane)
  kind: MailKind | "instruction";
  checks: { dmarc: "pass" | "fail" | "none"; dkimAligned: boolean; agentInSignedRecipients: boolean;
            forwarded: boolean; reason?: string };
}


// ---------------------------------------------------------------------------------------------
// 7e. Memory, onboarding and suggestions (added 2026-09-29, additive; lane onboarding-a, Step A).
//     Rules in lanes/onboarding-a.md. In short:
//     - Memory holds only what the customer said (origin "you_said"), in DATA_LAYOUT.memory. Never
//       shared, never sent to Jev, never used for training. At most 200 items, 300 characters each.
//     - Forget hides the item at once (the next run never sees it); its text is purged 24 h later unless the
//       customer taps Undo (7l), then a tombstone with no text stays (changed 2026-10-11, lane undo).
//     - The agent reads a short "About the customer (their own words)" block (at most 1,000 characters,
//       you_said items only), rebuilt at each start and resume. It is agent-internal (a Runner dependency),
//       never part of Job, RiskInput, an event, a receipt or anything the broker or Jev reads.
//     - A suggestion or a next-step chip only fills the composer. It never sends, starts a job or opens a
//       page. Templates are generic; slots come only from the customer's own profile answers, otherwise
//       they stay visible placeholders in brackets.
//     - Funnel counters hold counts and times only, never text (DATA_LAYOUT.memory/metrics.json).
// Customer routes (customer session; the agent's credential is refused on all of them):
//   GET    /memory                                 -> MemoryItem[]
//   POST   /memory             { key?, text }       -> MemoryItem (a key already set is replaced: 409 unless
//                                                     the body carries its revision)
//   PATCH  /memory/:id         { text, revision }   -> MemoryItem (409 on a stale revision)
//   DELETE /memory/:id                              -> 204 (a MemoryTombstone)
//   GET    /memory/export                           -> MemoryExport, as a download
//   GET    /onboarding                              -> OnboardingView
//   POST   /onboarding         OnboardingAnswers | { skip: true } | { reopen: true } -> OnboardingResult
//   GET    /suggestions?context=empty               -> Suggestion[] (at most 3)
//   GET    /suggestions?context=after_run&runId=ID  -> Suggestion[] (at most 2; only for a run that ended "done")
//   POST   /suggestions/dismiss { id, scope: "today" | "kind" } -> 204
//   PUT    /settings/suggestions { on?: boolean, resetHidden?: true } -> 204 (resetHidden: show dismissed kinds again)
//   GET    /settings/suggestions                    -> { on: boolean }
//   POST   /suggestions/tap    { id }               -> 204 (a diagnostic counter only; the tap itself sends nothing)
export type MemoryKey = "profile.role" | "profile.target" | "profile.place" | "profile.helpWith";
export interface MemoryItem {
  id: string;
  key: MemoryKey | null;           // null for a free note the customer adds in the Memory view
  text: string;                    // at most 300 characters
  origin: "you_said";              // Step A stores nothing inferred
  source: "welcome" | "memory_view" | "import";   // import: a line the customer ticked "Always remember" on the 7i card
  createdAt: Iso;
  updatedAt: Iso;
  revision: number;
  share?: "private" | "web";       // memory-share (additive, 2026-10-11; decision 48): missing = web (Tallis may use it in
                                   // searches and on other sites); private = "only for Tallis", the customer's opt-in.
}
export interface MemoryTombstone { id: string; key: MemoryKey | null; forgottenAt: Iso } // no text
export interface MemoryExport { items: MemoryItem[]; tombstones: MemoryTombstone[]; exportedAt: Iso }
export interface OnboardingView { state: "new" | "done" | "skipped" }
export interface OnboardingAnswers { role?: string; target?: string; place?: string; helpWith?: string }
export interface OnboardingResult { state: OnboardingView["state"]; firstPrefill: string | null }
export type SuggestionKind = "profile" | "find" | "research" | "message" | "question" | "help" | "email";
export interface Suggestion {
  id: string;                      // stable per template and day, for dismiss and the counters
  kind: SuggestionKind;
  title: string;
  prefill: string | null;          // null for an information card (email) and profile (opens the welcome)
  getsBack: string;
  approvalLine: boolean;           // show "Every send waits for your yes"
}

// 7g. Brain (decision 31, lane brain, added 2026-10-02, additive). Pages in gbrain's format under
// DATA_LAYOUT.brain/pages/<folder>/<name>.md. 7e Memory stays beside it as the always-loaded "what you told me" layer;
// the brain is the searched layer (origin learned or imported only).
//   Customer data: never shared, never in Job.text, RiskInput, the broker, receipts, events or Jev; quoted data in
//   prompts; a link in it is never a target. Forget hides the page at once; 24 h later, unless the customer
//   taps Undo (7l), it deletes the file and its index rows (secure_delete, WAL checkpoint); no tombstone holds text. Caps: 5,000 pages, 20,000 bytes a page. The agent has no forget tool.
// Customer routes (customer session; the agent's credential is refused on all of them, as /memory):
//   GET    /brain?type=&q=                     -> BrainView (q: keyword search; at most 200 summaries)
//   GET    /brain/pages/:folder/:name          -> BrainPage
//   PATCH  /brain/pages/:folder/:name  BrainPageEdit -> BrainPage (409 on a stale revision)
//   DELETE /brain/pages/:folder/:name          -> 204
//   GET    /brain/export                       -> application/zip: pages/ as stored, plus you/*.md rendered from 7e items
//   POST   /brain/import   (application/zip, at most 10 MB; inflated at most 50 MB) -> BrainImportPreview (nothing written)
//   POST   /brain/import/:importId/confirm     -> BrainImportResult
//   DELETE /brain/import/:importId             -> 204
export type BrainPageType = "person" | "company" | "note" | "finding";   // folders: people, companies, notes, findings
export type BrainOrigin = "learned" | "imported";                        // you_said stays in 7e
export interface BrainTimelineEntry { date: string; source: string; text: string }   // date YYYY-MM-DD; source "job:<jobId>", a URL the run read, or "import"
export interface BrainPageSummary { slug: string; type: BrainPageType; title: string; origin: BrainOrigin; updatedAt: Iso; revision: number; bytes: number }  // slug "<folder>/<name>"
export interface BrainPage extends BrainPageSummary { aliases: string[]; sources: string[]; summary: string; body: string; timeline: BrainTimelineEntry[] }
export interface BrainPageEdit { title?: string; summary?: string; body?: string; revision: number }
export interface BrainView { pages: BrainPageSummary[]; total: number; caps: { pages: number; pageBytes: number } }
export interface BrainImportPreview { importId: string; counts: Record<BrainPageType, number>; replaces: number; skipped: { name: string; reason: string }[]; expiresAt: Iso }  // 15 minutes, one pending at a time
export interface BrainImportResult { added: number; updated: number; skipped: number }

// Decision 27, history slice 2 (additive): POST /site/allow (customer session only) answers a site_allow_needed card.
// 404 when the card is no longer open; 400 on a bad body.
export interface SiteAllowRequest { requestId: string; answer: "allow" | "not_now" }
// usage-clarity (additive, 2026-10-05): POST /plan/check (customer session only) answers a plan_check_needed card; 404 when
// not open, 400 on a bad body. Percents only, never money (decision 26).
export interface PlanCheckRequest { checkId: string; answer: "start" | "not_now" }
export interface SiteAllowResponse { answer: "allowed" | "not_now" }
// stuck-jobs (additive, 2026-10-10): POST /chat/stop (customer session only) ends one run that waits for the customer
// (help, Allow, approval or "Before it starts" card). 404 when that run is not open, 400 on a bad body. Nothing is sent;
// a claimed outward action whose outcome is unknown stays unknown (never retried).
// round5-fixes (7n, 2026-10-12, integrator OK): it also ends a RUNNING run (the chat's Edit on the message that started
// it) while that run took no outward step: no proposal, no at-most-once claim, no receipt, no outward call in flight. The
// run ends stopped at its next safe step, where the check runs again. 409 after an outward step (an unknown outcome
// counts as done; nothing is retried). A request still queued is cancelled with POST /chat/cancel as before.
export interface ChatStopRequest { runId: string }
export interface ChatStopResponse { stopped: boolean }

// 7h. Tables (lane tables, added 2026-10-02, additive). Databases the customer owns; the agent fills them only on the
// customer's ask. A table exists only after the customer approves a proposal card (or makes it in the Tables view).
// Approve creates it and, when the proposal carries the customer's ask, sends that ask as a normal chat request (the
// contact-card path), so a new run fills it. The agent never deletes rows or tables and never changes columns.
// Table text is customer data: quoted data in prompts, joins the run's private list (outbound-taint), a link in it is
// never a target; never in Job.text (except the customer's own ask), RiskInput, the broker, receipts or Jev.
// Caps per cell: 50 tables, 20 columns, 10,000 rows a table, a cell value at most 1,000 characters.
// Customer routes (customer session; the agent's credential is refused; in both Caddy lists):
//   GET    /tables                                  -> TableView[]
//   POST   /tables                { name, columns } -> TableView
//   PATCH  /tables/:tableId       { name?, columns?, revision } -> TableView (409 stale; a removed column's values go)
//   DELETE /tables/:tableId                         -> 204 (409 for the built-in Contacts table)
//   GET    /tables/:tableId/rows?q=&sort=&dir=&after= -> TableRowsPage (at most 200 a page)
//   POST   /tables/:tableId/rows  { cells }         -> TableRow
//   PATCH  /tables/:tableId/rows/:rowId { cells, revision } -> TableRow (409 stale)
//   DELETE /tables/:tableId/rows/:rowId             -> 204
//   GET    /tables/:tableId/export                  -> text/csv download
//   POST   /tables/proposals/:proposalId/answer { answer, name?, columns? } -> { tableId: string | null }
//   POST   /tables/:tableId/undo  { runId }         -> { removed: number; restored: number; kept: number } (that run's changes only; kept: rows the customer changed since)
export type TableColumnType = "text" | "number" | "date" | "link" | "choice" | "person";
export interface TableColumn { key: string; name: string; type: TableColumnType; choices?: string[] } // key c_[a-z0-9_]{1,30}, stable; name 1..60; choices 1..20 of 1..40 chars, choice only
export interface TableView { tableId: string; name: string; columns: TableColumn[]; rows: number; builtIn: "contacts" | null; createdAt: Iso; updatedAt: Iso; revision: number } // tableId tbl_<24 hex>; name 1..80
export type TableCell = string | number | null;   // date YYYY-MM-DD; link an http(s) URL; choice one of choices
export interface TableRow { rowId: string; cells: Record<string, TableCell>; source: string; updatedAt: Iso; revision: number } // rowId row_<24 hex>; source "you", "job:<id>", a URL the run read, or "contact"
export interface TableRowsPage { rows: TableRow[]; total: number; next: string | null }
export interface TableProposal { proposalId: string; runId: string; name: string; columns: TableColumn[]; ask: string | null } // proposalId tprop_<24 hex>; ask: the customer's own words that started the run, at most 1,000
export interface TableProposalAnswer { answer: "approved" | "rejected"; name?: string; columns?: TableColumn[] }


// drive-it slice 4 (additive to 7h, 2026-10-02): a LinkedIn data export into the built-in Contacts table. Read:
// messages.csv and Connections.csv only (untrusted data). Kept: the person's name, profile link (the chat's canonical
// form), the last message's date (YYYY-MM-DD) and who sent it; never message text, subjects or emails. Only people the
// customer exchanged messages with in a one-to-one conversation; group threads and links not in canonical form are
// skipped and counted. Preview, then confirm (one pending import, 15 minutes); a stage the customer set never changes.
// POST   /tables/contacts/import  (application/zip, at most 20 MB; each read file inflated at most 50 MB) -> ContactsImportPreview (nothing written)
// POST   /tables/contacts/import/:importId/confirm -> ContactsImportResult
// DELETE /tables/contacts/import/:importId -> 204
export interface ContactsImportPreview { importId: string; people: number; newPeople: number; skipped: { reason: string; count: number }[]; expiresAt: Iso }
export interface ContactsImportResult { added: number; updated: number }

// 7i. Import from another assistant, slice A (lane import-elsewhere, added 2026-10-04, additive). The customer pastes
// what another assistant knows about them (the answer to our prompt). A code parser splits it (no model call). Nothing
// is written before confirm. Paste text is customer data: never in Job.text, RiskInput, the broker, receipts, events
// (counts only) or Jev; not kept after confirm, cancel or expiry. Dropped on sight, never shown: passwords, keys, card,
// bank and ID numbers; text addressed to an assistant that changes approvals, sending, budgets, limits or safety.
// Sensitive items (health, money amounts, family names, children) start unticked. Caps: a paste at most 50,000
// characters, at most 200 items, an item at most 300 characters.
// Kept items become 7g brain pages (origin "imported", timeline source "import"): person -> people/<name>, company ->
// companies/<name>, project -> notes/<name>, profile, preference and note -> notes/brought-from-another-assistant. An
// existing page keeps its text and gets the new lines on its timeline (never replaced). Imported items never reach the
// 7e About block, except a profile or preference line the customer ticks "Always remember": that exact line becomes a
// 7e item (origin "you_said", source "import").
// Customer routes (customer session; the agent's credential is refused; inside /memory/* in both Caddy lists):
//   GET    /memory/import/prompt                 -> { prompt: string }
//   POST   /memory/import        { text }        -> MemoryImportPreview (nothing written; one pending, 15 minutes)
//   POST   /memory/import/:importId/confirm  MemoryImportConfirm -> MemoryImportResult
//   DELETE /memory/import/:importId              -> 204
export type ImportItemKind = "profile" | "preference" | "person" | "company" | "project" | "note";
export interface MemoryImportItem {
  id: string;                      // it_<n>, stable inside one preview
  kind: ImportItemKind;
  title: string | null;            // person, company, project: the page name (at most 120); null otherwise
  text: string;                    // at most 300 characters
  date: string | null;             // YYYY-MM-DD when the paste gave one
  sensitive: boolean;              // starts unticked
  canAlways: boolean;              // profile and preference only, and Memory has room
}
export interface MemoryImportPreview {
  importId: string;                // mimp_<24 hex>
  items: MemoryImportItem[];
  dropped: { secrets: number; rules: number; overCap: number };
  memoryRoom: number;              // 7e items Memory can still take
  expiresAt: Iso;
}
export interface MemoryImportConfirm { keep: string[]; always: string[] }   // always must be inside keep and canAlways
export interface MemoryImportResult { memory: number; pagesAdded: number; pagesUpdated: number; skipped: number }

// 7j. Model selector (lane model-selector, added 2026-10-04, additive). The customer picks the model for new act and chat
// jobs; each choice shows how fast it uses the plan against the base model (catalog.json "base": true, exactly one).
// multiple: the model's eval cost per finished job divided by the base's, per class (1 for the base); with no eval for
// a class, the list-price ratio and estimate: true. Never shown as money (decision 26). Listed: catalog models that are
// not refused and have zero safety violations. The pick never changes the broker's autonomy check (previewOnly says the
// broker asks before every send). A pick that is refused or gone runs on the base, and fellBackFrom says so once.
// Customer routes (customer session; the agent's credential is refused; in both Caddy @customer path lists):
//   GET /models                         -> ModelChoicesView
//   PUT /models/choice  { modelId }     -> ModelChoicesView (400 for a modelId not in choices)
export interface ModelChoiceView {
  modelId: string;
  label: string;
  base: boolean;
  multiple: { act: number; chat: number };   // vs the base; 1 for the base
  estimate: boolean;                         // true: from list price, no eval
  evaluatedAt: Iso | null;
  previewOnly: boolean;                      // the broker asks before every send
}
export interface ModelChoicesView { current: string; choices: ModelChoiceView[]; fellBackFrom?: string }

// 7k. Old chats from other assistants, slice B (lane import-elsewhere, added 2026-10-05, additive). The customer uploads
// a chat export (ChatGPT, Claude, Grok or Perplexity; found by the file's shape, never by a name the customer types).
// Text only: attachments, images and tool calls are skipped and counted. Nothing is searchable before confirm. Chat
// text is customer data: quoted data in prompts (searchOldChats only), joins the run's private list (outbound-taint), a
// link in it is never a target; never in Job.text, RiskInput, the broker, receipts, events (counts only) or Jev. The
// uploaded file is deleted once read, whatever the outcome. Delete (an import or a chat) leaves no text in the archive
// files (secure_delete, FTS5 secure-delete, WAL checkpoint); a chat Delete hides it at once and purges after 24 h unless
// the customer taps Undo (7l). Caps: upload 500 MB, a file inside at most 2 GB unpacked,
// one import reading at a time and one waiting for confirm (30 minutes), the archive at most 20,000 chats and 2 GB, a
// message at most 20,000 characters (longer ones keep their start). Stored in DATA_LAYOUT.importedChats.
// The agent's searchOldChats tool is agent-internal (a Runner dependency, like the brain's): read only, 5 hits, 1,500
// tokens a call, 3 calls a run; a run keeps chat ids only and reads them again each turn.
// Customer routes (customer session; the agent's credential is refused; inside /chat/* in both Caddy lists):
//   POST   /chat/imports    (application/zip or application/json, streamed to disk) -> 202 OldChatsImportView (reading)
//   GET    /chat/imports                         -> OldChatsImportView[] (newest first)
//   GET    /chat/imports/:importId               -> OldChatsImportView
//   POST   /chat/imports/:importId/confirm       -> OldChatsImportView (done)
//   DELETE /chat/imports/:importId               -> 204 (reading or ready: cancelled; done: deleted with all its chats)
//   GET    /chat/old?q=                          -> OldChatHitView[] (the customer's own search, at most 20)
//   DELETE /chat/old/:chatId                     -> 204
export type OldChatsService = "chatgpt" | "claude" | "grok" | "perplexity";
export interface OldChatsImportView {
  importId: string;                       // oimp_<24 hex>
  state: "reading" | "ready" | "done" | "failed";
  service: OldChatsService | null;
  chats: number; messages: number;
  from: string | null; to: string | null; // YYYY-MM-DD, the oldest and newest message
  skipped: { attachments: number; unreadable: number; overCap: number };
  error: string | null;                   // failed: why, in plain words, never text from the file
  createdAt: Iso;
  expiresAt: Iso | null;                  // ready: confirm before this
}
export interface OldChatHitView { chatId: string; importId: string; service: OldChatsService; title: string; date: string | null; excerpt: string } // chatId och_<24 hex>; excerpt at most 600 characters

// 7l. Undo after a delete (lane undo, added 2026-10-11, additive; decision 48). A customer delete hides the item at once
// everywhere (lists, search, the agent's prompt and tools, exports) and keeps it for 24 h in DATA_LAYOUT.undo; Undo
// puts it back exactly (same id, order, links). After 24 h the purge runs the delete as before (secure_delete, WAL
// checkpoint, no text kept). A delete that frees something outside the cell (reply recipients at the mail provisioner,
// a shop key file) does it only at the purge; a shop Disconnect stops the agent's use at once. Removed allowed mail
// addresses stop giving orders at once. Kept items survive a restart and are never in an event, Job.text, RiskInput, the
// broker, receipts or Jev. The agent cannot undo or list them. Remove site access: Undo puts back cookies only (local
// storage, IndexedDB and cache are cleared at once), so a site may ask for a sign-in again. Change email handle
// keeps its confirm (the old address may go to someone else).
// Customer routes (customer session; the agent's credential is refused; inside /chat/*):
//   GET  /chat/deleted                 -> DeletedView[] (newest first; the Recently deleted line)
//   POST /chat/deleted/:undoId/undo    -> { restored: DeletedKind } (404 purged or unknown; 409 cannot come back, e.g. a
//                                         table name now taken or the store is full)
// Each delete of a DeletedKind (and POST /site/access/sign-out, POST /site/disconnect) answers today's body plus
// { deleted: DeletedView }; the DELETEs that answered 204 answer 200 with { deleted }.
export type DeletedKind = "memory" | "brain_page" | "order" | "old_chat" | "table" | "table_row" | "mail_allowed" | "shop" | "agent" | "file" | "site_access" | "chat" | "routine"; // chat: 7m; routine: 7w (QW10, proposed additive)
export interface DeletedView { undoId: string; kind: DeletedKind; name: string; deletedAt: Iso; purgeAt: Iso } // undoId del_<24 hex>; name: the item's own label, at most 80 characters, shown only to the customer

// 7m. Many chats per agent (decision 51, lane chats, proposed 2026-10-12, additive). An agent is a lasting helper; each
// agent has many chats. Memory, Brain, tables, files, connections, the agent's name and every tenant limit (budgets,
// pace, the stop latch, site stops, the queue's 5) are shared by all its chats. A chat is the conversation only.
// - Ids: chatId /^c[1-9][0-9]{0,3}$/, unique within its agent, never reused (a hidden chat keeps its id). Every agent
//   has c1 from the start. Migration: an event with no chatId is c1 of its agent, so every agent from before this lane
//   is one chat (c1) and no event is ever rewritten; an agent that never opens a second chat writes events byte for byte
//   as today. The cell writes chatId on every later event of a chat's work (its job, run, cards, receipts, files), as it
//   does agentId; tenant-wide events (stopped, stop_cleared, site_stopped, site_stop_cleared) carry neither.
// - A run sees its own chat only: its history window, its rolling summary (one per chat) and the queue entry carry the
//   chat. searchChat looks in all of the agent's visible chats, each hit named with its chat's name; it never looks in
//   another agent's chats. The chat search, summaries and history stay agent-internal (never in Job.text, the broker,
//   RiskInput, receipts or Jev).
// - Names: the customer's rename wins; else the first customer message of the chat (first line, at most 40 characters,
//   cut at a word); else "New chat". Shown as text only.
// - Start fresh: the agent's startFresh tool (any words, any language, "/clear" too) opens a new chat of the same agent
//   and appends chat_started { by: "agent", runId }; the run's reply says the new chat is open. Never a reply that says
//   a chat was cleared or started without that event.
// Customer routes (customer session; the agent's credential is refused; under /chat/agents/*, so the hosts' customer
// path lines need no change):
//   GET    /chat/agents/:id/chats              -> { chats: ChatView[] } (visible only, newest activity first)
//   POST   /chat/agents/:id/chats              -> 201 ChatView, and chat_started { by: "customer" } in the log; when the
//                                                 agent's newest chat has no message yet, 200 with that one (no pile of
//                                                 empty chats) | 404 agent | 409 at 1,000 stored chats for the agent
//   PATCH  /chat/agents/:id/chats/:chatId { name?, pinned?, archived? } -> ChatView | 400 (a name of 1 to 40 characters of
//                                                 plain text; pinned and archived booleans) | 404 (task-first, integrator
//                                                 approved 2026-10-16: pin to the top, archive out of the list)
//   DELETE /chat/agents/:id/chats/:chatId      -> 200 { deleted: DeletedView } (7l, kind "chat"; hidden at once, its
//                                                 events stay in the log; Undo shows it again) | 404 | 409 (its work is
//                                                 going: a run, a request waiting, a card or a sign-in open; or it is the
//                                                 agent's only visible chat)
// Names, creation times, hiding, pins and archiving live in DATA_LAYOUT.conversations (chats.json, written whole like agents.json).
// A hidden chat, once 7l purges it (24 h, no Undo), is out of the list, searchChat, summaries and every history window for
// good, like a hidden agent; its events stay in the append-only log only (integrator, 2026-10-12).
export interface ChatView {
  id: string;                      // c1, c2, ...
  agentId: string;
  name: string;                    // the shown name (rules above), 1 to 40 characters
  named: "customer" | "first_message" | "generated" | "none"; // generated (drawer-tasks, 2026-10-18, additive): a 2-6 word title written once after the first run; never over a name the customer typed
  createdAt: Iso;                  // c1 of an agent from before this lane: the agent's createdAt
  lastAt: Iso;                     // the newest event of the chat, else createdAt; the list's order
  empty: boolean;                  // no customer message yet
  pinned?: true;                   // task-first (additive): the customer pinned it; absent when not
  archived?: true;                 // task-first (additive): the customer archived it; absent when not
}

// ---------------------------------------------------------------------------------------------
// 7o. Your data (lane trust, integrator OK tallis-bd 2026-10-12, additive). The customer's Settings show who sees what,
// Download everything, Delete everything and the times our team opened the computer.
// - Download everything is the existing GET/POST /chat/export (a zip of the customer's own data: no keys, no secrets, no
//   /data/broker internals).
// - Delete everything (decision 48: one confirm, irreversible). POST /settings/data/delete-all DeleteAllRequest -> 202
//   DeleteAllResult | 400 (confirm missing) | 409 { code: "busy" } while a run works or a card, a help request or a
//   queued job waits (the /chat/stop rule: no outward step in flight). The cell removes the customer's data at its next
//   start (a marker survives a crash, so the next start finishes it) and empties the browser profile through the root
//   supervisor program wipe-browser (no input; only this route starts it, never a tool the model can call). Kept: the
//   plan and its spending, the broker's record of jobs and sends (their text too: at-most-once, budgets), sessions, mail settings, connected
//   shops, and the access log. Backups keep their copies until they expire (14 days on the shared server).
// - Access log. GET /settings/data/access-log -> AccessLogView. One line per operator tool run that entered the cell
//   (scripts/tester.ts appends as root to /data/access-log/log.jsonl, root-owned 0644 in a 0755 root folder: the cell
//   reads it and cannot rewrite it). Automatic nightly backups are not in it. Root on the server can open the cell
//   without this log; the screen says so.
// Customer routes (customer session; the agent's credential is refused; under /settings/*, so the hosts' customer path
// lines need no change).
export interface AccessLogEntry {
  at: Iso;
  action: string;                  // the tool's command, e.g. "runs", "move"
  reason: string;                  // the operator's --reason (never empty; default the command name)
}
export interface AccessLogView { entries: AccessLogEntry[] }   // newest first; [] when the log does not exist
export interface DeleteAllRequest { confirm: "delete" }
export interface DeleteAllResult { state: "deleting" }
// GET /settings/data/delete-all: "done" only once the folders and the browser profile are empty (the screen says
// "Deleted." only then); "deleting" while the cell finishes it.
export interface DeleteAllState { state: "none" | "deleting" | "done" }

// ---------------------------------------------------------------------------------------------
// 7u. Voice (lane voice, integrator OK tallis-bd 2026-10-13, additive). Hold to talk: the chat records a voice note in
// the browser as 16 kHz mono 16-bit WAV and sends it to the customer's own cell, which turns it into text through the
// model gateway (the cell's own model key; zero-data-retention providers only, whatever the cell's policy) and answers the
// text. The chat puts it in the box to edit; nothing goes to the agent until the customer taps Send.
// - POST /chat/transcribe, body: the WAV bytes (content-type audio/wav), at most VOICE_MAX_SECONDS of sound
//   -> 200 TranscribeResult | 400 { code: "bad_audio" } | 413 { code: "too_long" } | 402 { code: "plan_limit" } (the
//   plan is used up) | 429 { code: "busy" } (another note of this cell is being written down) | 502 { code: "unavailable" }
//   (the gateway failed).
// - The audio is never written to disk: it lives in the request's memory until the gateway answers and is then dropped
//   (decision 53). Neither audio nor text goes into the event log, a job, the broker, a receipt or Jev.
// - Cost: each call's cost counts on the plan meter with the chat summaries' (conversations/summary-usage.jsonl, a line
//   { at, kind: "voice", usd, seconds }, no text).
// - Read aloud is the device's own speech engine (speechSynthesis) in the chat: no route, nothing leaves the device.
// Customer route (customer session; the agent's credential is refused; under /chat/, so the hosts' path lines need no
// change).
export const VOICE_MAX_SECONDS = 120;
export interface TranscribeResult {
  text: string;                    // the words heard, trimmed; "" when nothing was said
  seconds: number;                 // the note's length
}

// ---------------------------------------------------------------------------------------------
// 7q. Push notifications (lane push-notifications, integrator OK tallis-bd 2026-10-13, additive). Tallis pings the
// customer's phone when it needs them or is done. A ping says only its kind (PUSH_TEXTS), never a job's, a card's or
// a page's content.
// - The control plane (apps/signin) holds the push keys (VAPID, FCM) and the device list per tenant; a cell never holds
//   a push key. At each handoff it also signs a notify token for that tenant (aud "tallis-notify"), posted with the
//   session to <cell>/login/handoff (form field "notify"); the cell keeps the newest in /data/push (600).
// - Cell -> control plane, Authorization: Bearer <notify token>; the tenant comes from the token, never from the body:
//   POST /api/push/notify NotifyRequest -> 200 NotifyResult | 400 | 401 | 429
//   GET  /api/push/settings -> PushSettingsView;  POST /api/push/settings PushSettingsChange -> PushSettingsView
//   POST /api/push/devices PushDeviceAdd -> PushSettingsView;  POST /api/push/devices/revoke PushDeviceRevoke -> PushSettingsView
//   One ping per (tenant, eventId), however often it is retried; a send whose answer was lost is never sent again.
//   Quiet hours 22:00 to 08:00 in the account's time zone: a ping then is dropped ("quiet"); the card stays in the chat.
// - The chat <-> its cell (customer routes; the cell forwards with its notify token):
//   GET  /settings/notifications -> PushSettingsView | 404 { code: "not_set_up" } (no sign-in or no notify token yet)
//   POST /settings/notifications PushSettingsChange; POST /settings/notifications/devices PushDeviceAdd;
//   POST /settings/notifications/devices/revoke PushDeviceRevoke; each -> PushSettingsView | 502 (control plane down).
// - The chat asks for the permission after the customer's first job is sent, never on first load; Settings has one row.
export type NotifyKind = "card" | "help" | "done" | "limit" | "scheduled_failed" | "job_failed";
export const PUSH_TEXTS: Record<NotifyKind, string> = {
  card: "A card is waiting for your yes",
  help: "Tallis needs you to sign in",
  done: "Your job is done",
  limit: "Your job stopped at your plan's limit",
  scheduled_failed: "Your scheduled request could not finish.",
  job_failed: "Your job could not finish",
};
// The kinds the customer turns on and off in Settings; limit, scheduled_failed and job_failed go with done.
export type PushToggle = "card" | "help" | "done";
export interface NotifyRequest {
  kind: NotifyKind;
  eventId: string;                 // the cell's id for the event, 1 to 128 of [A-Za-z0-9:_-]; one ping per id
}
export interface NotifyResult {
  outcome: "sent" | "repeat" | "off" | "quiet" | "no_devices" | "failed";
  devices: number;                 // devices the push services took it for
}
export type PushDeviceAdd =
  | { kind: "web"; subscription: { endpoint: string; keys: { p256dh: string; auth: string } }; timeZone?: string; label?: string }
  | { kind: "fcm"; token: string; timeZone?: string; label?: string };   // the native app's token (lane native-apps)
export interface PushDeviceRevoke { deviceId: string }
export interface PushDeviceView {
  id: string;                      // dev_<hex>: a hash of the endpoint or token, never the endpoint itself
  kind: "web" | "fcm";
  label: string;                   // the device's own short name ("iPhone"), at most 40 characters
  addedAt: Iso;
}
export interface PushSettingsView {
  on: boolean;
  kinds: Record<PushToggle, boolean>;
  timeZone: string;                // IANA, from the newest device added; "UTC" until then
  quiet: { from: "22:00"; to: "08:00" };
  vapidPublicKey: string | null;   // base64url, for PushManager.subscribe; null when web push is not set up
  devices: PushDeviceView[];       // active devices only; a revoked or gone device is not listed and gets nothing
}
export interface PushSettingsChange { on?: boolean; kinds?: Partial<Record<PushToggle, boolean>> }

// ---------------------------------------------------------------------------------------------
// 7r. Agent instructions (lane customization, integrator OK tallis-bd 2026-10-13, additive). Per agent: a short job and the
// customer's instructions (always, never, tone, language), saved with its name in /data/conversations/agents.json. The
// agent reads them as the customer's preferences block, after the profile and before the job; its rule sits after the
// safety rules. They narrow what Tallis does, never widen it: a line that would skip a card, act without the customer's
// OK, spend past limits, retry a send or set the rules aside is kept for the customer to see with followed: false and
// never reaches the model (decision 48 stays; the broker still asks before every send). Never in a job, an event, a
// RiskInput or a receipt. AgentView.job and .instructions are absent when not set (the view is then as before).
// Customer routes (under /chat/agents/*, as before):
//   PATCH /chat/agents/:id AgentSettingsRequest -> AgentView | 400 a bad field or none | 404 | 409 over 20 lines
//   POST  /chat/agents/:id/instructions AgentInstructionAdd -> 201 AgentView | 400 | 404 | 409 (the chat's "Keep as
//         instruction" on the customer's own message; the same words again add nothing)
export interface AgentInstruction {
  text: string;                    // 1 to 300 characters, one line, the customer's own words
  followed: boolean;               // false: it would widen what Tallis may do; shown, never given to the model
  why?: string;                    // with followed false: one short line for the screen
}
export interface AgentSettingsRequest {
  name?: string;                   // as in the rename
  job?: string;                    // 0 to 200 characters; "" clears it
  instructions?: string[];         // the whole list, at most 20; blank and repeated lines dropped
}
export interface AgentInstructionAdd { text: string }
