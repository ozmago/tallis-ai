// The cell's side of the host's MailProvisioner (contract 7d). The cell holds no AWS setup key, only
// mail_provision_credential: a random token the host maps to this tenant. It is read from its secret
// file at each call, sent only in the Authorization header to the provisioner, and never logged.
import { readFileSync } from "node:fs";
import type { MailCredentialsGrant, MailProvisioner, MailProvisionRefusal } from "@tallis/contracts";

export const PROVISION_SECRET = "mail_provision_credential";
const REFUSALS: MailProvisionRefusal[] = ["handle_taken", "handle_reserved", "handle_invalid", "rate_limited", "recipients_limit"];

export function readProvisionCredential(path: string): string {
  let text: string;
  try { text = readFileSync(path, "utf8").trim(); } catch { throw new Error("mail_provision_credential is missing"); }
  if (!/^[A-Za-z0-9_-]{16,256}$/.test(text)) throw new Error("mail_provision_credential is not a provisioner token");
  return text;
}

// The URL comes from CellMailConfig.provisionerUrl (email round 2b; the TALLIS_MAIL_PROVISIONER_URL env
// var is no longer read). Only two shapes pass, checked on the raw text before any parsing, so no URL
// parser quirk (a user part, a backslash, a stripped tab or newline) can widen it:
// - http://127.0.0.1:<port>[/]: the host's own provisioner, reached through a one-port loopback
//   forward the host adapter sets up (podman: pasta -T <port>); nothing else on the host;
// - https://<host>[:port][/path]: no user, no query, no fragment.
// The same rule is in cell/server/mail-config.mjs (host and cell start) and hosts/common (adapters);
// packages/mail/test/settings.test.ts checks that they agree.
const LOOPBACK_PROVISIONER = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})\/?$/;
export function checkProvisionerUrl(value: unknown): string {
  const refuse = (): never => { throw new Error("the mail provisioner URL must be http://127.0.0.1:<port> or https://<host>"); };
  if (typeof value !== "string" || value.length > 2048 || !/^[\x21-\x7e]+$/.test(value)) return refuse();
  const loopback = LOOPBACK_PROVISIONER.exec(value);
  if (loopback) {
    const port = Number(loopback[1]);
    return port <= 65535 ? `http://127.0.0.1:${port}/` : refuse();
  }
  if (!value.startsWith("https://") || /[@?#\\]/.test(value)) return refuse();
  let url: URL;
  try { url = new URL(value); } catch { return refuse(); }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || !url.hostname) return refuse();
  return url.href.endsWith("/") ? url.href : `${url.href}/`;
}

export class HttpMailProvisioner implements MailProvisioner {
  private base: string;
  private credentialPath: string;
  private fetchImpl: typeof fetch;
  private timeoutMs: number;

  constructor({ url, credentialPath, fetchImpl = fetch, timeoutMs = 20_000 }: { url: string; credentialPath: string; fetchImpl?: typeof fetch; timeoutMs?: number }) {
    this.base = checkProvisionerUrl(url);
    this.credentialPath = credentialPath;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  private async call<T>(path: string, body: unknown, ok: (payload: any) => T | null): Promise<T | { refused: MailProvisionRefusal }> {
    const token = readProvisionCredential(this.credentialPath);
    const response = await this.fetchImpl(new URL(path, this.base), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: "error",           // the token goes to the checked URL only, never on to a redirect
    });
    const payload: any = await response.json().catch(() => null);
    if (response.status === 409 && REFUSALS.includes(payload?.refused)) return { refused: payload.refused };
    const value = response.ok ? ok(payload) : null;
    if (value === null) throw new Error(`the mail provisioner answered ${response.status}`);
    return value;
  }

  setHandle(handle: string) {
    return this.call("handle", { handle }, (p) => typeof p?.address === "string" ? { address: p.address as string } : null);
  }

  setReplyRecipients(addresses: string[]) {
    return this.call("recipients", { addresses }, (p) => p?.ok === true ? { ok: true as const } : null);
  }

  // contract 7f, email self-serve: one hour of the tenant's role, or null while the tenant has no
  // mail (404). The answer is handed to VendedMailCredentials, which keeps it in memory only; no error here
  // carries the body.
  async credentials(): Promise<MailCredentialsGrant | null> {
    const token = readProvisionCredential(this.credentialPath);
    const response = await this.fetchImpl(new URL("credentials", this.base), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(this.timeoutMs),
      redirect: "error",
    });
    if (response.status === 404) { await response.body?.cancel().catch(() => undefined); return null; }
    if (!response.ok) { await response.body?.cancel().catch(() => undefined); throw new Error(`the mail provisioner answered ${response.status}`); }
    const payload: any = await response.json().catch(() => null);
    if (typeof payload?.accessKeyId !== "string" || typeof payload?.secretAccessKey !== "string" || typeof payload?.sessionToken !== "string" || typeof payload?.expiration !== "string") {
      throw new Error("the mail provisioner answered no credentials");
    }
    return { accessKeyId: payload.accessKeyId, secretAccessKey: payload.secretAccessKey, sessionToken: payload.sessionToken, expiration: payload.expiration };
  }
}
