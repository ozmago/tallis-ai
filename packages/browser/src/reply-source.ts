// Reader-owned provenance for a reply link whose separate composer omits source headers.
// It supplies facts, never permission: the broker still matches the original request.
import type { Page } from 'playwright-core';
import { readJson, sha256, writeJsonDurable } from './util.ts';
export interface ReplySource { sourceUrl: string; destinationUrl: string; sender: string; subject: string; recipient: string; accountSha256: string }
async function observe(page: Page) {
  return page.evaluate(() => {
    const visible = (el: Element) => el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && el.getBoundingClientRect().width > 0;
    const rendered = (el: Element) => !visible(el) || [...el.querySelectorAll('*')].some(c=>c.textContent?.trim() && !visible(c)) ? null : (el as HTMLElement).innerText.trim();
    const accountLabels=[...document.querySelectorAll('header,nav')].map(el=>rendered(el) ?? '');
    const named=accountLabels.flatMap(text=>text.split('\n').map(line=>/^(?:signed in as|account:)\s*(.{1,512})$/i.exec(line.trim())?.[1]).filter((s):s is string=>!!s));
    const emails=[...new Set(accountLabels.flatMap(text=>text.match(/[^\s<>]+@[^\s<>]+\.[a-z]{2,}/gi) ?? []).map(s=>s.toLowerCase()))];
    const account=named.length===1?named[0]:emails.length===1?emails[0]:undefined;
    const main=document.querySelector('main,[role=main]');
    if(!main)return {account};
    const headings=[...main.querySelectorAll('h1')].map(rendered).filter((s):s is string=>s!==null);
    const senders=[...main.querySelectorAll(':scope > p')].map(el=>/^From\s+(.+?)\s*<([^<>\s]+@[^<>\s]+)>\s*(?:[·|]|$)/i.exec(rendered(el) ?? '')).filter(Boolean);
    if(headings.length!==1||senders.length!==1)return {account};
    const sourceUrl=location.href;
    const destinations=[...main.querySelectorAll('a[href]')].filter(el=>/^reply\b/i.test(rendered(el) ?? '')).flatMap(el=>{
      try {const u=new URL(el.getAttribute('href')!,sourceUrl);return u.origin===location.origin?[u.href]:[];}catch{return [];}
    });
    return {account,sourceUrl,sender:senders[0]![1]!,recipient:senders[0]![2]!.toLowerCase(),subject:headings[0]!,destinations};
  }).catch(()=>null);
}
export class ReplySources {
  private path: string;
  private jobSha256: string;
  constructor(path: string, jobSha256: string) { this.path=path;this.jobSha256=jobSha256; }
  private load(): ReplySource[] {
    let state;try{state=readJson<{jobSha256:string;sources:ReplySource[];ambiguous?:string[]}>(this.path);}catch{return [];}
    if(state?.jobSha256!==this.jobSha256||!Array.isArray(state.sources))return [];
    return state.sources.filter(s=>s && ['sourceUrl','destinationUrl','sender','subject','recipient','accountSha256'].every(k=>typeof s[k as keyof ReplySource]==='string')).slice(-32);
  }
  private ambiguous(): string[] {try{const state=readJson<{jobSha256:string;ambiguous?:string[]}>(this.path);return state?.jobSha256===this.jobSha256 && Array.isArray(state.ambiguous)?state.ambiguous:[];}catch{return [];}}
  async remember(page: Page): Promise<void> {
    const facts=await observe(page);
    if(!facts?.account||!facts.sourceUrl||!facts.sender||!facts.subject||!facts.recipient||!facts.destinations?.length || facts.sender.length>512 || facts.subject.length>2048 || facts.sourceUrl.length>4096 || facts.recipient.length>320)return;
    const sources=this.load(), ambiguous=this.ambiguous();let changed=false;
    for(const destinationUrl of facts.destinations.slice(0,8)){
      if(ambiguous.includes(destinationUrl))continue;
      const next={sourceUrl:facts.sourceUrl,destinationUrl,sender:facts.sender,subject:facts.subject,recipient:facts.recipient,accountSha256:sha256(facts.account)};
      const existing=sources.find(s=>s.destinationUrl===destinationUrl);
      // An ambiguous reply destination is not evidence of either source.
      if(existing && (existing.sourceUrl!==next.sourceUrl || existing.recipient!==next.recipient || existing.subject!==next.subject)) {
        sources.splice(sources.indexOf(existing),1);ambiguous.push(destinationUrl);changed=true;continue;
      }
      if(existing && JSON.stringify(existing)===JSON.stringify(next))continue;
      if(existing)sources.splice(sources.indexOf(existing),1);
      sources.push(next);changed=true;
    }
    if(changed)writeJsonDurable(this.path,{jobSha256:this.jobSha256,sources:sources.slice(-32),ambiguous:ambiguous.slice(-32)});
  }
  async forPage(page: Page): Promise<ReplySource | undefined> {
    const sources=this.load();if(!sources.length || this.ambiguous().includes(page.url()))return;
    const facts=await observe(page);if(!facts?.account)return;
    const accountSha256=sha256(facts.account);
    return sources.find(s=>s.destinationUrl===page.url() && s.accountSha256===accountSha256);
  }
}
