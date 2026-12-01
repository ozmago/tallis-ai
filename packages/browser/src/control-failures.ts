// LC5: confirmed failures of ordinary controls, per job; outwardAction never uses this journal.
import { join } from "node:path";
import type { Page } from "playwright-core";
import type { PageElement } from "@tallis/contracts";
import { readJson, sha256, writeJsonDurable } from "./util.ts";

export const CONTROL_FAILED_TWICE = "That control failed twice; use the rows already on the page and say the order is not checked. Return to the list first if needed.";

export class ControlFailures {
  private readonly path: string;
  private memory: Record<string, number> = {};
  private unavailable = false;
  private storageFailed(error: unknown): void {
    if (!this.unavailable) console.warn("control-failures journal unavailable; continuing in memory", (error as NodeJS.ErrnoException)?.code ?? "unknown");
    this.unavailable = true;
  }
  constructor(stateRoot: string, jobId: string) {
    this.path = join(stateRoot, "runs", "control-failures", `${sha256(jobId)}.json`);
  }
  key(action: "click" | "type", el: PageElement, pageUrl: string, text?: string, occurrence = 0): string {
    // Links retain identity when their failed destination renders the same control again.
    // Buttons on different pages and same-fingerprint siblings stay separate, like snapshot refs.
    // Values and identity are only hashed.
    const scope = el.href ? new URL(el.href, pageUrl).href : pageUrl;
    return sha256(JSON.stringify([action, scope, el.fingerprint, occurrence, text ?? null]));
  }
  destinationKey(url: string, document = false): string {
    try { const parsed = new URL(url); if (document) parsed.hash = ""; url = parsed.href; } catch { /* navigation validates invalid addresses */ }
    return sha256(JSON.stringify(["destination", document ? "document" : "route", url]));
  }
  count(key: string): number { return this.counts()[key] ?? 0; }
  blocked(key: string): boolean { return this.count(key) >= 2; }
  failed(key: string): void {
    const counts = this.counts();
    counts[key] = Math.min(2, (counts[key] ?? 0) + 1);
    this.memory = counts;
    if (!this.unavailable) {
      try { writeJsonDurable(this.path, counts); } catch (error) { this.storageFailed(error); }
    }
  }
  private counts(): Record<string, number> {
    if (!this.unavailable) {
      try { this.memory = readJson<Record<string, number>>(this.path) ?? this.memory; } catch (error) { this.storageFailed(error); }
    }
    return this.memory;
  }
}

// Only visible error alerts/headings, never arbitrary item text. Reuse the generic failure vocabulary
// already used by sign-in observation; an alert announcing success does not count as a failure.
export async function controlError(page: Page): Promise<string> {
  return page.locator('[role="alert"], h1, h2, [role="heading"]').evaluateAll((elements) => {
    const error = /\b(?:error|failed|failure|something went wrong|not found|page does not exist|404|500|forbidden|access denied)\b|algo sali[oó] mal|no encontrad|erreur|fehler|errore|fout/i;
    return elements.filter((e) => {
      const r = e.getBoundingClientRect();
      const s = getComputedStyle(e);
      return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none";
    }).map((e) => (e.textContent ?? "").replace(/\s+/g, " ").trim()).filter((text) => error.test(text)).join("\n").slice(0, 2000);
  }).catch(() => "");
}
