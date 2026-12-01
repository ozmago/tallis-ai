


import type { EndAction, EndCode, RunEnd, RunError, StopReason } from "@tallis/contracts";

export type { EndAction, EndCode, RunEnd };

// What failed in a model call, carried on ModelError so the run's end can say it plainly.
export type ModelFailure = "credit" | "busy" | "down" | "budget" | "other";

export const END_LABEL: Record<EndCode, string> = {
  out_of_credit: "Out of AI credit",
  ai_busy: "AI busy",
  ai_down: "AI not answering",
  job_too_big: "Job too big",
  stuck: "Stuck",
  limit_reached: "Limit reached",
  stopped: "Stopped",
  signed_out: "Signed out",
  site_stopped: "Site stopped",
  interrupted: "Interrupted",
  our_side: "Could not finish",
  private_fact: "Kept private",
};

// The plain line for the summary (mail replies and older chats read only the summary). Times are relative, so the
// line needs no time zone; the chat card shows the clock time in the customer's own zone from resetsAt.
export function endLine(end: RunEnd, now = Date.now()): string {
  switch (end.code) {
    case "out_of_credit": return "Tallis has run out of AI credit. Try again later.";
    case "ai_busy": return `The AI service is busy. Try again in ${about(end.retryAfterSeconds ?? 300)}.`;
    case "ai_down": return "The AI service did not answer. Try again in a few minutes.";
    case "job_too_big": return "This job needed more than one run allows, so I stopped. Ask for a smaller part of it, or one step at a time.";
    case "stuck": return "I got stuck and stopped instead of repeating myself. Tell me another way, or show me in the browser.";
    case "limit_reached": return `You have used your plan's AI time for now. It resets in ${about(end.resetsAt ? (Date.parse(end.resetsAt) - now) / 1000 : 0)}.`;
    case "our_side": return end.action === "try_again"
      ? "I could not finish this time. Tap Try again and I will try once more."
      : "I could not finish this time. Check the results above before asking me to carry on.";
    case "private_fact": return "I stopped because the job kept needing something private you told me (or read on your signed-in site), and I do not type that into other websites. If it is fine to share, say it in your request; otherwise ask with general words.";
    default: return "";              // stopped, signed_out, site_stopped, interrupted keep their own words
  }
}

function about(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 90) return "about a minute";
  const m = Math.round(s / 60);
  if (m < 90) return `about ${m} minutes`;
  const h = Math.round(m / 60);
  if (h < 36) return `about ${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.round(h / 24);
  return `about ${d} days`;
}

// The end of a run from what stopped or broke it. `failure` is the ModelError's kind when the error came from a
// model call. Every run that is not done gets one; null only for done and not_done runs that finished on their own.
export function endOf(o: { stop?: StopReason; error?: RunError; failure?: ModelFailure; retryAfterSeconds?: number; interrupted?: boolean }, now = Date.now()): RunEnd | null {
  const make = (code: EndCode, action: EndAction, extra: Partial<RunEnd> = {}): RunEnd => ({ code, label: END_LABEL[code], action, ...extra });
  if (o.interrupted) return make("interrupted", "none");
  if (o.stop) {
    switch (o.stop.kind) {
      case "limit": return make("job_too_big", "none");
      case "supervisor":
      case "loop_detected": return make("stuck", "none");
      case "broker_stop": return make("stopped", "none");
      case "session_expired": return make("signed_out", "sign_in");
      case "model_not_qualified": return make("our_side", "try_again");
      case "private_fact": return make("private_fact", "none");
    }
  }
  if (o.error) {
    if (o.error.code === "model_error") {
      switch (o.failure) {
        case "credit": return make("out_of_credit", "try_again");
        case "busy": {
          const wait = Math.max(60, Math.ceil(o.retryAfterSeconds ?? 300));
          return make("ai_busy", "wait_until", { retryAfterSeconds: wait, resetsAt: new Date(now + wait * 1000).toISOString() });
        }
        case "down": return make("ai_down", "try_again");
        case "budget": return make("job_too_big", "none");
      }
    }
    return make("our_side", "try_again");
  }
  return null;
}
