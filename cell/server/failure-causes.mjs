// failures-to-evals lane: one cause code for each failure (a help request, a stop, an unknown outcome, a run not
// done), from the codes the run record already holds: the end code, the stop kind and error code, the block tags and
// the help requests. Pure: the caller reads the cell's files; only codes and counts leave the cell. A help request's
// reason is read here, inside the cell, for a few generic words (English and Spanish, the testers' languages); the
// reason itself never leaves it.

// The one list, most telling first: a run with several gets the first that applies. Each names the eval case that
// reproduces its shape on a made-up fixture site (packages/agent/src/qualify/failure-cases.ts; null: none yet) and the
// lane that owns its fix (null: the customer's own step, not a defect).
export const CAUSES = [
  { code: "unknown_outcome", means: "an outward action's outcome stayed unknown", evalCase: "quiet_save", owner: "verifier-status" },
  { code: "site_checkpoint", means: "a site showed a bot check or a security check", evalCase: null, owner: "blocked-sites" },
  { code: "site_rate_limit", means: "a site said too many requests", evalCase: null, owner: "blocked-sites" },
  { code: "site_refused", means: "a site refused the cell (403, a restriction, a refused read, stopped today)", evalCase: null, owner: "blocked-sites" },
  { code: "signed_out", means: "the site signed the customer out mid-job", evalCase: null, owner: "sign-in" },
  { code: "stuck", means: "the loop check or the progress check stopped the run", evalCase: "compare_then_act", owner: "fix-agent-core" },
  { code: "job_too_big", means: "a run limit or the run's budget stopped it", evalCase: null, owner: "fix-agent-core" },
  { code: "private_fact", means: "the run kept needing a private fact on another site", evalCase: null, owner: "outbound-taint" },
  { code: "out_of_credit", means: "the AI provider refused for credit", evalCase: null, owner: "keys-and-spend" },
  { code: "ai_busy", means: "the AI provider asked to wait too long", evalCase: null, owner: "model-day" },
  { code: "ai_down", means: "the AI provider did not answer", evalCase: null, owner: "model-day" },
  { code: "limit_reached", means: "the plan's AI time was used up", evalCase: null, owner: "fair-usage" },
  { code: "our_side", means: "something broke on our side", evalCase: null, owner: "integrator" },
  { code: "interrupted", means: "the cell restarted mid-run", evalCase: null, owner: "integrator" },
  { code: "stopped", means: "the customer or the broker stopped it", evalCase: null, owner: null },
  { code: "help_code", means: "asked the customer for a code or a check (captcha, one-time code)", evalCase: null, owner: null },
  { code: "help_payment", means: "asked the customer for a payment detail", evalCase: null, owner: null },
  { code: "help_sign_in", means: "asked the customer to sign in", evalCase: null, owner: "sign-in" },
  { code: "help_other", means: "asked the customer for help for another reason", evalCase: null, owner: "fix-agent-core" },
  { code: "gave_up", means: "the run ended not done on its own, with no other code", evalCase: null, owner: "fix-agent-core" },
];
export const CAUSE_CODES = CAUSES.map((c) => c.code);

// Block tags (cell/tester-data.mjs blockTags) to a cause; "rented" is a way in, not a refusal.
const BLOCK_CAUSE = {
  checkpoint: "site_checkpoint", http_429: "site_rate_limit", rate_limit: "site_rate_limit",
  http_403: "site_refused", restriction: "site_refused", read_refused: "site_refused", stopped_today: "site_refused",
};
// End codes that are a cause as they are.
const END_CAUSE = new Set(["signed_out", "stuck", "job_too_big", "private_fact", "out_of_credit", "ai_busy", "ai_down", "limit_reached",
  "our_side", "interrupted", "stopped"]);
const STOP_CAUSE = { limit: "job_too_big", supervisor: "stuck", loop_detected: "stuck", broker_stop: "stopped", session_expired: "signed_out",
  model_not_qualified: "our_side", private_fact: "private_fact" };

// A help request's kind from its reason. A code page often sits inside a sign-in, so codes come first.
const HELP_WORDS = [
  ["help_code", /\b(?:codes?|captcha|verif\w*|2fa|two[- ]factor|one[- ]time|otp|robot|human|c[oó]digo|verificaci[oó]n)\b/i],
  ["help_payment", /\b(?:payment|pay|card number|cvv|cvc|checkout|pago|pagar|tarjeta)\b/i],
  // Whole words only (Codex review: "design input" is not "sign in").
  ["help_sign_in", /(?:^|[^\p{L}])(?:sign(?:ed)?[- ]?(?:in|out)|log(?:ged)?[- ]?(?:in|out)|password|session|inici[ao]r? sesi[oó]n|contrase[ñn]a|sesi[oó]n)(?![\p{L}])/iu],
];
export function helpCause(reason) {
  const text = typeof reason === "string" ? reason : "";
  for (const [code, words] of HELP_WORDS) if (words.test(text)) return code;
  return "help_other";
}

// The run is a failure when it did not finish, left an outward outcome unknown or asked for help (a site block counts
// only in a run that did not finish).
// `run`: { state, end, stop, error (codes), unknown (attempts left unknown), blocks ([cause]), helps ([reason]) }.
// Returns its one cause code, or null when the run is not a failure.
export function causeOf(run) {
  const state = run?.state;
  const notFinished = state === "not_done" || state === "stopped" || state === "failed";
  const unknown = Number(run?.unknown) > 0;
  const blocks = Array.isArray(run?.blocks) ? run.blocks : [];
  const helps = Array.isArray(run?.helps) ? run.helps : [];
  if (!notFinished && !unknown && !helps.length) return null;
  if (unknown) return "unknown_outcome";
  // A run that finished but asked for help: the help is its cause, whatever codes it also holds (Codex review).
  if (!notFinished) return helpsCause(helps);
  // A block counts only when the run did not finish: a site refused one read, then the job was done anyway.
  if (notFinished) {
    const sites = blocks.map((b) => (typeof b === "string" && Object.hasOwn(BLOCK_CAUSE, b) ? BLOCK_CAUSE[b] : null)).filter(Boolean);
    for (const code of ["site_checkpoint", "site_rate_limit", "site_refused"]) if (sites.includes(code)) return code;
  }
  if (END_CAUSE.has(run?.end)) return run.end;
  if (run?.end === "site_stopped") return "site_refused";
  // Own keys only: a stop kind like "constructor" is no cause (Codex review).
  if (typeof run?.stop === "string" && Object.hasOwn(STOP_CAUSE, run.stop)) return STOP_CAUSE[run.stop];
  if (run?.error === "model_error") return "ai_down";
  if (run?.error) return "our_side";
  if (helps.length) return helpsCause(helps);
  if (state === "stopped") return "stopped";
  if (state === "failed") return "our_side";
  return "gave_up";
}

function helpsCause(helps) {
  const kinds = helps.map(helpCause);
  for (const code of ["help_code", "help_payment", "help_sign_in"]) if (kinds.includes(code)) return code;
  return "help_other";
}

// Counts per cause, in the list's order, only the causes seen.
export function countCauses(codes) {
  const out = {};
  for (const code of CAUSE_CODES) {
    const n = codes.filter((c) => c === code).length;
    if (n) out[code] = n;
  }
  return out;
}
