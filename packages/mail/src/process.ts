// One raw message in, one record out: the checks, the kind, the customer's view, the agent's masked
// text and, for an instruction, the customer's own words. No network: DNS only through the resolver
// (fixture DNS in the tests), and nothing in the message is ever fetched.
import { simpleParser, type AddressObject } from "mailparser";
import type { CustomerMailView, MailKind } from "@tallis/contracts";

import { authenticateMail, normalizeAddress, stripForgedSesResults, type AuthVerdict, type Resolver } from "./auth.ts";
import { looksLikeSignIn, maskCodes, maskForAgent, maskForEvent, maskOwnWords, SIGNIN_LINK_MASK, CODE_MASK } from "./mask.ts";
import { MailStore, normalizeMessageId, type MailRecord } from "./store.ts";
import { htmlToText, isForward, plainText, splitOwnWords, URL_PATTERN } from "./text.ts";
import { ownAttachments, PARSE_OPTIONS } from "./attachments.ts";
import { PHRASE_PATTERN, containsPhrase, hashPhrase, maskPhrases, type PendingProof } from "./settings.ts";

export const MAX_AGE_MS = 48 * 3600_000;
export const GMAIL_FORWARDING_SENDER = "forwarding-noreply@google.com";

export interface MailSettings {
  address: string;                 // the agent's own address
  customerAddresses: string[];
}

export interface ProcessContext {
  settings: MailSettings;
  store: MailStore;
  resolver?: Resolver;
  now?: () => number;
  proofs?: PendingProof[];         // 7d: addresses waiting for their proof mail
}

export type Processed = { duplicate: true; messageId: string } | { duplicate: false; record: MailRecord; raw: Buffer; messageId: string | null };

function list(value: AddressObject | AddressObject[] | undefined): string[] {
  const objects = value === undefined ? [] : Array.isArray(value) ? value : [value];
  return objects.flatMap((o) => o.value.map((v) => v.address ?? "").filter(Boolean));
}

function headerIds(value: string | string[] | undefined): string[] {
  const all = (Array.isArray(value) ? value : value ? [value] : []).join(" ");
  return [...all.matchAll(/<[^<>\s]+>/g)].map((m) => normalizeMessageId(m[0]));
}

function isCustomer(address: string, settings: MailSettings): boolean {
  const normal = normalizeAddress(address);
  return settings.customerAddresses.some((c) => normalizeAddress(c) === normal);
}

