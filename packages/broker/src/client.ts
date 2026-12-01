// Clients for the broker server (server.ts). The agent loop gets connectAgentBroker and nothing else:
// its credential reaches only the /agent routes. The customer surface gets connectCustomerBroker.
// The secret is read from its file at each call (mode 600, no symlink), so a rotated file is used at
// once. The tenant id comes back from the server's match of the secret, and must equal the ref's.
import { request } from "node:http";
import type { SecretName, SecretRef } from "@tallis/contracts";
import type { CustomerBroker, SiteGuardAgentBroker } from "./broker.ts";
import { readPrivate } from "./durable.ts";
import { BrokerInputError } from "./util.ts";

export interface BrokerClientOptions {
  socketPath: string;
  credential: SecretRef;
}

// Anything but a 400 (the broker refusing the input): 401 bad credential, 404 no such route,
// 503 the tenant is busy in another process, 500 internal.
export class BrokerRemoteError extends Error {
  override name = "BrokerRemoteError";
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type Call = (method: string, ...args: unknown[]) => Promise<unknown>;

function caller(options: BrokerClientOptions, surface: "agent" | "customer", name: SecretName): Call {
  if (options.credential?.name !== name) throw new BrokerInputError(`this needs the ${name}`);
  return (method, ...args) => {
    const secret = readPrivate(options.credential.path)?.trim();
    if (!secret) return Promise.reject(new BrokerInputError(`the ${name} secret is missing`));
    const body = JSON.stringify({ args });
    return new Promise((resolve, reject) => {
      const req = request({
        socketPath: options.socketPath, path: `/${surface}/${method}`, method: "POST",
        headers: { authorization: `Bearer ${secret}`, "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      }, (res) => {
        let text = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => { text += chunk; });
        res.on("end", () => {
          let parsed: { value?: unknown; error?: unknown };
          try { parsed = JSON.parse(text); } catch { return reject(new BrokerRemoteError(res.statusCode ?? 0, "the broker's answer is not JSON")); }
          const message = typeof parsed.error === "string" ? parsed.error : "the broker refused";
          if (res.statusCode === 200) resolve(parsed.value);
          else if (res.statusCode === 400) reject(new BrokerInputError(message));
          else reject(new BrokerRemoteError(res.statusCode ?? 0, message));
        });
        res.on("error", reject);
      });
      req.on("error", reject);
      req.end(body);
    });
  };
}

async function hello(call: Call, credential: SecretRef): Promise<string> {
  const { tenantId } = await call("hello") as { tenantId: string };
  if (tenantId !== credential.tenantId) throw new BrokerInputError("the broker matched this credential to another tenant");
  return tenantId;
}

export async function connectAgentBroker(options: BrokerClientOptions): Promise<SiteGuardAgentBroker> {
  const call = caller(options, "agent", "broker_agent_credential");
  const tenantId = await hello(call, options.credential);
  return Object.freeze({
    tenantId,
    checkAuthority: (jobId, step) => call("checkAuthority", jobId, step),
    authorityReceipt: (jobId) => call("authorityReceipt", jobId),
    job: (jobId) => call("job", jobId),
    policy: () => call("policy"),
    propose: (action) => call("propose", action),
    awaitDecision: (proposalId) => call("awaitDecision", proposalId),
    claim: (proposalId, fresh) => call("claim", proposalId, fresh),
    record: (attemptId, outcome) => call("record", attemptId, outcome),
    stop: async (reason) => { await call("stop", reason); },
    status: () => call("status"),
    receipts: () => call("receipts"),
    siteStop: (url, cause) => call("siteStop", url, cause),
    siteStops: () => call("siteStops"),
    settleByRecheck: (attemptId, outcome) => call("settleByRecheck", attemptId, outcome),
    proposePlan: (input) => call("proposePlan", input),
    continuePlan: (input) => call("continuePlan", input),
    awaitPlan: (planId) => call("awaitPlan", planId),
    plan: (planId) => call("plan", planId),
  } as SiteGuardAgentBroker);
}

export async function connectCustomerBroker(options: BrokerClientOptions): Promise<CustomerBroker> {
  const call = caller(options, "customer", "customer_session_key");
  const tenantId = await hello(call, options.credential);
  return Object.freeze({
    tenantId,
    releaseAuthorityHold: async (jobId, stepId, actionSha256, reason) => { await call("releaseAuthorityHold", jobId, stepId, actionSha256, reason); },
    answerAuthority: async (jobId, questionId, answer) => { await call("answerAuthority", jobId, questionId, answer); },
    registerJob: async (job) => { await call("registerJob", job); },
    confirmTarget: async (jobId, targetIndex, canonicalUrl) => { await call("confirmTarget", jobId, targetIndex, canonicalUrl); },
    addSiteTarget: async (jobId, origin, source) => { await call("addSiteTarget", jobId, origin, source); },
    // The card's action hash (lane approval-card) goes as a third argument only when given.
    answer: async (proposalId: string, answer: "approved" | "rejected", cardSha256?: string) => {
      await call("answer", proposalId, answer, ...(cardSha256 === undefined ? [] : [cardSha256]));
    },
    resolveAttempt: (attemptId, state, note) => call("resolveAttempt", attemptId, state, note),
    clearStop: async () => { await call("clearStop"); },
    setPreview: async (on) => { await call("setPreview", on); },
    migrateInheritedPreview: () => call("migrateInheritedPreview"),
    migrateInheritedInvitationDefaults: () => call("migrateInheritedInvitationDefaults"),
    receipts: () => call("receipts"),
    clearSiteStop: async (site) => { await call("clearSiteStop", site); },
    siteStops: () => call("siteStops"),
    answerPlan: (planId: string, answer: "approved" | "rejected", planSha256: string, keep?: string[]) =>
      call("answerPlan", planId, answer, planSha256, ...(keep === undefined ? [] : [keep])),
  } as CustomerBroker);
}
