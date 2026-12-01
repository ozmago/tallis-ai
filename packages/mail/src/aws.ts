// The two AWS calls a cell makes, behind small interfaces so the tests use in-memory fakes. The
// tenant's mail_credential is read from its secret file at each call (a rotation is used at once),
// held only in the SDK client for that call, and never logged. IAM limits it to this tenant's prefix
// and to SendRawEmail from this tenant's address to its customers (hosts/aws-mail).
import { readFileSync } from "node:fs";
import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import { SESClient, SendRawEmailCommand } from "@aws-sdk/client-ses";

export interface MailObject { key: string; size: number; lastModified: number }

export interface MailBucket {
  list(prefix: string): Promise<MailObject[]>;
  get(key: string): Promise<Buffer>;
  delete(key: string): Promise<void>;
}

export interface SendRawInput { from: string; to: string[]; raw: Buffer }

export interface MailSender {
  sendRaw(input: SendRawInput): Promise<{ providerId: string }>;
  // What the provider knows about a message we tried to send. SES has no lookup by Message-ID, so the
  // real sender answers "unknown"; the rule stays: never retry.
  lookup?(messageId: string): Promise<"sent" | "not_sent" | "unknown">;
}

export interface MailCredential { accessKeyId: string; secretAccessKey: string; sessionToken?: string }

// The secret file holds JSON {"accessKeyId", "secretAccessKey"} (written by hosts/aws-mail --apply).
// Errors never quote the file.
export function readMailCredential(path: string): MailCredential {
  let parsed: any;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { throw new Error("mail_credential is missing or not JSON"); }
  if (typeof parsed?.accessKeyId !== "string" || typeof parsed?.secretAccessKey !== "string"
    || parsed.accessKeyId === "" || parsed.secretAccessKey === "") {
    throw new Error("mail_credential lacks accessKeyId or secretAccessKey");
  }
  return {
    accessKeyId: parsed.accessKeyId,
    secretAccessKey: parsed.secretAccessKey,
    ...(typeof parsed.sessionToken === "string" ? { sessionToken: parsed.sessionToken } : {}),
  };
}

const credentialsFrom = (path: string) => async () => readMailCredential(path);

// Email self-serve: credentials given by a function (VendedMailCredentials.get, memory only) instead of a file.
// Each call then makes its own SDK client with the credentials of that moment, so the SDK keeps no copy of its
// own and a dropped grant (a handle change) is never used again.
export type MailCredentialSource = () => Promise<MailCredential>;
type ClientSource<C> = () => Promise<C>;
function clientSource<C>(make: (credentials: any) => C, { credentialPath, credentials }: { credentialPath?: string; credentials?: MailCredentialSource }): ClientSource<C> {
  if (credentials) return async () => make(await credentials());
  if (!credentialPath) throw new Error("the mail clients need a credential file or a credential source");
  const fixed = make(credentialsFrom(credentialPath));
  return async () => fixed;
}

export class S3MailBucket implements MailBucket {
  private client: ClientSource<S3Client>;
  private bucket: string;
  constructor({ region, bucket, credentialPath, credentials }: { region: string; bucket: string; credentialPath?: string; credentials?: MailCredentialSource }) {
    this.bucket = bucket;
    this.client = clientSource((c) => new S3Client({ region, credentials: c, maxAttempts: 3 }), { ...(credentialPath ? { credentialPath } : {}), ...(credentials ? { credentials } : {}) });
  }

  async list(prefix: string): Promise<MailObject[]> {
    const out: MailObject[] = [];
    let token: string | undefined;
    do {
      const page = await (await this.client()).send(new ListObjectsV2Command({ Bucket: this.bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 200 }));
      for (const o of page.Contents ?? []) {
        if (o.Key) out.push({ key: o.Key, size: Number(o.Size ?? 0), lastModified: o.LastModified?.getTime() ?? 0 });
      }
      token = page.IsTruncated ? page.NextContinuationToken : undefined;
    } while (token && out.length < 1000);
    return out;
  }

  async get(key: string): Promise<Buffer> {
    const object = await (await this.client()).send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
    const bytes = await object.Body?.transformToByteArray();
    if (!bytes) throw new Error("empty S3 object");
    return Buffer.from(bytes);
  }

  async delete(key: string): Promise<void> {
    await (await this.client()).send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }
}

export class SesMailSender implements MailSender {
  private client: ClientSource<SESClient>;
  constructor({ region, credentialPath, credentials }: { region: string; credentialPath?: string; credentials?: MailCredentialSource }) {
    // One attempt: a send is never retried, not even by the SDK (rule 5).
    this.client = clientSource((c) => new SESClient({ region, credentials: c, maxAttempts: 1 }), { ...(credentialPath ? { credentialPath } : {}), ...(credentials ? { credentials } : {}) });
  }

  async sendRaw({ from, to, raw }: SendRawInput): Promise<{ providerId: string }> {
    // No credentials yet (the provisioner is away): nothing was sent, certainly.
    let client: SESClient;
    try { client = await this.client(); } catch { throw Object.assign(new Error("no mail credentials"), { name: "not_sent" }); }
    const result = await client.send(new SendRawEmailCommand({ Source: from, Destinations: to, RawMessage: { Data: raw } }));
    return { providerId: result.MessageId ?? "" };
  }

  async lookup(): Promise<"unknown"> { return "unknown"; }
}

// Whether a failed send certainly did not leave: SES answered with a rejection before accepting it.
// Anything else (a timeout, a reset connection, a 5xx) is unknown.
export function certainlyNotSent(error: any): boolean {
  const status = Number(error?.$metadata?.httpStatusCode);
  const known = ["MessageRejected", "MailFromDomainNotVerifiedException", "ConfigurationSetDoesNotExistException",
    "AccountSendingPausedException", "ConfigurationSetSendingPausedException", "AccessDenied", "AccessDeniedException",
    "Throttling", "ThrottlingException", "InvalidParameterValue", "ValidationError", "NotAuthorized", "not_sent"];
  return (status >= 400 && status < 500 && known.includes(String(error?.name))) || error?.name === "not_sent";
}
