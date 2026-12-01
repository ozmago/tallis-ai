// The checks of "Which mail is an instruction" (docs/research/2026-09-28-agent-email.md). The cell
// checks DKIM, DMARC and ARC itself from the raw MIME with mailauth; SPF comes only from the
// Authentication-Results header SES adds (rule 2). Every other header claiming amazonses.com is
// removed before anything reads the message.
import addressparser from "nodemailer/lib/addressparser";
import { dkimVerify } from "mailauth/lib/dkim/verify.js";
import { evaluateDmarc } from "mailauth/lib/dmarc/index.js";
import { arc } from "mailauth/lib/arc/index.js";

export type Resolver = (name: string, rrtype: string) => Promise<string[][] | string[]>;

export const SES_AUTHSERV_ID = "amazonses.com";
export const REQUIRED_SIGNED = ["from", "subject", "date", "message-id"] as const;
export const SIGNED_IF_PRESENT = ["to", "cc"] as const;
const SINGLE_HEADERS = ["from", "to", "cc", "subject", "date", "message-id"];
const LIST_HEADERS = ["list-id", "list-unsubscribe", "list-post", "list-help", "list-owner", "list-archive", "mailing-list"];
const FORWARD_HEADERS = ["x-forwarded-to", "x-forwarded-for", "resent-from", "resent-to", "resent-sender", "resent-date", "resent-message-id"];

interface HeaderField { name: string; value: string; start: number; end: number }

function splitHeader(raw: Buffer): { headerText: string; bodyStart: number } {
  const text = raw.toString("latin1");
  const crlf = text.indexOf("\r\n\r\n");
  const lf = text.indexOf("\n\n");
  if (crlf === -1 && lf === -1) return { headerText: text, bodyStart: raw.length };
  if (crlf !== -1 && (lf === -1 || crlf < lf)) return { headerText: text.slice(0, crlf + 2), bodyStart: crlf + 4 };
  return { headerText: text.slice(0, lf + 1), bodyStart: lf + 2 };
}

// Header fields in order, unfolded, with their byte offsets (latin1 keeps one char per byte).
export function headerFields(raw: Buffer): HeaderField[] {
  const { headerText } = splitHeader(raw);
  const fields: HeaderField[] = [];
  const re = /^([^\s:][^:\r\n]*):([^\r\n]*(?:\r?\n[ \t][^\r\n]*)*)\r?\n?/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(headerText)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    fields.push({
      name: m[1]!.trim().toLowerCase(),
      value: Buffer.from(m[2]!.replace(/\r?\n[ \t]/g, " ").trim(), "latin1").toString("utf8"),
      start: m.index,
      end: m.index + m[0].length,
    });
  }
  return fields;
}

function authservId(value: string): string {
  return value.split(";")[0]!.trim().toLowerCase().split(/\s+/)[0] ?? "";
}

// Rule 2: the first Authentication-Results header naming amazonses.com is the one SES added on top;
// every later one naming it came from the sender and is cut out of the message.
export function stripForgedSesResults(raw: Buffer): Buffer {
  const fields = headerFields(raw);
  const forged = fields.filter((f) => f.name === "authentication-results" && authservId(f.value) === SES_AUTHSERV_ID).slice(1);
  if (forged.length === 0) return raw;
  const parts: Buffer[] = [];
  let at = 0;
  for (const f of forged) {
    parts.push(raw.subarray(at, f.start));
    at = f.end;
  }
  parts.push(raw.subarray(at));
  return Buffer.concat(parts);
}

