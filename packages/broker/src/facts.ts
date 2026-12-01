// The only evidence facts a receipt may carry [F10]: per kind, a closed set of keys whose values are
// canonical URLs, sha256 hashes, enums or booleans. Anything else (free text, page text, message
// text, an unknown key) is refused before anything is written.
import type { Outcome, OutwardKind, SafetyFrame } from "@tallis/contracts";
import { PHONE_FACTS } from "./phone.ts";
import { BrokerInputError, RECORD_ID } from "./util.ts";

type FactType = "url" | "hash" | "boolean" | "seconds" | readonly string[];

const PAGE_KINDS: readonly SafetyFrame["pageKind"][] = ["profile", "messaging", "checkpoint", "restriction", "sign_in", "rate_limit", "other"];
const CONNECTION_STATES = ["none", "pending", "connected", "unknown"] as const;

const COMMON: Record<string, FactType> = { canonicalUrl: "url", pageKind: PAGE_KINDS, accepted: "boolean", safetySha256: "hash" };
const CONNECT: Record<string, FactType> = { ...COMMON, connectionState: CONNECTION_STATES };
export const FACT_SCHEMA: Record<OutwardKind, Record<string, FactType>> = {
  "linkedin.connect": CONNECT,
  "linkedin.connect_note": CONNECT,
  "linkedin.message": { ...COMMON, recipientCanonicalUrl: "url", renderedTextSha256: "hash", textMatches: "boolean" },
  "web.other": { ...COMMON, contentSha256: "hash" },
  // files-2 slice 5: the file set in the box, by its hash only.
  "web.upload": { ...COMMON, fileSha256: "hash" },
  // mcp-client lane: the app's answer by its hash only, and whether the app said the tool failed (never its text).
  "mcp.tool": { argsSha256: "hash", resultSha256: "hash", toolError: "boolean" },
  // lane phone-calls: the call's facts (phone.ts), never its words.
  "phone.call": PHONE_FACTS,
};

const HASH = /^[a-f0-9]{64}$/;
const VERIFIER = /^[A-Za-z0-9._-]{1,64}@[A-Za-z0-9._-]{1,32}$/;

function canonicalUrl(value: string): boolean {
  if (value.length > 512 || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.href === value && !url.username && !url.password;
  } catch { return false; }
}

export function assertOutcomeFacts(kind: OutwardKind, outcome: Outcome): void {
  if (!VERIFIER.test(String(outcome.verifier))) throw new BrokerInputError("verifier must be name@version");
  if (!Array.isArray(outcome.evidence)) throw new BrokerInputError("evidence must be a list");
  const schema = FACT_SCHEMA[kind];
  for (const evidence of outcome.evidence) {
    if (!RECORD_ID.test(String(evidence?.id))) throw new BrokerInputError("evidence id is not valid");
    if (!HASH.test(String(evidence.artifact?.sha256))) throw new BrokerInputError("evidence artifact hash is not valid");
    for (const [key, value] of Object.entries(evidence.facts ?? {})) {
      const type = schema[key];
      if (!type) throw new BrokerInputError(`evidence fact ${key} is not allowed for ${kind}`);
      const ok = type === "url" ? typeof value === "string" && canonicalUrl(value)
        : type === "hash" ? typeof value === "string" && HASH.test(value)
          : type === "boolean" ? typeof value === "boolean"
            : type === "seconds" ? typeof value === "string" && /^(0|[1-9][0-9]{0,5})$/.test(value)
            : typeof value === "string" && type.includes(value);
      if (!ok) throw new BrokerInputError(`evidence fact ${key} has a value that is not allowed`);
    }
  }
}
