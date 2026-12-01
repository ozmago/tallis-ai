// Display cleanup only: the original capped finish stays in the run record.
// Never infer completeness or repair a link by inventing its missing characters.
export function readablePartialRows(text: string): string {
  const end = text.trimEnd();
  const split = end.lastIndexOf('\n');
  if (split < 0 || !end.slice(0, split).trim()) return text;
  const row = end.slice(split + 1);
  if (!/^\s*(?:\d+[.)]|[-*+])\s+/.test(row)) return text;
  const inline = row.replace(/\\./g, '');
  // Markdown punctuation inside balanced code spans is literal text.
  const ticks = [...inline.matchAll(/`+/g)];
  let outside = '', position = 0, brokenCode = false;
  for (let i = 0; i < ticks.length; i++) {
    const open = ticks[i]!;
    outside += inline.slice(position, open.index);
    const close = ticks.findIndex((tick, j) => j > i && tick[0] === open[0]);
    if (close < 0) { brokenCode = true; break; }
    position = ticks[close]!.index! + ticks[close]![0].length;
    i = close;
  }
  outside += inline.slice(position);
  const brokenLink = /\[[^\]\n]*$/.test(outside) || /\[[^\]]*\]\([^)]*$/.test(outside);
  const brokenEmphasis = [...outside.matchAll(/(?:^|\s)(\*\*|__)(?=\S|$)/g)].some(open =>
    outside.indexOf(open[1]!, open.index! + open[0].length) < 0);
  return brokenLink || brokenEmphasis || brokenCode ? end.slice(0, split).trimEnd() : text;
}