function sameAddress(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function cleanName(name: string): string {
  return name.replace(/[\u0000-\u001f\u007f"<>\\]/g, "").replace(/\s+/g, " ").trim().slice(0, 64);
}

// Why a mail from a customer address is not an instruction; null when every rule holds.
export function instructionFailure(auth: AuthVerdict, parsed: { date?: Date; messageId?: string }, settings: MailSettings, now: number): string | null {
  if (auth.fromFields !== 1 || auth.fromAddresses.length !== 1) return "it has more than one sender";
  if (auth.duplicateHeaders.length > 0) return `it repeats the ${auth.duplicateHeaders.join(", ")} header`;
  if (auth.dmarc !== "pass") return "your mail provider's DMARC check did not pass";
  if (!auth.qualifyingSignature) return "its signature does not cover the sender, recipients, subject, date and message id";
  if (!auth.signedRecipients.some((r) => sameAddress(r, settings.address))) return "my address is not in its signed To or Cc (a copy, a Bcc or a resent mail)";
  if (!parsed.messageId) return "it has no message id";
  if (!parsed.date || Number.isNaN(parsed.date.getTime()) || Math.abs(now - parsed.date.getTime()) > MAX_AGE_MS) return "its date is more than 48 hours away";
  if (auth.forwarded) return "it was forwarded";
  if (auth.listMail) return "it came through a mailing list";
  return null;
}

// 7d: the proof mail for an address waiting in the settings. It must come from exactly that address,
// hold its phrase, arrive within the phrase's 15 minutes, pass every instruction check except "the
// sender is allowed" (DMARC pass, a signature covering the headers, the agent in the signed To or Cc,
// a fresh Date, not forwarded, not a list), and carry an aligned DKIM pass (so a domain with p=none
// or SPF-only alignment cannot prove an address). null: this mail is not a proof attempt.
export function checkProof(auth: AuthVerdict, parsed: { date?: Date; messageId?: string }, settings: MailSettings, now: number,
  proofs: PendingProof[], text: string): { proof: PendingProof; failure: string | null } | null {
  if (auth.fromFields !== 1 || auth.fromAddresses.length !== 1) return null;
  const from = normalizeAddress(auth.fromAddresses[0]!);
  const mine = proofs.filter((p) => normalizeAddress(p.address) === from);
  if (mine.length === 0) return null;
  const proof = mine.find((p) => containsPhrase(text, p.phrase));
  if (!proof) {
    // A mail with some other phrase is a failed proof; a mail with none is ordinary mail.
    return new RegExp(PHRASE_PATTERN.source, "i").test(text) ? { proof: mine[0]!, failure: "its phrase is not the one in your settings" } : null;
  }
  if (Date.parse(proof.expiresAt) <= now) return { proof, failure: "its phrase expired; phrases last 15 minutes" };
  const failure = instructionFailure(auth, parsed, { address: settings.address, customerAddresses: [] }, now);
  if (failure !== null) return { proof, failure };
  const signature = auth.qualifyingSignature;
  if (!signature || !signature.pass || !signature.aligned) return { proof, failure: "it has no DKIM signature from its own domain" };
  return { proof, failure: null };
}

// A Gmail forwarding confirmation (rule 3): From forwarding-noreply@google.com with DKIM from google.com.
// The requester is the address Gmail names in the subject or the first line.
function gmailForwarding(auth: AuthVerdict, subject: string, text: string): { requester: string } | null {
  if (auth.fromFields !== 1 || auth.fromAddresses.length !== 1) return null;
  if (auth.fromAddresses[0]!.toLowerCase() !== GMAIL_FORWARDING_SENDER) return null;
  if (!auth.dkimPassFrom("google.com")) return null;
  const fromSubject = /receive mail from\s+(\S+@\S+?)\)?$/i.exec(subject.trim())?.[1];
  const fromBody = /(\S+@[^\s>]+)\s+has requested to automatically forward/i.exec(text)?.[1];
  const requester = (fromSubject ?? fromBody ?? "").replace(/^[<(]|[>)]$/g, "");
  return { requester };
}

export async function processMail(input: Buffer, s3Key: string, mailId: string, ctx: ProcessContext): Promise<Processed> {
  const now = ctx.now?.() ?? Date.now();
  const raw = stripForgedSesResults(input);
  const auth = await authenticateMail(raw, ctx.resolver ? { resolver: ctx.resolver } : {});
  const parsed = await simpleParser(raw, PARSE_OPTIONS);
  const messageId = parsed.messageId ? normalizeMessageId(parsed.messageId) : `<sha256.${mailId}@local>`;
  if (parsed.messageId && ctx.store.seen(messageId)) return { duplicate: true, messageId };

  const rawSubject = plainText(parsed.subject ?? "");
  const rawText = parsed.html ? await htmlToText(parsed.html) : plainText(parsed.text ?? "");
  const rawPlain = parsed.text ? plainText(parsed.text) : null;
  const fromAddress = auth.fromAddresses[0] ?? "";
  const settings = ctx.settings;
  // 7d: a mail from an address waiting for its proof, with the phrase from the settings. Checked on
  // the unmasked text; from here on every text the cell makes from this mail has phrases masked, so a
  // phrase is never in an event, a job or anything the agent reads (not even the customer's mail view).
  const proofCheck = checkProof(auth, parsed, settings, now, ctx.proofs ?? [], `${rawSubject}\n${rawPlain ?? ""}\n${rawText}`);
  const subject = maskPhrases(rawSubject);
  const customerText = maskPhrases(rawText);
  const plainOwn = rawPlain === null ? null : maskPhrases(rawPlain);
  const fromHeader = maskPhrases(parsed.from?.text ?? "");

  let kind: MailKind | "instruction";
  let reason: string | undefined;
  let note: string;
  let viewText = customerText;
  const forwarding = gmailForwarding(auth, subject, customerText);
  const customerSenders = auth.fromAddresses.filter((a) => isCustomer(a, settings));
  const signIn = forwarding !== null || looksLikeSignIn(subject, fromAddress, customerText);
  let instruction: MailRecord["instruction"];
  let proof: MailRecord["proof"];

  if (!forwarding && proofCheck !== null) {
    if (proofCheck.failure === null) {
      kind = "data";
      proof = { address: proofCheck.proof.address, phraseSha256: hashPhrase(proofCheck.proof.phrase) };
      note = `This mail proves ${proofCheck.proof.address} is yours. It can now give me orders by email.`;
    } else {
      kind = "unverified";
      reason = proofCheck.failure;
      note = `A mail from ${proofCheck.proof.address} did not prove the address is yours (${reason}), so it was not added. Try again from Email settings.`;
    }
  } else if (forwarding) {
    if (forwarding.requester && isCustomer(forwarding.requester, settings)) {
      kind = "forwarding_request";
      note = `Gmail asks you to confirm forwarding from ${forwarding.requester} to this address. Open the mail and confirm it yourself; I never follow its link.`;
    } else {
      // Anyone else's request is a notice only: confirming it would open a channel for a stranger's
      // mail. Its code and link stay hidden even from the customer's view (own call, Jev 0.30).
      kind = "data";
      reason = "a forwarding request from an address that is not yours";
      note = "Someone other than you asked Gmail to forward their mail to this address. Do not confirm it.";
      viewText = maskForAgent(customerText, true).text;
    }
  } else if (customerSenders.length > 0) {
    const failure = instructionFailure(auth, parsed, settings, now);
    const split = splitOwnWords(plainOwn ?? customerText, subject);
    if (failure === null && split.own !== "") {
      kind = "instruction";
      note = "";
      // files-2 slice 4: the customer's own attachments (none from a forward), as references.
      // Never from a forward, nor from a sign-in or verification mail (review F2: its attachment is the site's).
      const files = ownAttachments(parsed, isForward(plainOwn ?? customerText, subject) || signIn);
      instruction = {
        ...(files.kept.length ? { attachments: files.kept } : {}),
        ...(files.skipped ? { attachmentsSkipped: files.skipped } : {}),
        text: maskOwnWords(split.own),
        data: split.data ? maskForAgent(split.data, looksLikeSignIn("", "", split.data)).text : "",
        fromAddress,
        fromName: cleanName(maskPhrases(parsed.from?.value[0]?.name ?? "")),
        subject,
        messageId,
        references: [...headerIds(parsed.references), ...headerIds(parsed.inReplyTo)].filter((v, i, all) => all.indexOf(v) === i),
      };
    } else {
      kind = "unverified";
      reason = failure ?? "it has no text of your own above the quoted part";
      note = `I could not check that this mail came from you (${reason}), so I did not act on it. If you sent it, please send the request here in the chat.`;
    }
  } else if (signIn) {
    kind = "signin";
    note = "A sign-in or verification mail arrived. Its codes and links are shown only to you: open the mail.";
  } else {
    kind = "data";
    note = "A mail arrived from an address that is not yours. I will not act on it; open it to read it.";
  }

  const agent = maskForAgent(customerText, signIn);
  const references = instruction?.references ?? [...headerIds(parsed.references), ...headerIds(parsed.inReplyTo)];
  const threadJobId = ctx.store.threadJob(references) ?? undefined;
  const view: CustomerMailView = {
    mailId,
    from: fromHeader,
    to: list(parsed.to).map(maskPhrases),
    cc: list(parsed.cc).map(maskPhrases),
    subject: kind === "data" && forwarding ? maskCodes(subject, true) : subject,
    date: parsed.date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString() : new Date(now).toISOString(),
    text: viewText,
    kind,
    checks: {
      dmarc: auth.dmarc,
      dkimAligned: auth.signatures.some((s) => s.aligned),
      agentInSignedRecipients: auth.signedRecipients.some((r) => sameAddress(r, settings.address)),
      forwarded: auth.forwarded,
      ...(reason ? { reason } : {}),
    },
  };
  const record: MailRecord = {
    mailId,
    s3Key,
    receivedAt: new Date(now).toISOString(),
    kind,
    view,
    agentText: agent.text,
    links: agent.links.map(maskPhrases),
    eventFrom: maskForEvent(maskPhrases(auth.fromAddresses.join(", ")), signIn),
    // Every subject is masked like a sign-in mail's (review E2A-03): a subject that is only a code
    // gives no code word to key on. GET /mail still shows the customer the whole subject.
    eventSubject: maskForEvent(subject, true),
    note: maskForEvent(maskPhrases(note), (signIn || kind === "unverified") && !proof),
    ...(instruction ? { instruction } : {}),
    ...(proof ? { proof } : {}),
    ...(threadJobId ? { threadJobId } : {}),
    dispatch: "pending",
  };
  return { duplicate: false, record, raw, messageId: parsed.messageId ? messageId : null };
}

export { SIGNIN_LINK_MASK, CODE_MASK, URL_PATTERN };
