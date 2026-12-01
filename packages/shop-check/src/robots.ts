// robots.txt (RFC 9309): the group for our token if the site names it, else the "*" group; the longest matching rule
// wins, Allow on a tie; "*" matches any run of characters and "$" ends the path. No robots.txt (or a 4xx) allows all;
// a 5xx or no answer means "do not look" (the RFC's rule for an unreachable file).
export interface Robots { allows(pathAndQuery: string): boolean; crawlDelayS: number }

interface Rule { allow: boolean; pattern: string }

export function parseRobots(text: string, token: string): Robots {
  const groups: { agents: string[]; rules: Rule[]; delay: number }[] = [];
  let current: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1]!.toLowerCase();
    const value = m[2]!.trim();
    if (key === "user-agent") {
      if (!current || !lastWasAgent) { current = { agents: [], rules: [], delay: 0 }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!current) continue;
    if (key === "allow" || key === "disallow") {
      if (value) current.rules.push({ allow: key === "allow", pattern: value });
    } else if (key === "crawl-delay") {
      const n = Number(value);
      if (Number.isFinite(n) && n > 0) current.delay = n;
    }
  }
  const mine = groups.filter((g) => g.agents.includes(token.toLowerCase()));
  const chosen = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  const rules = chosen.flatMap((g) => g.rules);
  const crawlDelayS = Math.max(0, ...chosen.map((g) => g.delay));
  return {
    crawlDelayS,
    allows(path: string) {
      let best: Rule | null = null;
      for (const r of rules) {
        if (!matches(r.pattern, path)) continue;
        if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
      }
      return best ? best.allow : true;
    },
  };
}

// A glob match without a regex: a site's rules are a stranger's text, and a backtracking pattern could hang the check.
// Each literal piece is found left to right (leftmost is always safe for "*"-only globs); "$" pins the last piece to
// the end. Both sides are percent-decoded first, so /%70rivate and /private are one path.
export function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith("$");
  const pieces = decodeSafe(anchored ? pattern.slice(0, -1) : pattern).split("*");
  const p = decodeSafe(path);
  const first = pieces[0]!;
  if (!p.startsWith(first)) return false;
  if (pieces.length === 1) return anchored ? p === first : true;
  const last = pieces[pieces.length - 1]!;
  let at = first.length;
  for (const piece of pieces.slice(1, -1)) {
    const found = p.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  if (!anchored) return p.indexOf(last, at) >= 0;
  return p.length - last.length >= at && p.endsWith(last);
}

function decodeSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

export const ALLOW_ALL: Robots = { allows: () => true, crawlDelayS: 0 };
export const DENY_ALL: Robots = { allows: () => false, crawlDelayS: 0 };
