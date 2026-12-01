// fix-chat-phone QA2 (2026-10-14; Jev 1.0: history entries): the phone's Back closes what is open (a dialog, a menu, the
// drawer, Point, the browser screen, another screen of the app) before it leaves Tallis. Each open layer holds one
// history entry; the entry's state says how many layers it stands for, so Back (a lower count) closes the top ones, a
// layer closed on the screen takes its entry back, and Forward reopens what can be reopened (the browser screen).
export type Layer = { key: string; close(): void };
type Entry = { tallisDepth?: number; tallisKey?: string } & Record<string, unknown>;
type Hist = Pick<History, "state" | "pushState" | "replaceState" | "go">;

export class BackStack {
  private pending = false;   // a history.go of our own is on its way: its popstate is not a Back
  constructor(private history: Hist, private layers: () => readonly Layer[], private reopen: (key: string) => boolean) {}
  private state(): Entry { const state = this.history.state as Entry | null; return state && typeof state === "object" ? state : {}; }
  private depth() { const depth = this.state().tallisDepth; return typeof depth === "number" && depth > 0 ? depth : 0; }
  // After each render: the history holds one entry per open layer.
  sync() {
    if (this.pending) return;
    const open = this.layers(), depth = this.depth();
    try {
      if (open.length > depth) for (let i = depth; i < open.length; i++) this.history.pushState({ ...this.state(), tallisDepth: i + 1, tallisKey: open[i].key }, "");
      else if (open.length < depth) { this.pending = true; this.history.go(open.length - depth); }
      else if (depth > 0 && this.state().tallisKey !== open[depth - 1].key) this.history.replaceState({ ...this.state(), tallisKey: open[depth - 1].key }, "");
    } catch { this.pending = false; /* no history */ }
  }
  // popstate: Back closes the layers above the entry's count; Forward reopens one it can, else goes back again.
  popped() {
    if (this.pending) { this.pending = false; this.sync(); return; }
    const open = this.layers(), depth = this.depth();
    if (depth < open.length) for (const layer of open.slice(depth).reverse()) layer.close();
    else if (depth > open.length && !(depth === open.length + 1 && this.reopen(String(this.state().tallisKey ?? "")))) {
      try { this.pending = true; this.history.go(open.length - depth); } catch { this.pending = false; }
    }
  }
}
