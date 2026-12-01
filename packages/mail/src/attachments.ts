// The attachments of an instruction mail that are the customer's own files (files-2 slice 4). mailparser flattens every
// MIME part, so which part belongs to a quoted or forwarded mail cannot be told; the rule (Jev 0.89, no_forward): a
// forward keeps none, a reply or a new mail keeps its own. Never kept: a mail inside the mail (message/*), and images
// embedded in the HTML body (related, by cid). At most 10, 25 MB each. Only references go in the record (index, name,
// size, sha256); the bytes are read again from the raw mail when the cell stores them, and checked against the hash.
import { createHash } from "node:crypto";
import { simpleParser, type ParsedMail } from "mailparser";

export const MAX_MAIL_ATTACHMENTS = 10;
export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
// The parse the processor makes; a second parse with the same options lists the same attachments in the same order.
export const PARSE_OPTIONS = Object.freeze({ skipImageLinks: true, skipHtmlToText: true, skipTextToHtml: true, skipTextLinks: true, maxHtmlLengthToParse: 2_000_000 });

export interface AttachmentRef { index: number; name: string; bytes: number; sha256: string }

type Part = NonNullable<ParsedMail["attachments"]>[number];
// An image of the HTML body (related, or inline with a Content-ID) is not a file the customer attached.
const candidate = (part: Part) => Buffer.isBuffer(part.content) && part.related !== true && !(part.contentDisposition === "inline" && part.cid)
  && !/^message\//i.test(part.contentType ?? "");

// The attachments an instruction mail keeps, and how many it does not (a forward's, an 11th, one over 25 MB).
export function ownAttachments(parsed: ParsedMail, forward: boolean): { kept: AttachmentRef[]; skipped: number } {
  const parts = (parsed.attachments ?? []).map((part, index) => ({ part, index })).filter(({ part }) => candidate(part));
  if (forward) return { kept: [], skipped: parts.length };
  const kept: AttachmentRef[] = [];
  let skipped = 0;
  for (const { part, index } of parts) {
    if (kept.length >= MAX_MAIL_ATTACHMENTS || part.content.length > MAX_ATTACHMENT_BYTES) { skipped += 1; continue; }
    kept.push({ index, name: typeof part.filename === "string" && part.filename.trim() ? part.filename : "attachment", bytes: part.content.length, sha256: createHash("sha256").update(part.content).digest("hex") });
  }
  return { kept, skipped };
}

// The bytes of kept attachments, read again from the raw mail; one whose index, size or hash no longer matches is left
// out (never a different part under a kept name).
export async function attachmentBytes(raw: Buffer, refs: readonly AttachmentRef[]): Promise<{ ref: AttachmentRef; content: Buffer }[]> {
  const parsed = await simpleParser(raw, PARSE_OPTIONS);
  const parts = parsed.attachments ?? [];
  return refs.flatMap((ref) => {
    const part = parts[ref.index];
    if (!part || !candidate(part) || part.content.length !== ref.bytes) return [];
    if (createHash("sha256").update(part.content).digest("hex") !== ref.sha256) return [];
    return [{ ref, content: part.content }];
  });
}
