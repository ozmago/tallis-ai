// google-connect lane: what a run keeps of its accountRead results across turns (like site/results.ts): the newest
// results up to a character budget; an older one leaves a line saying it can be read again. Each result is already
// inside its own untrusted-content envelope.
export const ACCOUNT_RESULTS_MAX_CHARS = 60_000;

export interface AccountEntry { step: number; resource: string; text: string }
// readOnly: the run has read account text, so from then on only the account tools, the connect card and finish run.
export interface AccountState { reads: number; results: AccountEntry[]; readOnly?: boolean; cards?: number }   // cards: change cards shown

export function accountStateOf(old: unknown): AccountState {
  const o = (old ?? {}) as Partial<AccountState>;
  return { reads: o.reads ?? 0, results: Array.isArray(o.results) ? o.results : [], ...(o.readOnly ? { readOnly: true } : {}), ...(o.cards ? { cards: o.cards } : {}) };
}

export function addAccountResult(state: AccountState, entry: AccountEntry): void {
  state.results.push(entry);
  if (state.results.length > 30) state.results.splice(0, state.results.length - 30);
}

export function renderAccountResults(state: AccountState | undefined, maxChars = ACCOUNT_RESULTS_MAX_CHARS): string {
  if (!state || state.results.length === 0) return "";
  const shown: string[] = [];
  const dropped: string[] = [];
  let used = 0;
  for (let i = state.results.length - 1; i >= 0; i--) {
    const r = state.results[i]!;
    const block = `[s${r.step} accountRead ${r.resource}]\n${r.text}`;
    if (i === state.results.length - 1 || used + block.length <= maxChars) {
      shown.unshift(block);
      used += block.length;
    } else {
      dropped.unshift(`[s${r.step} accountRead ${r.resource}] no longer shown; read it again if you need it`);
    }
  }
  return `ACCOUNT RESULTS (newest last):\n${[...dropped, ...shown].join("\n\n")}`;
}
