// Written only by authenticated cell admission; the model has no writer for this record.
import { join } from 'node:path';
import type { Job } from '@tallis/contracts';
import { createExclusive, hashObject, readJson } from '@tallis/browser';
import type { PageReadBinding } from '../../browser/src/read-binding.ts';
import { refersToPagePdf, isFileTool } from './files/tools.ts';
import type { ChatScope } from './chat-search.ts';
export interface SelectedPageRead { job: Job; request: string; agentId: string; chatId: string; page: PageReadBinding }
export const selectedPageTool = (name: string): boolean => isFileTool(name) || ['navigate','snapshot','needBrowser','finish'].includes(name);
const pathOf = (root: string, id: string) => join(root, 'continuations', 'selected-page-reads', `${id}.json`);
const jobId = (id: string) => /^job_[A-Za-z0-9_-]+$/.test(id);
export function selectedPageJobText(request: string, url: string): string {
  return `${request}\n\nSelected page URL (from the customer's browser): ${url}\nOpen that URL in your own browser tab under normal read authority before saving it as a PDF.`;
}
function valid(value: SelectedPageRead, job: Job): boolean {
  if (!value || !value.job || !job || !Array.isArray(job.targets) || !jobId(job.id) || job.source !== 'customer' || job.targets.length || job.followUpOf || job.exactMessage
    || !value.agentId || !value.chatId || typeof value.request !== 'string' || !refersToPagePdf(value.request) || !value.page
    || typeof value.page.sourceTargetId !== 'string' || !value.page.sourceTargetId || !/^[a-f0-9]{64}$/.test(value.page.sessionHash)
    || typeof value.page.contextId !== 'string' || !(value.page.account === null || typeof value.page.account === 'string' && !!value.page.account)
    || hashObject(value.job) !== hashObject(job) || job.text !== selectedPageJobText(value.request, value.page.url)) return false;
  try { const url = new URL(value.page.url); return /^https?:$/.test(url.protocol) && !url.username && !url.password; } catch { return false; }
}
export function saveSelectedPageRead(root: string, value: SelectedPageRead): void {
  if (!valid(value, value.job)) throw new Error('Invalid selected-page read binding');
  if (!createExclusive(pathOf(root, value.job.id), JSON.stringify(value) + '\n')) {
    const prior = readSelectedPageRead(root, value.job);
    if (!prior || hashObject(prior) !== hashObject(value)) throw new Error('Selected-page binding already exists');
  }
}
export function readSelectedPageRead(root: string, job: Job, scope?: Pick<ChatScope,'agentId'|'chatId'>): SelectedPageRead | null {
  if (typeof root !== 'string' || !root || !job || !jobId(job.id)) return null;
  const value = readJson<SelectedPageRead>(pathOf(root, job.id));
  if (!value || !valid(value, job) || scope && (value.agentId !== scope.agentId || value.chatId !== (scope.chatId ?? 'c1'))) return null;
  return value;
}
