// Customer-only admission writes this private record before registering/queuing the job.
// The model has no tool for it. Job text stays the customer's words; original targets
// remain the broker's authority. This record preserves names and displayed ordinals.
import { join } from 'node:path';
import type { Job, Plan } from '@tallis/contracts';
import { createExclusive, hashObject, readJson } from '@tallis/browser';
import type { ChatScope } from './chat-search.ts';
import type { RunRecord } from './runner.ts';
import { blankNumberedRequest } from './request-scope.ts';
import {lookupReceiptAllows,type SavedLookupRow,type PersonLookup,type LookupScope,type UnavailableLookupRow} from './saved-person-lookup.ts';
export { blankNumberedRequest } from './request-scope.ts';

export const NUMBERED_QUESTION = 'Which numbers from the list should I use?';
// bug-numbered-selection-recovery-range: with the one displayed list's numbers (1 to count), the question names them.
export const numberedQuestion = (count?: number): string => count && count > 0 ? `Which numbers from the list should I use (1 to ${count})?` : NUMBERED_QUESTION;
export function numberedJobId(digest: string): string { return `job_numbered_${digest.slice(0, 32)}`; }
export function isNumberedJob(job: Job): boolean { return typeof job?.id === 'string' && /^job_numbered_[a-f0-9]{32}$/.test(job.id); }
export type NumberedJobBinding = {
  job: Job;
  agentId: string;
  chatId: string;
  sourceRunId: string;
  accounts: Record<string, string>;
  rows: {number: number; name: string; url: string; lookup?:SavedLookupRow;unavailable?:UnavailableLookupRow}[];
};
export const numberedBindingPath = (root: string, id: string): string => join(root, 'continuations', 'numbered-jobs', `${id}.json`);
export function saveNumberedBinding(root: string, value: NumberedJobBinding): void {
  if (!validBinding(value, value.job)) throw new Error('Invalid numbered binding');
  const path = numberedBindingPath(root, value.job.id);
  if (!createExclusive(path, JSON.stringify({value, sha256: hashObject(value)}) + '\n')) {
    const prior = readNumberedBinding(root, value.job);
    if (!prior || hashObject(prior) !== hashObject(value)) throw new Error('Numbered binding already exists');
  }
}
export function storedNumberedBinding(root: string, id: string): NumberedJobBinding | null {
  if (!/^job_numbered_[a-f0-9]{32}$/.test(id)) return null;
  const stored = readJson<{value: NumberedJobBinding; sha256: string}>(numberedBindingPath(root, id));
  if (!stored?.value || stored.value.job?.id !== id || hashObject(stored.value) !== stored.sha256
    || !validBinding(stored.value, stored.value.job)) return null;
  return stored.value;
}
type ApprovedSelection=Pick<Plan,'jobId'|'state'|'kept'|'lines'>;
export interface NumberedResolution {plan:ApprovedSelection;priorPlan?:ApprovedSelection;scope:LookupScope;lookups:readonly PersonLookup[]}
export function readNumberedBinding(root: string, job: Job, scope?: Pick<ChatScope, 'agentId' | 'chatId'>,resolution?:NumberedResolution): NumberedJobBinding | null {
  const value = storedNumberedBinding(root, job.id);
  if (!value || !validBinding(value, job, resolution) || scope && (value.agentId !== scope.agentId || value.chatId !== (scope.chatId ?? 'c1'))) return null;
  return value;
}
function validBinding(value: NumberedJobBinding, job: Job,resolution?:NumberedResolution): boolean {
  const original=value?.job;
  if(!original)return false;
  if (!value || !job || !value.job || !isNumberedJob(job) || job.source !== 'customer'
    || typeof job.text !== 'string' || !Array.isArray(job.targets) || job.followUpOf || job.exactMessage
    || !Array.isArray(value.rows) || !value.rows.length || value.rows.length > 20 || value.rows.filter(row=>!row?.unavailable).length !== original.targets?.length
    || typeof value.agentId !== 'string' || !value.agentId || typeof value.chatId !== 'string' || !value.chatId
    || typeof value.sourceRunId !== 'string' || !value.sourceRunId
    || !value.accounts || typeof value.accounts !== 'object' || Array.isArray(value.accounts)
    || !Object.values(value.accounts).every(account => typeof account === 'string' && !!account)) return false;
  const actionable=value.rows.filter(row=>!row?.unavailable);
  if (!value.rows.every(row => {const i=actionable.indexOf(row);return row && Number.isSafeInteger(row.number) && row.number > 0
    && typeof row.name === 'string' && row.name.trim().length > 0 && row.name.length <= 80
    && typeof row.url === 'string' && (row.unavailable ? row.url===''&&!row.lookup&&row.unavailable.number===row.number&&row.unavailable.name===row.name
      &&row.unavailable.sourceRunId===value.sourceRunId&&!!row.unavailable.sourceText&&Array.isArray(row.unavailable.urls)
      &&row.unavailable.id===hashObject(Object.fromEntries(Object.entries(row.unavailable).filter(([key])=>key!=='id')))
      : row.lookup ? row.url==='' && row.lookup.number===row.number && row.lookup.name===row.name
      && row.lookup.sourceRunId===value.sourceRunId && original.targets[i]?.kind==='person' && original.targets[i].name===row.name
      && hashObject(original.targets[i].facts)===hashObject([row.lookup.company])
      && row.lookup.id===hashObject(Object.fromEntries(Object.entries(row.lookup).filter(([key])=>key!=='id')))
      && row.lookup.source.sha256===hashObject(row.lookup.source.quote)
      : original.targets[i]?.kind === 'profile_url' && original.targets[i].canonicalUrl === row.url);})) return false;
  if(!blankNumberedRequest(job.text) || new Set(value.rows.map(row=>row.lookup?.id??row.unavailable?.id??row.url)).size!==value.rows.length
    || new Set(value.rows.map(row=>row.number)).size!==value.rows.length)return false;
  if(hashObject(original)===hashObject(job))return true;
  // Original admission is immutable. Only exact approved-plan additions backed
  // by this same job's native row receipts may extend its live target array.
  if(!resolution||resolution.plan.state!=='approved'||resolution.plan.jobId!==job.id
    ||resolution.scope.jobId!==job.id||resolution.scope.agentId!==value.agentId||resolution.scope.chatId!==value.chatId
    ||resolution.scope.sourceRunId!==value.sourceRunId||resolution.scope.requestHash!==hashObject(job.text)
    ||hashObject({...job,targets:original.targets})!==hashObject(original)
    ||hashObject(job.targets.slice(0,original.targets.length))!==hashObject(original.targets))return false;
  const additions=job.targets.slice(original.targets.length);
  return additions.length>0&&new Set(additions.map(t=>hashObject(t))).size===additions.length&&additions.every(target=>target.kind==='profile_url'
    &&value.rows.some(row=>row.lookup&&resolution.lookups.some(state=>state.row.id===row.lookup!.id&&state.receipt?.target===target.canonicalUrl
      &&state.profiles[target.canonicalUrl]&&lookupReceiptAllows(state,resolution.scope,target.canonicalUrl,state.profiles[target.canonicalUrl]!.profile,state.account))
      &&[resolution.plan,resolution.priorPlan].some(plan=>plan?.state==='approved'&&plan.jobId===job.id&&plan.lines.some(line=>plan.kept?.includes(line.lineId)&&line.canonicalTarget===target.canonicalUrl&&line.name===row.name&&line.kind==='linkedin.connect'&&!line.text))));

}
export function applyNumberedBinding(rec: RunRecord, binding: NumberedJobBinding): void {
  rec.numberedListRows = binding.rows.map(row => row.number);
  rec.contactList = binding.rows.map(row => row.unavailable ? {name:row.name,urls:[...row.unavailable.urls],sourceText:row.unavailable.sourceText} : row.lookup ? {name:row.name,urls:[row.lookup.source.url],sourceText:`${row.number}. **${row.name}** Company: ${row.lookup.company}`} : {name: row.name, urls: [row.url]});
  rec.directoryLookupRows = binding.rows.flatMap(row=>row.lookup?[structuredClone(row.lookup)]:[]);
  rec.contactListSourceRunId = binding.sourceRunId;
  rec.contactListAccounts = {...binding.accounts};
  rec.originalProfileUrls = binding.rows.flatMap(row => row.url?[row.url]:[]);
  rec.selectedNamedProfiles = binding.rows.flatMap(row => row.url?[{name: row.name, url: row.url}]:[]);
  rec.originalPersonReferences = binding.rows.filter(row=>!row.unavailable).map(row => ({name: row.name, facts: row.lookup?[row.lookup.company]:[]}));
}
