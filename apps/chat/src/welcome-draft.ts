// A welcome interrupted by a reload keeps its answers in this tab, for this signed-in session only.
// The scope is a digest, never the credential. Storage/crypto denial leaves the existing in-memory flow working.
import { newWelcome, WELCOME_QUESTIONS, type WelcomeState } from "./onboarding";
const KEY = "tallis.welcomeDraft.v1";
const FIELDS = ["role", "target", "place", "helpWith"] as const;
export class WelcomeDraft {
  private constructor(private storage: Storage, private scope: string) {}
  static async open(session: string | null): Promise<WelcomeDraft | null> {
    if (!session) return null;
    try {
      const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(session));
      const scope = Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
      return new WelcomeDraft(globalThis.sessionStorage, scope);
    } catch { return null; }
  }
  static forgetTab() {
    try { globalThis.sessionStorage.removeItem(KEY); } catch { /* storage is optional */ }
  }
  restore(): WelcomeState | null {
    const welcome = newWelcome();
    try {
      const raw = this.storage.getItem(KEY);
      if (!raw) return null;
      const draft = JSON.parse(raw);
      if (draft?.scope !== this.scope) { this.storage.removeItem(KEY); return null; }
      if (!Number.isInteger(draft.step) || draft.step < 0 || draft.step >= WELCOME_QUESTIONS.length
        || !FIELDS.every((field) => typeof draft[field] === "string" && draft[field].length <= 300)) {
        this.clear(); return null;
      }
      welcome.step = draft.step;
      for (const field of FIELDS) welcome[field] = draft[field];
    } catch { return null; /* damaged or unavailable storage: keep the chat usable */ }
    return welcome;
  }
  save(welcome: WelcomeState) {
    try {
      this.storage.setItem(KEY, JSON.stringify({ scope: this.scope,
        step: Math.min(welcome.step, WELCOME_QUESTIONS.length - 1),
        ...Object.fromEntries(FIELDS.map((field) => [field, welcome[field].slice(0, 300)])) }));
    } catch { /* storage is optional; the current page keeps the answers */ }
  }
  clear() {
    try {
      // An older request must not remove a newer signed-in session's draft.
      const draft = JSON.parse(this.storage.getItem(KEY) ?? "null");
      if (draft?.scope === this.scope) this.storage.removeItem(KEY);
    } catch { /* unavailable storage */ }
  }
}
