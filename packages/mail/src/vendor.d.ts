// The few parts of untyped libraries this package uses.
declare module "mailparser" {
  export interface AddressObject { value: { address?: string; name?: string }[]; text: string }
  export interface ParsedMail {
    subject?: string;
    date?: Date;
    messageId?: string;
    inReplyTo?: string;
    references?: string | string[];
    from?: AddressObject;
    to?: AddressObject | AddressObject[];
    cc?: AddressObject | AddressObject[];
    text?: string;
    html?: string | false;
    headers: Map<string, unknown>;
    // files-2 slice 4: every MIME part mailparser sees as an attachment (inline ones too).
    attachments?: { filename?: string; contentType?: string; contentDisposition?: string; related?: boolean; cid?: string; size?: number; content: Buffer }[];
  }
  export function simpleParser(input: Buffer | string, options?: Record<string, unknown>): Promise<ParsedMail>;
}
