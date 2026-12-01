// In-memory S3 and SES for tests and the fixture cell. Each takes the same limits IAM gives a
// tenant's key (hosts/aws-mail policy): the bucket refuses keys outside the prefix, the sender refuses
// another From or a recipient outside the list. Never used with a real account.
import type { MailBucket, MailObject, MailSender, SendRawInput } from "./aws.ts";

function denied(message: string): Error {
  const error = new Error(message);
  error.name = "AccessDenied";
  (error as any).$metadata = { httpStatusCode: 403 };
  return error;
}

export class FakeMailBucket implements MailBucket {
  objects = new Map<string, { body: Buffer; lastModified: number }>();
  calls: string[] = [];
  offline = false;
  failDeletes = 0;
  private allowedPrefix: string | null;
  private clock: () => number;

  constructor({ allowedPrefix = null, now = () => Date.now() }: { allowedPrefix?: string | null; now?: () => number } = {}) {
    this.allowedPrefix = allowedPrefix;
    this.clock = now;
  }

  // What SES's receipt rule does: write the raw message under the tenant's prefix.
  put(key: string, body: Buffer | string, lastModified = this.clock()): void {
    this.objects.set(key, { body: Buffer.isBuffer(body) ? body : Buffer.from(body), lastModified });
  }

  private check(key: string, action: string): void {
    if (this.offline) {
      const error = new Error("connect ECONNREFUSED");
      (error as any).code = "ECONNREFUSED";
      throw error;
    }
    this.calls.push(`${action} ${key}`);
    if (this.allowedPrefix !== null && !key.startsWith(this.allowedPrefix)) throw denied(`${action} outside the tenant prefix`);
  }

  async list(prefix: string): Promise<MailObject[]> {
    this.check(prefix, "list");
    return [...this.objects].filter(([key]) => key.startsWith(prefix))
      .map(([key, o]) => ({ key, size: o.body.length, lastModified: o.lastModified }))
      .sort((a, b) => a.lastModified - b.lastModified || a.key.localeCompare(b.key));
  }

  async get(key: string): Promise<Buffer> {
    this.check(key, "get");
    const o = this.objects.get(key);
    if (!o) throw Object.assign(new Error("NoSuchKey"), { name: "NoSuchKey" });
    return Buffer.from(o.body);
  }

  async delete(key: string): Promise<void> {
    this.check(key, "delete");
    if (this.failDeletes > 0) {
      this.failDeletes--;
      throw new Error("socket hang up");
    }
    this.objects.delete(key);
  }
}

export type FakeSendMode = "ok" | "unknown" | "rejected";

// The sender's IAM view (email 2e): the policy document hosts/aws-mail tenantPolicy() writes, and the
// recipient addresses verified as SES identities. In the SES sandbox, SES authorizes SendRawEmail
// against the sender's identity AND each recipient's identity
// (arn:aws:ses:<region>:<account>:identity/<recipient>); an unverified recipient is rejected.
// AWS allows a call only if the inline policy AND the permissions boundary (hosts/aws-mail
// boundaryPolicy, with the user's tags for its ${aws:PrincipalTag/...} variables) both allow it
// (review 2e).
export interface FakePolicy { Statement: Record<string, any>[] }
export interface FakeSesIam {
  policy: FakePolicy;
  boundary?: FakePolicy;
  principalTags?: Record<string, string>;
  verifiedRecipients: string[];
  region?: string;
  accountId?: string;
}

