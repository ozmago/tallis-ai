import type {Observation} from './authority-observations.ts';
import {savedListTargets} from './plan.ts';
import {sameReadTarget} from './read-authority.ts';
import {addressesAgent,sourceEvidenceText} from './source-instructions.ts';
import {urlsIn} from './keep-going.ts';

// A displayed source note proves only that this name occurred on a read page.
// It is never a numbered/bulleted recipient and carries no actor fit claims.
const clean=(text:string)=>text.normalize('NFC').replace(/[\p{Cc}\p{Cf}]+/gu,' ').replace(/\s+/g,' ').trim();
const sameName=(a:string,b:string)=>clean(a).toLocaleLowerCase()===clean(b).toLocaleLowerCase();
const escape=(text:string)=>clean(text).replace(/[\\`*_{}\[\]()<>#~|]/g,'\\$&');
const hasName=(text:string,name:string)=>new RegExp(`(?:^|[^\\p{L}\\p{N}])${clean(name).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}(?=$|[^\\p{L}\\p{N}])`,'iu').test(clean(text));
function destination(raw:string):string|undefined {
 try{
  const u=new URL(raw);
  if(!['http:','https:'].includes(u.protocol)||u.username||u.password||/[\p{Cc}\p{Cf}\s]/u.test(raw))return;
  return u.href.replace(/[()<>"'`\\]/g,c=>encodeURIComponent(c));
 }catch{return;}
}
function selectedBlocks(summary:string):{name:string;urls:string[]}[]{
 const blocks:string[]=[];let current='';
 const flush=()=>{if(current)blocks.push(current);current='';};
 for(const line of summary.slice(0,32000).split('\n')){
  if(!line.trim()){flush();continue;}
  if(/\*\*[^*\n]+\*\*/.test(line)){flush();current=line;}
  else if(current)current+='\n'+line;
 }
 flush();
 return blocks.slice(0,50).flatMap(block=>{
  const marked=[...block.matchAll(/\*\*([^*\n]{1,300})\*\*/g)];
  if(marked.length!==1||addressesAgent(block))return [];
  const raw=marked[0]![1]!,linked=/^\[([^\]]+)\]\(https?:\/\/[^\s)]+\)$/.exec(raw);
  const name=clean(linked?.[1]??raw),words=name.match(/[\p{L}\p{M}]+/gu)??[];
  if(!name||name.length>80||words.length<1||words.length>6||/[:?!\d]/u.test(name))return [];
  const urls=[...new Set(urlsIn(block))].filter(url=>!!destination(url));
  return urls.length?[{name,urls}]:[];
 });
}
export function candidateEvidenceNotes(summary:string,sources:readonly Observation[],keptSummary=''):{text:string;hasCandidates:boolean}{
 const selected=selectedBlocks(summary),kept=savedListTargets([keptSummary]),notes:string[]=[],seen:string[]=[];
 let size=0;
 for(const row of selected){
  if(kept.some(p=>sameName(p.name,row.name))||seen.some(name=>sameName(name,row.name)))continue;
  // An addressed page cannot prove whether a later declarative line is data
  // or a continuation of that instruction. Keep this optional note fail-closed.
  const page=sources.find(source=>!source.text.split(/\r?\n/).some(addressesAgent)
   &&destination(source.url)&&row.urls.some(url=>sameReadTarget(url,source.url))
   &&!sources.some(next=>next.step>source.step&&sameReadTarget(next.url,source.url)&&(!next.partial||next.key===source.key))
   &&sourceEvidenceText(source.text).split(/\r?\n/).some(line=>!addressesAgent(line)&&hasName(line,row.name)
    &&!selected.some(other=>!sameName(other.name,row.name)&&hasName(line,other.name))));
  if(!page)continue;
  const note=`> **${escape(row.name)}** [Evidence](${destination(page.url)!})\n> Not yet confirmed: fit for your request.`;
  if(size+note.length>8000)break;
  seen.push(row.name);notes.push(note);size+=note.length+2;
 }
 return {text:notes.join('\n\n'),hasCandidates:selected.length>0};
}
