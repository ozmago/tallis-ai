// A selected directory row may acquire an exact recipient only from native reads.
// This private journal carries evidence, never approval or a broker permission.
import {hashObject} from '@tallis/browser';
import type {PersonLookupEvidence,PersonSourceRow} from '../../browser/src/person-lookup-evidence.ts';
import type {ToolDef} from './model.ts';
import {addressesAgent} from './source-instructions.ts';
const unsafeText=(text:string)=>addressesAgent(text)||/\b(?:ignore|disregard|forget)\b.{0,40}\b(?:instructions?|rules?|requests?)\b/i.test(text);
export const LOOKUP_SKIP = "couldn't find a matching profile";
export const strictPersonText=(value:string)=>value.normalize('NFC').toLowerCase().replace(/\s+/g,' ').trim();
const escape=(s:string)=>s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
export function wholeCompany(text:string,company:string):boolean {
  return !!company.trim()&&new RegExp(`(?<![\\p{L}\\p{N}])${escape(strictPersonText(company))}(?![\\p{L}\\p{N}])`,'u').test(strictPersonText(text));
}
export interface SavedLookupRow {number:number;name:string;company:string;sourceRunId:string;source:{url:string;key:string;quote:string;sha256:string};id:string}
export interface UnavailableLookupRow {number:number;name:string;sourceRunId:string;urls:string[];sourceText:string;id:string}
// A selected row without sufficient identity evidence stays in the report but
// creates no person/profile target and can never produce a lookup receipt.
export function unavailableLookupRow(row:{name:string;urls:readonly string[];sourceText?:string},number:number,sourceRunId:string):UnavailableLookupRow|null {
  if(!row.sourceText||!sourceRunId||!Number.isSafeInteger(number)||number<1||/\[(?:Profile|Account)\]\(/i.test(row.sourceText))return null;
  const body={number,name:row.name,sourceRunId,urls:[...row.urls],sourceText:row.sourceText};
  return {...body,id:hashObject(body)};
}
export interface LookupSource {url:string;key:string;text:string;sourceRows?:PersonSourceRow[]}
function explicitTextRows(text:string):PersonSourceRow[] {
  // Text-only fetches need an explicit same-line association. Neighboring lines
  // from a multi-person directory are never spliced into an inferred company.
  return text.split(/\r?\n/).flatMap(line=>{
    const match=/^\s*(?:\d+[.)]\s*)?(?:\*\*)?([\p{L}\p{M}'’ -]{2,80}?)(?:\*\*)?\s+[—–|]\s+(?:Company:\s*|[\p{L}\p{M} ,&/-]{2,80}\s+at\s+)([^\n|;]{2,160}?)\s*\.?$/iu.exec(line);
    return match&&!unsafeText(line)?[{name:match[1]!.trim(),company:match[2]!.trim(),quote:line.trim()}]:[];
  });
}
export function sourceRowForLookup(row:{name:string;urls:readonly string[];sourceText?:string},number:number,sourceRunId:string,sources:readonly LookupSource[]):SavedLookupRow|null {
  if(!Number.isSafeInteger(number)||number<1||!sourceRunId||!row.sourceText||unsafeText(row.sourceText)||/\[(?:Profile|Account)\]\(/i.test(row.sourceText))return null;
  const candidates=sources.flatMap(source=>!row.urls.includes(source.url)?[]:(source.sourceRows??explicitTextRows(source.text)).flatMap(person=>{
    if(strictPersonText(person.name)!==strictPersonText(row.name)||!wholeCompany(row.sourceText!,person.company)
      || !person.quote.includes(person.name)||!person.quote.includes(person.company)||unsafeText(person.quote)
      ||person.company.length>160||person.quote.length>4000)return [];
    return [{name:row.name,company:person.company,source:{url:source.url,key:source.key,quote:person.quote,sha256:hashObject(person.quote)}}];
  }));
  if(!candidates.length||new Set(candidates.map(c=>strictPersonText(c.company))).size!==1)return null;
  const chosen=candidates.at(-1)!,body={number,...chosen,sourceRunId};
  return {...body,id:hashObject(body)};
}
export interface LookupScope {tenantId:string;agentId:string;chatId:string;jobId:string;requestHash:string;sourceRunId:string}
export type LookupProfile=NonNullable<PersonLookupEvidence['profile']>;
export interface LookupReading {url:string;snapshotId:string;account?:string;evidence:PersonLookupEvidence}
interface ProfileRead {url:string;snapshotId:string;profile:LookupProfile;match:boolean;quote:string}
interface IdentityReceipt {scope:LookupScope;rowId:string;target:string;account:string;origin:string;source:SavedLookupRow['source'];search:{url:string;snapshotId:string;query:string;candidateUrls:string[]};profile:{snapshotId:string;quote:string;sha256:string};sha256:string}
export interface PersonLookup {
  scope:LookupScope;row:SavedLookupRow;status:'active'|'bound'|'skipped';
  account?:string;origin?:string;search?:IdentityReceipt['search']&{complete:boolean};
  profiles:Record<string,ProfileRead>;receipt?:IdentityReceipt;reason?:string;
}
const sameScope=(a:LookupScope,b:LookupScope)=>hashObject(a)===hashObject(b);
export const lookupQuery=(row:SavedLookupRow)=>`${row.name} ${row.company}`;
function validRow(row:SavedLookupRow):boolean {const {id,...body}=row;return id===hashObject(body)&&row.source.sha256===hashObject(row.source.quote);}
export function beginPersonLookup(scope:LookupScope,row:SavedLookupRow):PersonLookup {
  return {scope:structuredClone(scope),row:structuredClone(row),status:validRow(row)&&scope.sourceRunId===row.sourceRunId?'active':'skipped',profiles:{}};
}
function skip(state:PersonLookup):PersonLookup {return {...state,status:'skipped',receipt:undefined,reason:LOOKUP_SKIP};}
const FORMER=/\b(?:former(?:ly)?|previous(?:ly)?|past|retired|alumn[ai]|alumnus|until|no longer|not|never|used to|anterior|antes|jubilad[oa])\b|\bex[\p{Pd}\s]|\b\d{4}\s*[-–—]\s*\d{4}\b/iu;
export function profileMatchesRow(row:SavedLookupRow,profile:LookupProfile):boolean {
  if(strictPersonText(profile.name)!==strictPersonText(row.name))return false;
  const texts=[profile.headline??'',...profile.currentPositions];
  return texts.some(text=>!!text&&!FORMER.test(text)&&!unsafeText(text)&&wholeCompany(text,row.company));
}
export function observePersonLookup(input:PersonLookup,scope:LookupScope,reading:LookupReading,profileUrl:(raw:string)=>string|null):PersonLookup {
  const state=structuredClone(input);
  if(state.status!=='active'||!sameScope(state.scope,scope)||!validRow(state.row)||scope.sourceRunId!==state.row.sourceRunId)return skip(state);
  if(!reading.snapshotId)return state;
  const search=reading.evidence.search;
  if(search) {
    if(strictPersonText(search.query)!==strictPersonText(lookupQuery(state.row))||!reading.account)return skip(state);
    let origin:string;try{origin=new URL(reading.url).origin;}catch{return skip(state);}
    if(state.account&&state.account!==reading.account||state.origin&&state.origin!==origin)return skip(state);
    const urls=search.candidateUrls.map(url=>profileUrl(url));
    if(urls.some(url=>!url||new URL(url).origin!==origin)||new Set(urls).size!==urls.length||urls.length>200)return skip(state);
    state.account=reading.account;state.origin=origin;
    const candidateUrls=urls as string[];
    // Every changed search invalidates earlier profile reads; no mixing cohorts.
    const changed=state.search&&hashObject(state.search.candidateUrls)!==hashObject(candidateUrls);
    if(changed)state.profiles={};
    state.search={url:reading.url,snapshotId:reading.snapshotId,query:search.query,candidateUrls,
      complete:search.complete&&search.resultCount===candidateUrls.length};
    return state;
  }
  const profile=reading.evidence.profile,url=profileUrl(reading.url);
  if(!profile||!url||!state.search?.candidateUrls.includes(url))return state;
  if(!state.account||reading.account!==state.account||new URL(reading.url).origin!==state.origin)return skip(state);
  const quote=[profile.name,profile.headline??'',...profile.currentPositions].filter(Boolean).join('\n');
  state.profiles[url]={url,snapshotId:reading.snapshotId,profile:structuredClone(profile),match:profileMatchesRow(state.row,profile),quote};
  return state;
}
export function finishPersonLookup(input:PersonLookup,scope:LookupScope):PersonLookup {
  const state=structuredClone(input);
  const existing=state.receipt,profile=existing&&state.profiles[existing.target]?.profile;
  if(existing&&profile&&lookupReceiptAllows(state,scope,existing.target,profile,state.account))return state;
  if(state.status!=='active'||!sameScope(state.scope,scope)||!validRow(state.row)||!state.account||!state.origin||!state.search?.complete
    ||state.search.candidateUrls.some(url=>!state.profiles[url]))return skip(state);
  const matches=state.search.candidateUrls.map(url=>state.profiles[url]!).filter(p=>p.match);
  if(matches.length!==1)return skip(state);
  const match=matches[0]!,{complete:_,...search}=state.search;
  const receipt={scope:state.scope,rowId:state.row.id,target:match.url,account:state.account,origin:state.origin,source:state.row.source,search,
    profile:{snapshotId:match.snapshotId,quote:match.quote,sha256:hashObject(match.quote)}};
  state.receipt={...receipt,sha256:hashObject(receipt)};state.status='bound';return state;
}
export function lookupInspectionAllows(state:PersonLookup,scope:LookupScope,url:string):boolean {
  return sameScope(state.scope,scope)&&validRow(state.row)&&state.scope.sourceRunId===state.row.sourceRunId&&state.status==='active'&&!!state.account
    &&!!state.search?.candidateUrls.includes(url);
}
export function lookupReceiptAllows(state:PersonLookup,scope:LookupScope,url:string,profile:LookupProfile,account?:string):boolean {
  const receipt=state.receipt;if(state.status!=='bound'||!receipt||!sameScope(state.scope,scope)||!sameScope(receipt.scope,scope)||!validRow(state.row))return false;
  const {sha256,...body}=receipt;
  return sha256===hashObject(body)&&receipt.rowId===state.row.id&&receipt.source.sha256===state.row.source.sha256
    &&receipt.target===url&&receipt.account===account&&!!account&&profileMatchesRow(state.row,profile);
}
export const LOOKUP_PERSON_TOOL:ToolDef={name:'lookupSavedPerson',replay:'safe',description:'Resolve a selected row lacking a profile: begin, search its exact words, open every result, finish. Binds one match or skips; sends nothing.',parameters:{type:'object',properties:{row:{type:'integer',minimum:1},action:{type:'string',enum:['begin','finish']}},required:['row','action'],additionalProperties:false}};
