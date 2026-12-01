// Host-written metadata only. Missing metadata does not interrupt a job or invent a switch.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
export interface ExitEntry { at: string; exit: string; ip?: string; seq?: number }
export interface ExitRecord { startedAt: string; exitLog?: ExitEntry[]; exitCursor?: number }
export function refreshExit(root: string, rec: ExitRecord): void {
  let events: ExitEntry[] = [];
  try {
    const data = JSON.parse(readFileSync(join(root, 'connection/exit.json'), 'utf8'));
    if (Array.isArray(data.events)) events = data.events.filter((e: ExitEntry) => e && Number.isSafeInteger(e.seq) && e.seq! > 0 &&
      typeof e.at === 'string' && Number.isFinite(Date.parse(e.at)) && /^(direct|aws-[A-Z]{2})$/.test(e.exit) &&
      typeof e.ip === 'string' && /^\d{1,3}(\.\d{1,3}){3}$/.test(e.ip));
  } catch { /* non-AWS cells have no host monitor */ }
  if (!rec.exitLog) {
    const last = events.at(-1);
    rec.exitLog = [{ ...(last ?? { exit: 'direct' }), at: rec.startedAt }];
    if (last) rec.exitCursor = last.seq;
    return;
  }
  for (const e of events) {
    if ((e.seq ?? 0) <= (rec.exitCursor ?? 0) || Date.parse(e.at) < Date.parse(rec.startedAt)) continue;
    const last = rec.exitLog.at(-1);
    if (last?.exit !== e.exit || last?.ip !== e.ip) rec.exitLog.push(e);
    rec.exitCursor = e.seq;
  }
}
export function exitChangedLine(rec: ExitRecord, language?: string | null): string | null {
  if ((rec.exitLog?.length ?? 0) < 2) return null;
  return language === 'es' ? 'Tu conexión ha cambiado; si una página lo pide, vuelve a iniciar sesión.'
    : 'Your connection changed; sign in again if a site asks.';
}
