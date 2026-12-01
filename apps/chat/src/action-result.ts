// Outcome-first finish projection. Never read model prose to establish a completed action.
import type { ChatRow, Receipt, ProofView, OutwardKind, EndReport } from './types';
import { actionTarget } from '../../../packages/broker/src/action-target.ts';
import { t } from './i18n.ts';

export function receiptIsDone(receipt: Receipt, proof?: ProofView | null): boolean {
  return receipt.state === 'done' && (receipt.settledBy === 'customer' || !!proof && proof.attemptId === receipt.attemptId
    || receipt.kind === 'phone.call' && (receipt.evidence?.length ?? 0) > 0);
}

type End = Extract<ChatRow, { kind: 'run_ended' }>;
export type ActionResult = { done: number; notDone: number; unknown: number; skipped: number; unfinished: boolean; unconfirmed: boolean };
type Bucket = 'done' | 'not_done' | 'unknown' | 'skipped';
export type ActionItem = {state:Bucket;kind?:OutwardKind;target?:string;lineId?:string;name?:string;receiptId?:string;attemptId?:string;proofId?:string;why?:EndReport['skipped'][number]['why'];note?:string};
export function actionItems(rows: readonly ChatRow[], runId: string): ActionItem[] {
  const receipts = rows.filter((r): r is Extract<ChatRow, {kind:'receipt'}> => r.kind === 'receipt' && r.runId === runId);
  const report = rows.find((r): r is Extract<ChatRow, {kind:'report'}> => r.kind === 'report' && r.report.runId === runId)?.report;
  const items = new Map<string, ActionItem>();
  const priority = {skipped:0,not_done:1,done:2,unknown:3};
  const keyOf=(item:{kind?:string;target?:string;lineId?:string},fallback:string)=>item.lineId ? `line:${item.lineId}` : fallback;
  const add=(key:string,state:Bucket,item:Omit<ActionItem,'state'>)=>{
    const was=items.get(key);
    if(!was || priority[state]>priority[was.state])items.set(key,{...item,state});
  };
  // First settle attempts; an older unknown cannot survive its later customer/recheck answer.
  const latest=new Map<string,typeof receipts[number]>();
  for(const row of receipts)latest.set(row.receipt.attemptId || row.receipt.id,row);
  const receiptIds=new Set(receipts.map(row=>row.receipt.id));
  const attemptIds=new Set(latest.keys());
  for(const row of latest.values()){
    const r=row.receipt;
    const named=[...(report?.done ?? []),...(report?.unknown ?? []),...(report?.skipped ?? [])].find(x=>x.kind===r.kind && x.target===r.target && (!x.lineId || x.lineId===r.plan?.lineId));
    const item={kind:r.kind,target:r.target,lineId:r.plan?.lineId,name:named?.name,receiptId:r.id,attemptId:r.attemptId,proofId:row.proof?.proofId};
    const state=r.state==='done' ? (receiptIsDone(r,row.proof) ? 'done' : 'unknown') : r.state==='not_done' ? 'not_done' : 'unknown';
    add(keyOf(item,`attempt:${r.attemptId || r.id}`),state,item);
  }
  for(const item of report?.done ?? [])if(!receiptIds.has(item.receiptId))add(keyOf(item,`receipt:${item.receiptId}`),item.proofId ? 'done' : 'unknown',item);
  for(const item of report?.unknown ?? [])if(!attemptIds.has(item.attemptId))add(keyOf(item,`attempt:${item.attemptId}`),'unknown',item);
  for(const [index,item] of (report?.skipped ?? []).entries()){
    // Report skips can repeat a receipt or an already-settled plan line. They never add an item.
    const matching=[...items].find(([key,value])=> key===keyOf(item,`skip:${index}`) || (!item.lineId && item.target && value.target && actionTarget(value.target)===actionTarget(item.target) && (!item.kind || value.kind===item.kind)));
    add(matching?.[0] ?? keyOf(item,`skip:${index}`),item.why==='not_done' ? 'not_done' : 'skipped',item);
  }
  return [...items.values()];
}
export function actionResult(rows: readonly ChatRow[], end: End): ActionResult | null {
  const items=actionItems(rows,end.runId);
  const unfinished=end.state!=='done';
  // A skipped source is not an outward action; keep the host-confirmed partial read answer visible.
  if (end.readResult && end.outward!=='unknown' && items.every(item=>item.state==='skipped' && !item.kind && !item.lineId)
    && !rows.some(row=>(row.kind==='receipt'||row.kind==='approval'||row.kind==='plan') && row.runId===end.runId)) return null;
  const hasActions=items.length>0 || rows.some(r=>(r.kind==='approval'||r.kind==='plan')&&r.runId===end.runId);
  if(!hasActions && (!unfinished || end.sourcesUnread && end.outward!=='unknown'))return null;
  const values=items.map(item=>item.state);
  return {done:values.filter(s=>s==='done').length,notDone:values.filter(s=>s==='not_done').length,
    unknown:values.filter(s=>s==='unknown').length,skipped:values.filter(s=>s==='skipped').length,
    unfinished,unconfirmed:end.outward==='unknown'};
}
// `continued`: a later run of the same job goes on with the not-done ones (bug-continuation-reads-as-failure): the line
// reads as a checkpoint ("Done 14 · The other 6 continue below"; with none done, only the second part).
export function actionResultLine(result: ActionResult, { continued = false }: { continued?: boolean } = {}): string {
  const parts = continued && result.notDone && !result.done ? [] : [t('chat.finish.done', result.done)];
  if (result.notDone) parts.push(continued ? t('chat.finish.continued', result.notDone) : t('chat.finish.notDone', result.notDone));
  if (result.skipped) parts.push(t('chat.finish.skipped', result.skipped));
  if (result.unknown) parts.push(t('chat.finish.check', result.unknown));
  else if (result.unconfirmed) parts.push(t('chat.finish.unconfirmed'));
  if (parts.length === 1 && result.unfinished && !(continued && result.notDone)) parts.push(t('chat.finish.unfinished'));
  return parts.join(' · ');
}

// PF1: only a failed local save with no outward result uses the plain, visible failure line.
export function plainSaveFailure(end: End, result: ActionResult | null): boolean {
  return end.state === 'not_done' && /^Not saved:/.test(end.summary)
    && (!result || (!result.done && !result.notDone && !result.unknown && !result.skipped && !result.unconfirmed));
}
