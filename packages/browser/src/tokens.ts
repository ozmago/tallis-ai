// Token counts for snapshots. One named tokenizer for every model: o200k_base. It is exact for
// OpenAI models and a close measure for others; the name travels with every count.
import { countTokens } from "gpt-tokenizer/encoding/o200k_base";

export const TOKENIZER = "o200k_base (gpt-tokenizer 3.x)";

// Page text may hold a model's special-token string ("<|endoftext|>"): it is counted as plain text, never refused (the
// tokenizer's default throws, and one such string on a page failed its snapshot; untrusted-step1 lane).
const AS_TEXT = { disallowedSpecial: new Set<string>() };

export function tokens(text: string): number {
  return countTokens(text, AS_TEXT);
}
