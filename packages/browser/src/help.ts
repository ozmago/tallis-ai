// Help requests and the hand-back, split by who may call what. [F06, F17]
// The agent side can only open a request and wait for it. Only the customer side hands back.
import { EventEmitter } from "node:events";
import { newId } from "./util.ts";

export type HelpAnswer = "handed_back" | "expired";

export interface AgentHelp {
  open(input: { runId: string; reason: string }): Promise<{ helpId: string }>;
  waitHandBack(helpId: string): Promise<HelpAnswer>;
}

export interface CustomerHelp {
  pending(): { helpId: string; runId: string; reason: string }[];
  handBack(helpId: string): void;
  expire(helpId: string): void;
}

// In-process help desk. The cell serves the real live view; here an event the test fires is enough.
export function createHelpDesk(opts: { onOpen?: (h: { helpId: string; runId: string; reason: string }) => void } = {}): { agent: AgentHelp; customer: CustomerHelp } {
  const events = new EventEmitter();
  const open = new Map<string, { helpId: string; runId: string; reason: string }>();
  const answered = new Map<string, HelpAnswer>();
  const settle = (helpId: string, answer: HelpAnswer) => {
    if (answered.has(helpId)) return;
    answered.set(helpId, answer);
    open.delete(helpId);
    events.emit(helpId, answer);
  };
  const agent: AgentHelp = Object.freeze({
    async open(input: { runId: string; reason: string }) {
      const helpId = newId("help");
      const h = { helpId, ...input };
      open.set(helpId, h);
      opts.onOpen?.(h);
      return { helpId };
    },
    waitHandBack(helpId: string) {
      const done = answered.get(helpId);
      if (done) return Promise.resolve(done);
      return new Promise<HelpAnswer>((resolve) => events.once(helpId, resolve));
    },
  });
  const customer: CustomerHelp = Object.freeze({
    pending: () => [...open.values()],
    handBack: (helpId: string) => settle(helpId, "handed_back"),
    expire: (helpId: string) => settle(helpId, "expired"),
  });
  return { agent, customer };
}
