// Crash injection for tests. [F02] A test child process sets TALLIS_FAULT to one point; the process
// kills itself there with SIGKILL, like a power cut. Production code never builds this.
export type FaultPoint = "before_click" | "during_click" | "after_response" | "before_record";

export interface FaultInjector {
  hit(point: FaultPoint): void;
}

export const noFaults: FaultInjector = { hit() {} };

export function envFaults(env = process.env): FaultInjector {
  const target = env.TALLIS_FAULT as FaultPoint | undefined;
  if (!target) return noFaults;
  return {
    hit(point) {
      if (point === target) process.kill(process.pid, "SIGKILL");
    },
  };
}
