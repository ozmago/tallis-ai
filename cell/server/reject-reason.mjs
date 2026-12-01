// Lane reject-reason: the customer's optional words on Reject ("What should change?"). The reason is the
// customer's own content: it goes to the paused run as quoted data (runner.resume's customerNote) and into
// their memory as a you_said item. Never to the broker, Jev, RiskInput, a receipt or an event: the chat's
// approval_closed carries only `withReason: true`, so a forget in Memory leaves no copy behind.
export const REASON_MAX = 300;
// The memory item's fixed label: the customer sees it in Memory and the agent in its About block.
export const REASON_LABEL = "About my drafts: ";

function failure(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

// The body's `reason`: absent or blank is a plain reject (null). Control, format and line-separator characters
// become spaces, runs of space become one, then the ends are trimmed; more than 300 characters is refused, and
// any reason with `approved` is refused (an approval never carries words).
export function cleanReason(raw, answer) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== "string") throw failure("reason must be a string");
  const clean = raw.replace(/[\p{Cc}\p{Cf}\u2028\u2029]+/gu, " ").replace(/\s+/g, " ").trim();
  if (clean === "") return null;
  if (answer !== "rejected") throw failure("a reason goes only with rejected");
  if (Array.from(clean).length > REASON_MAX) throw failure(`a reason has at most ${REASON_MAX} characters`);
  return clean;
}

// The memory text: the label, then the reason, within the memory's 300 characters (the run itself got it whole).
export function reasonMemoryText(reason, max = 300) {
  const text = Array.from(`${REASON_LABEL}${reason}`);
  return text.length > max ? `${text.slice(0, max - 1).join("")}…` : text.join("");
}
