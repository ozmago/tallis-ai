// What a run keeps of its siteRead results across turns (turns are stateless, like the web results): the
// newest results up to a character budget; an older one that no longer fits leaves one line saying it was
// read and can be read again. Each result is already inside its own untrusted-content envelope.
export const SITE_RESULTS_MAX_CHARS = 60_000;

export interface SiteEntry { step: number; resource: string; text: string }
// readOnly: the run has read site text, so from then on only siteRead and finish run (review f4).
export interface SiteState { reads: number; results: SiteEntry[]; readOnly?: boolean }

export const emptySiteState = (): SiteState => ({ reads: 0, results: [] });
export function siteStateOf(old: unknown): SiteState {
  const o = (old ?? {}) as Partial<SiteState>;
  return { reads: o.reads ?? 0, results: Array.isArray(o.results) ? o.results : [], ...(o.readOnly ? { readOnly: true } : {}) };
}

export function addSiteResult(state: SiteState, entry: SiteEntry): void {
  state.results.push(entry);
  // Keep at most 30 entries on disk; the oldest are only index lines by then.
  if (state.results.length > 30) state.results.splice(0, state.results.length - 30);
}

export function renderSiteResults(state: SiteState | undefined, maxChars = SITE_RESULTS_MAX_CHARS): string {
  if (!state || state.results.length === 0) return "";
  const shown: string[] = [];
  const dropped: string[] = [];
  let used = 0;
  for (let i = state.results.length - 1; i >= 0; i--) {
    const r = state.results[i]!;
    const block = `[s${r.step} siteRead ${r.resource}]\n${r.text}`;
    if (i === state.results.length - 1 || used + block.length <= maxChars) {
      shown.unshift(block);
      used += block.length;
    } else {
      dropped.unshift(`[s${r.step} siteRead ${r.resource}] no longer shown; read it again if you need it`);
    }
  }
  return `SITE RESULTS (newest last):\n${[...dropped, ...shown].join("\n\n")}`;
}