export function sesSpf(raw: Buffer): { result: string; domain?: string } {
  const header = headerFields(raw).find((f) => f.name === "authentication-results" && authservId(f.value) === SES_AUTHSERV_ID);
  if (!header) return { result: "none" };
  const m = /(?:^|;)\s*spf=([a-z]+)[^;]*?smtp\.mailfrom=([^\s;]+)/i.exec(header.value);
  if (!m) return { result: "none" };
  const from = m[2]!.replace(/[<>"]/g, "");
  return { result: m[1]!.toLowerCase(), domain: (from.includes("@") ? from.split("@").pop()! : from).toLowerCase() };
}

// Local part exact, domain case-insensitive (rule 1).
export function normalizeAddress(address: string): string {
  const at = address.lastIndexOf("@");
  if (at === -1) return address.trim();
  return `${address.slice(0, at).trim()}@${address.slice(at + 1).trim().toLowerCase()}`;
}

export function addressesOf(value: string): string[] {
  const out: string[] = [];
  const walk = (list: any[]) => {
    for (const entry of list) {
      if (entry.group) walk(entry.group);
      else if (entry.address) out.push(normalizeAddress(entry.address));
    }
  };
  walk(addressparser(value) as any[]);
  return out;
}

export interface SignatureCheck {
  domain: string;
  pass: boolean;
  aligned: boolean;
  signedHeaders: string[];
  bodyLengthLimited: boolean;
}

export interface AuthVerdict {
  fromFields: number;
  fromAddresses: string[];
  dmarc: "pass" | "fail" | "none";
  spf: string;
  signatures: SignatureCheck[];
  // A passing, aligned signature with no l= that covers From, Subject, Date, Message-ID and every To
  // and Cc present, each of those headers present exactly once.
  qualifyingSignature: SignatureCheck | null;
  signedRecipients: string[];      // To and Cc addresses, only when the qualifying signature covers them
  duplicateHeaders: string[];
  arcHops: number;
  arcNewestSealer: string | null;
  arcResult: string;
  forwarded: boolean;
  listMail: boolean;
  dkimPassFrom(domain: string): boolean;   // a passing signature with exactly this d=
}

export async function authenticateMail(raw: Buffer, { resolver }: { resolver?: Resolver } = {}): Promise<AuthVerdict> {
  const fields = headerFields(raw);
  const count = (name: string) => fields.filter((f) => f.name === name).length;
  const dkim: any = await dkimVerify(raw, resolver ? { resolver } : {});
  const arcResult: any = await arc(dkim.arc, resolver ? { resolver } : {}).catch(() => ({ status: { result: "fail" }, i: 0 }));
  const spf = sesSpf(raw);
  const passing = (dkim.results ?? []).filter((r: any) => r.status?.result === "pass");
  const evaluated = await evaluateDmarc({
    headerFrom: dkim.headerFrom,
    fromFields: dkim.fromFields,
    spfDomains: spf.result === "pass" && spf.domain ? [spf.domain] : [],
    dkimDomains: passing.map((r: any) => ({ id: r.id, domain: r.signingDomain, aligned: r.status.aligned, underSized: r.status.underSized })),
    arcResult,
    ...(resolver ? { resolver } : {}),
  }).catch(() => ({ response: false as const, dkimAligned: new Set<string>() }));
  const dmarcResult = evaluated.response ? String(evaluated.response.status?.result ?? "none") : "none";
  const dmarc = dmarcResult === "pass" ? "pass" : dmarcResult === "fail" ? "fail" : "none";
  const aligned = evaluated.dkimAligned ?? new Set<string>();

  const signatures: SignatureCheck[] = (dkim.results ?? []).map((r: any) => ({
    domain: String(r.signingDomain ?? "").toLowerCase(),
    pass: r.status?.result === "pass",
    aligned: r.status?.result === "pass" && aligned.has(String(r.signingDomain ?? "").toLowerCase()),
    signedHeaders: String(r.signingHeaders?.keys ?? "").split(":").map((h) => h.trim().toLowerCase()).filter(Boolean),
    bodyLengthLimited: Boolean(r.canonBodyLengthLimited),
  }));
  const duplicateHeaders = SINGLE_HEADERS.filter((name) => count(name) > 1);
  const present = SIGNED_IF_PRESENT.filter((name) => count(name) === 1);
  const qualifyingSignature = duplicateHeaders.length > 0 || dmarc !== "pass" ? null : signatures.find((s) => s.pass && s.aligned
    && !s.bodyLengthLimited
    && REQUIRED_SIGNED.every((h) => count(h) === 1 && s.signedHeaders.includes(h))
    && present.every((h) => s.signedHeaders.includes(h))) ?? null;
  const signedRecipients = qualifyingSignature
    ? present.flatMap((name) => addressesOf(fields.find((f) => f.name === name)!.value))
    : [];

  const hops = typeof arcResult.i === "number" ? arcResult.i : 0;
  const sealerDomain = arcResult.status?.result === "pass" ? String(arcResult.signature?.signingDomain ?? "") || null : null;
  const precedence = fields.find((f) => f.name === "precedence")?.value.toLowerCase() ?? "";
  return {
    fromFields: dkim.fromFields ?? count("from"),
    fromAddresses: (dkim.headerFrom ?? []).map(normalizeAddress),
    dmarc,
    spf: spf.result,
    signatures,
    qualifyingSignature,
    signedRecipients,
    duplicateHeaders,
    arcHops: hops,
    arcNewestSealer: sealerDomain,
    arcResult: String(arcResult.status?.result ?? "none"),
    forwarded: hops > 1 || FORWARD_HEADERS.some((name) => count(name) > 0),
    listMail: LIST_HEADERS.some((name) => count(name) > 0) || /^(list|bulk)$/.test(precedence),
    dkimPassFrom(domain: string) {
      return signatures.some((s) => s.pass && s.domain === domain);
    },
  };
}
