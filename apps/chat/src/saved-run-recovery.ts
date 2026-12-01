import type { TallisBridge } from "./tallis-bridge.ts";
export type SavedRunBinding = { runId: string; jobId: string; agentId: string; chatId: string };
type Bridge = Pick<TallisBridge, "savedCheckpoint" | "resumeSavedRun">;
type Entry = { binding: SavedRunBinding; available: boolean; busy: boolean; continued: boolean; failed: boolean; checking: boolean };

// Eligibility is a hint for the control, never authority. The server rechecks the exact tuple on the tap.
export class SavedRunRecovery {
  private entries = new Map<string, Entry>();
  private bridge: () => Bridge | null;
  private changed: () => void;
  constructor(bridge: () => Bridge | null, changed: () => void) { this.bridge = bridge; this.changed = changed; }
  reset() { this.entries.clear(); }
  canResume(runId: string) { const e = this.entries.get(runId); return e?.available === true && !e.busy; }
  failed(runId: string) { return this.entries.get(runId)?.failed === true; }
  continued(runId: string) { return this.entries.get(runId)?.continued === true; }
  busy(runId: string) { return this.entries.get(runId)?.busy === true; }
  async check(binding: SavedRunBinding, refresh = false) {
    const previous = this.entries.get(binding.runId);
    if (previous && (!refresh || previous.busy || previous.continued || previous.failed || previous.checking)) return;
    const bridge = this.bridge();
    if (!bridge) return;
    const entry: Entry = { binding: { ...binding }, available: false, busy: false, continued: false, failed: false, checking: true };
    this.entries.set(binding.runId, entry);
    try {
      const answer = await bridge.savedCheckpoint(binding.runId, binding.jobId, binding.agentId, binding.chatId);
      if (bridge === this.bridge() && this.entries.get(binding.runId) === entry) entry.available = answer?.available === true;
    } catch { /* An older or unavailable cell keeps Start again. */ }
    finally { entry.checking = false; }
    this.changed();
  }
  async resume(runId: string) {
    const entry = this.entries.get(runId), bridge = this.bridge();
    if (!entry?.available || entry.busy || !bridge) return;
    entry.available = false; entry.busy = true; this.changed();
    const b = entry.binding;
    try {
      const answer = await bridge.resumeSavedRun(b.runId, b.jobId, b.agentId, b.chatId);
      if (bridge === this.bridge() && this.entries.get(runId) === entry) {
        entry.available = answer?.waiting === true;
        entry.continued = Boolean(answer?.runId && !answer.waiting);
      }
      return answer;
    } catch (error) { entry.failed = true; throw error; }
    finally { entry.busy = false; this.changed(); }
  }
}