const asList = (value: unknown): string[] => (Array.isArray(value) ? value : value === undefined ? [] : [value]).map(String);
const globMatch = (pattern: string, value: string): boolean =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`).test(value);

// ${aws:PrincipalTag/<tag>} from the user's tags; any other variable, or a missing tag, throws.
function substitute(value: string, tags: Record<string, string>): string {
  return value.replace(/\$\{([^}]*)\}/g, (_, name: string) => {
    const tag = /^aws:PrincipalTag\/(.+)$/.exec(name)?.[1];
    if (tag === undefined || tags[tag] === undefined) throw new Error(`the fake IAM evaluator cannot resolve \${${name}}`);
    return tags[tag]!;
  });
}

// Only the operators the tenant policy and the boundary use; any other throws, so the fake never
// allows a policy it cannot judge. As in IAM, a Not operator holds when the key is missing.
function conditionHolds(condition: Record<string, Record<string, unknown>> | undefined, context: Record<string, string[]>, tags: Record<string, string>): boolean {
  for (const [operator, keys] of Object.entries(condition ?? {})) {
    for (const [key, wanted] of Object.entries(keys)) {
      const expected = asList(wanted).map((v) => substitute(v, tags));
      const actual = context[key] ?? [];
      const like = (v: string) => expected.some((p) => globMatch(p, v));
      let holds: boolean;
      if (operator === "StringEquals") holds = actual.length > 0 && actual.every((v) => expected.includes(v));
      else if (operator === "StringNotEquals") holds = actual.every((v) => !expected.includes(v));
      else if (operator === "StringLike") holds = actual.length > 0 && actual.every(like);
      else if (operator === "StringNotLike") holds = actual.every((v) => !like(v));
      else if (operator === "ForAllValues:StringEquals") holds = actual.every((v) => expected.includes(v));
      else if (operator === "ForAnyValue:StringEquals") holds = actual.some((v) => expected.includes(v));
      else if (operator === "ForAnyValue:StringNotEquals") holds = actual.some((v) => !expected.includes(v));
      else throw new Error(`the fake IAM evaluator does not know ${operator}`);
      if (!holds) return false;
    }
  }
  return true;
}

const STATEMENT_KEYS = new Set(["Sid", "Effect", "Action", "NotAction", "Resource", "NotResource", "Condition"]);

// A small IAM evaluation of one policy: an explicit Deny wins, else some Allow must match action,
// resource and conditions. An element the fake does not model (Principal, NotPrincipal, ...) throws.
export function policyAllows(policy: FakePolicy, action: string, resource: string, context: Record<string, string[]>,
  tags: Record<string, string> = {}): boolean {
  const applies = (st: Record<string, any>) => {
    const unknown = Object.keys(st).find((k) => !STATEMENT_KEYS.has(k));
    if (unknown !== undefined) throw new Error(`the fake IAM evaluator does not know ${unknown}`);
    if (st.Effect !== "Allow" && st.Effect !== "Deny") throw new Error("a statement needs Effect Allow or Deny");
    if (("Action" in st) === ("NotAction" in st) || ("Resource" in st) === ("NotResource" in st)) {
      throw new Error("a statement needs exactly one of Action/NotAction and one of Resource/NotResource");
    }
    const actionHit = "Action" in st ? asList(st.Action).some((a) => globMatch(a, action)) : !asList(st.NotAction).some((a) => globMatch(a, action));
    const resourceMatch = (list: unknown) => asList(list).some((r) => globMatch(substitute(r, tags), resource));
    const resourceHit = "Resource" in st ? resourceMatch(st.Resource) : !resourceMatch(st.NotResource);
    return actionHit && resourceHit && conditionHolds(st.Condition, context, tags);
  };
  const hits = policy.Statement.map((st) => (applies(st) ? st.Effect : null));   // every statement is checked
  return !hits.includes("Deny") && hits.includes("Allow");
}

export class FakeMailSender implements MailSender {
  sent: SendRawInput[] = [];
  attempts = 0;
  mode: FakeSendMode = "ok";
  // With a policy: whether the account is in the SES sandbox. A test may switch it.
  sandboxOn: boolean;
  private from: string | null;
  private recipients: string[] | null;
  private iam: FakeSesIam | null;

  constructor({ from = null, recipients = null, iam = null, sandbox = false }: {
    from?: string | null; recipients?: string[] | null; iam?: FakeSesIam | null; sandbox?: boolean;
  } = {}) {
    this.from = from;
    this.recipients = recipients;
    this.iam = iam;
    this.sandboxOn = sandbox;
  }

  // What SES authorizes with the sender's IAM policy: the sender's domain identity always and, in the
  // sandbox, each recipient's verified identity too. The error message names the ARN, as SES's does;
  // the cell must keep only the error's name.
  private authorize(input: SendRawInput): void {
    if (!this.iam) return;
    const { policy, boundary, principalTags = {}, verifiedRecipients, region = "eu-central-1", accountId = "123456789012" } = this.iam;
    const arn = (identity: string) => `arn:aws:ses:${region}:${accountId}:identity/${identity}`;
    const context = { "ses:FromAddress": [input.from], "ses:Recipients": [...input.to] };
    const resources = [arn(input.from.slice(input.from.lastIndexOf("@") + 1))];
    if (this.sandboxOn) {
      const unverified = input.to.find((to) => !verifiedRecipients.includes(to));
      if (unverified !== undefined) {
        throw Object.assign(new Error(`Email address is not verified. The following identities failed the check in region ${region.toUpperCase()}: ${unverified}`),
          { name: "MessageRejected", $metadata: { httpStatusCode: 400 } });
      }
      resources.push(...input.to.map(arn));
    }
    for (const resource of resources) {
      const allowed = policyAllows(policy, "ses:SendRawEmail", resource, context, principalTags)
        && (!boundary || policyAllows(boundary, "ses:SendRawEmail", resource, context, principalTags));
      if (!allowed) {
        throw denied(`User \`arn:aws:iam::${accountId}:user/tallis-mail-fixture' is not authorized to perform \`ses:SendRawEmail' on resource \`${resource}'`);
      }
    }
  }

  async sendRaw(input: SendRawInput): Promise<{ providerId: string }> {
    this.attempts++;
    if (this.from !== null && input.from !== this.from) throw denied("ses:FromAddress");
    if (this.recipients !== null && !input.to.every((to) => this.recipients!.includes(to))) throw denied("ses:Recipients");
    this.authorize(input);
    if (this.mode === "unknown") throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    if (this.mode === "rejected") {
      throw Object.assign(new Error("Email address is not verified."), { name: "MessageRejected", $metadata: { httpStatusCode: 400 } });
    }
    this.sent.push({ ...input, raw: Buffer.from(input.raw) });
    return { providerId: `fake-${this.sent.length}` };
  }

  async lookup(): Promise<"unknown"> { return "unknown"; }
}
