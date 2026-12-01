// Native, read-only facts from one accessibility revision. No model arguments and
// no authority: the agent separately binds these facts to a selected source row.
import type {AriaNode} from './aria.ts';
import {profilePageUrl} from './read-scope.ts';
export interface PersonSourceRow {name:string;company:string;quote:string}
export interface PersonLookupEvidence {
  sourceRows:PersonSourceRow[];
  search?:{query:string;resultCount:number|null;candidateUrls:string[];complete:boolean};
  profile?:{name:string;headline?:string;currentPositions:string[]};
}
const clean=(text:string)=>text.normalize('NFC').replace(/\s+/g,' ').trim();
const omitted=new Set(['navigation','complementary','dialog','banner','contentinfo']);
const groups=new Set(['article','listitem','row']);
const textOf=(node:AriaNode|string):string=>typeof node==='string'?clean(node):node.ariaHidden?'':clean(node.name||node.text||(node.children??[]).map(textOf).join(' '));
function visible(nodes:readonly (AriaNode|string)[],includeChrome=false):AriaNode[] {
  return nodes.flatMap(node=>typeof node==='string'||node.ariaHidden||!includeChrome&&omitted.has(node.role)?[]:[node,...visible(node.children??[],includeChrome)]);
}
function blocks(node:AriaNode):string[] {
  const out:string[]=[];
  for(const child of node.children??[]) {
    if(typeof child==='string'){if(clean(child))out.push(clean(child));continue;}
    if(child.ariaHidden||omitted.has(child.role))continue;
    if(['paragraph','heading','term','definition','link','text','statictext'].includes(child.role))out.push(textOf(child));
    else out.push(...blocks(child));
  }
  return out.filter(Boolean);
}
// A title such as "Current Affairs Editor" is not a current-employment marker.
const CURRENT=/^(?:(?:[\p{L}.]+\s+)?\d{4}\s*(?:[-–—]|to|a)\s*)?(?:present|current|now|actualidad|presente)(?:\s*[·•|]\s*\d+\s+(?:years?|months?|yrs?|mos?|años?|meses?)(?:\s+\d+\s+(?:months?|mos?|meses?))?)?$|^(?:current (?:position|role)|currently (?:working|employed) here)$/iu;
const FORMER=/\b(?:former(?:ly)?|previous(?:ly)?|past|retired|alumn[ai]|alumnus|until|no longer|not|never|used to|anterior|antes|hasta|jubilad[oa])\b|\bex[\p{Pd}\s]|\b\d{4}\s*[-–—]\s*\d{4}\b/iu;
const EXPERIENCE=/^(?:experience|work experience|work history|employment|current positions?|experiencia(?: laboral)?|empleo)$/i;
export function personLookupEvidence(nodes:readonly AriaNode[],url:string,options:{capped?:boolean;warning?:boolean;profile?:{name:string;headline?:string}}={}):PersonLookupEvidence {
  const evidence:PersonLookupEvidence={sourceRows:[]};
  const mains=visible(nodes).filter(node=>node.role==='main');
  if(mains.length!==1||options.warning)return evidence;
  const main=mains[0]!,all=visible(main.children??[]);
  // Leaf groups only: never merge two people's fields through a containing list.
  const rows=all.filter(node=>groups.has(node.role)&&!visible(node.children??[]).some(child=>groups.has(child.role)));
  let sourceBudget=32000;
  for(const row of rows) {
    const fields=blocks(row),headings=visible(row.children??[]).filter(n=>n.role==='heading').map(textOf);
    const names=fields.flatMap(field=>/^name:\s*(.+)$/i.exec(field)?.slice(1)??[]);
    const companies=fields.flatMap(field=>/^(?:company|business|organisation|organization|empresa):\s*(.+)$/i.exec(field)?.slice(1)??[]);
    const name=names.length===1?names[0]:!names.length&&headings.length===1?headings[0]:undefined;
    const quote=fields.join('\n');
    if(name&&companies.length===1&&name.length<=80&&companies[0]!.length<=160&&quote.length<=4000
      && evidence.sourceRows.length<50 && sourceBudget>=quote.length && !/[\p{Cc}\p{Cf}]/u.test(name+companies[0]) && !FORMER.test(companies[0]!)) {
      evidence.sourceRows.push({name,company:companies[0]!,quote});sourceBudget-=quote.length;
    }
  }
  if(options.profile&&profilePageUrl(url)) {
    const currentPositions:string[]=[];
    const positions=(children:readonly (AriaNode|string)[],inExperience=false)=>{
      let section=inExperience;
      for(const node of children) {
        if(typeof node==='string'||node.ariaHidden||omitted.has(node.role))continue;
        if(node.role==='heading'&&(node.level??2)<=2)section=EXPERIENCE.test(textOf(node));
        const within=section||EXPERIENCE.test(node.name??'');
        if(within&&groups.has(node.role)&&!visible(node.children??[]).some(child=>groups.has(child.role))) {
          const fields=blocks(node),quote=fields.join('\n');
          if(quote.length<=4000&&fields.some(field=>CURRENT.test(field))&&!FORMER.test(quote))currentPositions.push(quote);
        } else positions(node.children??[],within);
      }
    };
    positions(main.children??[]);
    evidence.profile={...options.profile,currentPositions:[...new Set(currentPositions)].slice(0,20)};
  }
  let query:string|undefined;
  try {
    const u=new URL(url),values=[...u.searchParams].filter(([key])=>/^(?:q|query|keywords|search)$/i.test(key)).map(([,value])=>clean(value));
    if(values.length===1&&values[0]&&values[0].length<=300)query=values[0];
  }catch{/* opaque pages cannot establish a search */}
  if(query) {
    // An exact total outside result cards is the closure proof. Approximate
    // totals, skipped/unparsed cards, active paging and loading all stay open.
    const outside=(children:readonly (AriaNode|string)[]):string[]=>children.flatMap(node=>typeof node==='string'?[clean(node)]:node.ariaHidden||groups.has(node.role)||omitted.has(node.role)?[]:node.name||node.text?[textOf(node)]:outside(node.children??[]));
    const counts=outside(main.children??[]).flatMap(line=>/^(\d+)\s+(?:results?|people|matches|resultados?)$/i.exec(line)?.slice(1).map(Number)??[]);
    const resultCount=counts.length===1&&Number.isSafeInteger(counts[0])?counts[0]!:null;
    let complete=!options.capped&&resultCount!==null&&rows.length===resultCount&&rows.length<=200;
    const candidateUrls:string[]=[];
    for(const row of rows) {
      const links=visible(row.children??[]).filter(node=>node.role==='link'&&node.url);
      const profiles=links.flatMap(node=>{try{const u=new URL(node.url!,url);return u.origin===new URL(url).origin&&profilePageUrl(u.href)?[{url:u.href,name:clean(node.name??'')}]:[];}catch{return[];}});
      const urls=[...new Set(profiles.map(p=>p.url))];
      if(urls.length!==1)complete=false; // avatar/name links may point to the same one profile
      candidateUrls.push(...urls);
    }
    const pageNodes=visible(nodes,true);
    if(pageNodes.some(node=>node.role==='navigation'&&/\b(?:paginat|pages?|páginas?)/i.test(node.name??'')
      &&visible(node.children??[],true).some(control=>['button','link'].includes(control.role)&&!control.disabled&&!control.selected)))complete=false;
    if(pageNodes.some(node=>node.role==='progressbar'||/\b(?:loading|cargando)\b/i.test(node.name??'')
      || ['button','link'].includes(node.role)&&!node.disabled&&/^(?:next(?: page)?|load more|show more|more results|siguiente|más resultados|›|»|→)$/i.test(clean(node.name??''))))complete=false;
    // A duplicate card cannot satisfy an exact count of distinct people.
    if(new Set(candidateUrls).size!==rows.length)complete=false;
    // Every visible profile in the result region must belong to the accounted
    // cards; a differently structured extra result cannot disappear from proof.
    if(all.some(node=>node.role==='link'&&node.url&&(()=>{try{const u=new URL(node.url!,url);return profilePageUrl(u.href)&&!candidateUrls.includes(u.href);}catch{return true;}})()))complete=false;
    evidence.search={query,resultCount,candidateUrls:[...new Set(candidateUrls)].slice(0,200),complete};
  }
  return evidence;
}
