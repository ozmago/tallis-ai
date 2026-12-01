// Test helpers: throwaway DKIM and ARC keys made in memory for each test run, and fixture DNS that
// answers only for them. Nothing here touches a network or a real domain's keys.
import { generateKeyPairSync } from "node:crypto";
import { dkimSign } from "mailauth/lib/dkim/sign.js";
import { sealMessage } from "mailauth/lib/arc/index.js";

import type { Resolver } from "./auth.ts";

export interface SignOptions {
  headers?: string;                // the h= list; default from:to:cc:subject:date:message-id
  bodyLength?: number;             // an l= tag
  selector?: string;
}

export class MailWorld {
  private keys = new Map<string, string>();    // domain -> private key PEM
  private txt = new Map<string, string[][]>();

  // A domain with a DKIM key under selector s1 and a DMARC record (p=reject unless given).
  domain(name: string, { dmarc = "v=DMARC1; p=reject" }: { dmarc?: string | null } = {}): this {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    this.keys.set(name, privateKey.export({ type: "pkcs8", format: "pem" }).toString());
    this.txt.set(`s1._domainkey.${name}`, [[`v=DKIM1; k=rsa; p=${publicKey.export({ type: "spki", format: "der" }).toString("base64")}`]]);
    if (dmarc) this.txt.set(`_dmarc.${name}`, [[dmarc]]);
    return this;
  }

  resolver: Resolver = async (name, rrtype) => {
    const hit = rrtype === "TXT" ? this.txt.get(name.toLowerCase().replace(/\.$/, "")) : undefined;
    if (hit) return hit;
    throw Object.assign(new Error(`fixture DNS has no ${rrtype} for ${name}`), { code: "ENOTFOUND" });
  };

  async sign(message: string, domain: string, options: SignOptions = {}): Promise<string> {
    const privateKey = this.keys.get(domain);
    if (!privateKey) throw new Error(`no fixture key for ${domain}`);
    const { signatures } = await dkimSign(message, {
      signatureData: [{
        signingDomain: domain,
        selector: options.selector ?? "s1",
        privateKey,
        headerList: options.headers ?? "from:to:cc:subject:date:message-id",
        ...(options.bodyLength !== undefined ? { maxBodyLength: options.bodyLength } : {}),
      }],
    } as any);
    return signatures + message;
  }

  // One ARC set, as a forwarding service adds it.
  async arcSeal(message: string, domain: string, cv: "none" | "pass" = "none"): Promise<string> {
    const privateKey = this.keys.get(domain);
    if (!privateKey) throw new Error(`no fixture key for ${domain}`);
    const headers = await sealMessage(message, { signingDomain: domain, selector: "s1", privateKey, cv, authResults: `${domain}; dkim=pass` } as any);
    return headers.toString() + message;
  }
}

// What SES adds on top when it stores a message in S3 (rule 2): its own trace and results.
export function asStoredBySes(message: string, { spf = "pass", mailFrom }: { spf?: string; mailFrom: string }): string {
  return [
    `Return-Path: <${mailFrom}>`,
    "Received: from mail-test.example (mail-test.example [192.0.2.10]) by inbound-smtp.eu-central-1.amazonaws.com with SMTP id fixture for agent; Mon, 28 Sep 2026 10:00:00 +0000 (UTC)",
    `Authentication-Results: amazonses.com; spf=${spf} (spfCheck: fixture) smtp.mailfrom=${mailFrom};`,
    "X-SES-RECEIPT: fixture",
    message,
  ].join("\r\n");
}
