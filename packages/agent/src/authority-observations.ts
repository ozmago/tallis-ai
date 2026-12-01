import {addressesAgent,sourceEvidenceText} from './source-instructions.ts';
// Terminal authority receipts may quote successful observations, never the actor's final claims.
// Keep whole source blocks in source order; pruning drops blocks, never splices item fields.
export interface Observation {
  url: string;
  key: string;
  step: number;
  text: string;
  links: { name: string; href: string }[];
  profileCandidates?: { name: string; url: string; headline: string; sourceLabel?: string; sourceText?: string }[];
  partial?: boolean;
  revision?: string;
  provenance?: string;
}
export function keepObservation(kept: readonly Observation[], next: Observation): Observation[] {
  const out = kept.filter(p => (p.url !== next.url || p.key !== next.key) && !(p.url === next.url && p.key.startsWith("browser") && next.key.startsWith("browser") && p.revision && next.revision && p.revision !== next.revision));
  const size = (p: Observation) => p.text.length + p.links.reduce((n,l)=>n+l.name.length+l.href.length,0);
  if (size(next) <= 80000) out.push(next);
  while (out.length > 8 || out.reduce((n,p)=>n+size(p),0)>80000) out.shift();
  // Supplemental native card proof has its own bound. It must never displace
  // source text/links retained by the existing observation budget.
  let candidateBudget = 80000;
  for (let i=out.length-1; i>=0; i--) {
    const page = out[i]!;
    if (!page.profileCandidates) continue;
    const profileCandidates = page.profileCandidates.filter(row => {
      const bytes = JSON.stringify(row).length;
      if (bytes > candidateBudget) return false;
      candidateBudget -= bytes;
      return true;
    });
    out[i] = { ...page, profileCandidates };
  }
  return out;
}
const clean = (s: string) => s.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ');
const escape = (s: string) => clean(s).replace(/[\\`*_{}\[\]()#+.!<>|~:-]/g, '\\$&');
function href(raw: string): string | null {
  if (/[\p{Cc}\p{Cf}\s]/u.test(raw)) return null;
  try {
    const u = new URL(raw);
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
    return u.href.replace(/[()<>\\]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  } catch { return null; }
}
const link = (name: string, raw: string) => { const safe = href(raw); return safe ? `[${escape(name)}](${safe})` : escape(name); };
// Copied source URLs stay on their own row; a link is not proof its destination was read.
// Only retained, instruction-filtered text reaches this path, never actor selection.
function readKey(raw:string):string|null {
  try { const u=new URL(raw); if(!['http:','https:'].includes(u.protocol)||u.username||u.password)return null;return u.href; }catch{return null;}
}
function sourceLine(line: string, copied:Set<string>): string {
  const token = /\[([^\]\r\n]*)\]\((https?:\/\/[^()\s]+)\)|(https?:\/\/[^\s<>"\[\]]+)/gi;
  let out = "", at = 0;
  for (const match of line.matchAll(token)) {
    out += escape(line.slice(at, match.index));
    const raw = match[2] ?? match[3]!;
    // Ambiguous bare punctuation is displayed literally, never guessed into a destination.
    const safe = href(raw);
    if (safe) copied.add(readKey(raw)!);
    out += safe ? (match[2] ? link(match[1]!, raw) : /[()]/.test(raw) ? escape(raw) : link(raw, raw)) : (match[2] ? escape(match[1]!) : '');
    at = match.index + match[0].length;
  }
  return out + escape(line.slice(at));
}

export function renderObservations(observations: readonly Observation[], opened:readonly string[]=observations.map(p=>p.url)): string {
  const read=new Set(opened.flatMap(url=>{const key=readKey(url);return key?[key]:[];}));
  const retained = observations.filter(p => !observations.some(newer => newer.url === p.url && newer.step > p.step && ((p.key.startsWith("browser") && newer.key.startsWith("web:") && !newer.partial) || (p.key.startsWith("web:") && newer.key.startsWith("browser") && !newer.partial))));
  return [...retained].sort((a,b)=>a.step-b.step).map(p => {
    const copied = new Set<string>();
    const lines = sourceEvidenceText(p.text).split(/\r?\n/).filter(line=>!addressesAgent(line)).map(line=>`> ${sourceLine(line,copied)}`);
    const links=p.links.filter(l=>!addressesAgent(l.name)&&read.has(readKey(l.href)??''));
    if (links.length) lines.push('>', '> Read source links:', ...links.map(l=>`> ${link(l.name.replace(/https?:\/\/[^\s<>]+/gi,raw=>read.has(readKey(raw)??'')?raw:'').trim()||l.href,l.href)}`));
    const unread = [...copied].some(url=>!read.has(url));
    return `From ${link(p.url,p.url)} (${p.partial ? 'partial observed text' : 'observed text'}${p.provenance ? '; ' + escape(p.provenance) : ''}${unread ? '; some linked pages were not opened' : ''}):\n${lines.join('\n')}`;
  }).join('\n\n');
}
