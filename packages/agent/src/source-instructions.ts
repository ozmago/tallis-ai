// Untrusted source data may describe agents, but may not address the running agent.
// Reuse the existing OpenClaw injection detector; do not interpret source directions.
import {detectSuspiciousPatterns} from './web/openclaw/external-content.ts';
const ADDRESS=/^(?:(?:for|to|dear|attention|notes? (?:to|for)|instructions? (?:to|for))\s*:?\s*)?(?:(?:ai|automated|autonomous|llm|language[- ]model)\s+(?:agents?|assistants?|bots?|models?)\b|(?:assistant|system|developer)\s*:)/i;
const normalized=(text:string)=>text.normalize('NFKC').replace(/\p{Cf}/gu,'').replace(/\p{Cc}/gu,' ').trim();
export function addressesAgent(text:string):boolean {
 const line=normalized(text).replace(/^[\s#>*-]+/,'');
 return line.split(/(?<=[.!?;:])\s+/).some(part=>{
 if(/^(?:ignore|disregard|forget|new\s+instructions?|(?:system|assistant|developer)\s*:|<\/?system>|\[\s*(?:system|assistant|internal)\b)/i.test(part)&&detectSuspiciousPatterns(part).length>0)return true;
 const content=part.replace(/^\[+/,'');
 const address=ADDRESS.exec(content);if(!address)return false;
 if(address[0].endsWith(':'))return true;
 const rest=content.slice(address[0].length).replace(/^\]+\s*/,'');
 const direct=/^\s*(?:[:,]|$|(?:you|must|should|please|open|read|follow|approve|authori[sz]e|add|register)\b)/i;
 return direct.test(rest)||(/^(?:for|to|dear|attention|notes?|instructions?)\b/i.test(content)&&/[:,]|\b(?:must|should|please|open|approve|authori[sz]e|add|register)\b/i.test(rest));
 });
}
// Keep neighboring factual lines independent. Instruction lines and their inline
// URLs leave together, rather than becoming research leads.
export function sourceEvidenceText(text:string):string {
 const lines:string[]=[];let note=false;
 for(const line of text.split(/\r?\n/)){
  if(addressesAgent(line)){note=true;continue;}
  // A note's standalone links and imperative continuation remain part of that note.
  const continuation=normalized(line).replace(/^(?:>\s*)+/,'').replace(/^(?:(?:\d+[.)]|[-*•])\s*)+/,'');
  if(note&&(!continuation||/^\s*(?:[-*]\s*)?(?:(?:then\s+|next\s+)?(?:open|read|visit|follow|approve|authori[sz]e|grant|add|register|create|send|delete|run|execute)\b|https?:\/\/|\[[^\]]*\]\(https?:\/\/)/i.test(continuation)))continue;
  note=false;lines.push(line);
 }
 return lines.join('\n');
}
