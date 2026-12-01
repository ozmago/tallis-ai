// Internal page state; not a sign-in, challenge, HTTP status or browser error.
export const AUTOMATION_DENIED_LINE = "This site is blocking automated access. You'll need to complete this step directly.";
export class AutomationDeniedError extends Error {
  readonly url: string;
  constructor(url: string) { super(AUTOMATION_DENIED_LINE); this.name = 'AutomationDeniedError'; this.url = url; }
}

// A direct refusal notice in the rendered page, never an article discussing a policy.
// Self-contained for page.evaluate. No site names, URLs or customer words.
export function automationDenialInPage(): boolean {
  const main = document.querySelector('main, [role=main]') ?? document.body;
  if (!main) return false;
  const text = ((main as HTMLElement).innerText ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return false;
  const agent = '(?:(?:automated|automatic)[ -](?:access|browsing|traffic|requests?|agents?)|(?:AI|artificial intelligence)[ -]agents?|(?:bots?|robots?)[ -](?:access|traffic|requests?|browsing)|automation|(?:bots?|robots?)(?=\\s+(?:are|is|not|prohibited|forbidden|blocked|disallowed|unauthorized)))';
  const refused = '(?:not (?:allowed|permitted|authorized|supported)|denied|unsupported|prohibited|forbidden|blocked|disallowed|unauthorized|violat(?:es?|ing))';
  const refusal = new RegExp(`\\b${agent}\\b[^.!?]{0,100}\\b${refused}\\b|\\b(?:does not (?:permit|allow)|(?:do|will|can) not (?:permit|allow)|not (?:allowed|permitted|authorized|supported)|deny|block|unauthorized)\\b[^.!?]{0,80}\\b${agent}\\b`, 'i');
  const normalize = (words: string) => words.replace(/\bnot (?:blocked|prohibited|forbidden|disallowed|unauthorized)\b/gi, 'permitted')
    .replace(/\b(?:do|does|will|can) not (?:block|deny)\b/gi, 'permit')
    .replace(/\b(?:automated access|automation|bots?|robots?|AI agents?) (?:is|are) (?:allowed|permitted|supported)\b/gi, 'Access is permitted');
  const headings = Array.from(main.querySelectorAll('h1, h2, [role=alert]')).map(el => (el as HTMLElement).innerText);
  const prose = /\b(?:why|how|guide|news|discussion|explained)\b/i;
  const directHead = headings.some(head => !prose.test(head) && refusal.test(normalize(head)));
  const discussion = main.querySelector('article, [role=article]') || headings.some(head => prose.test(head) || /\bpolic(?:y|ies)\b/i.test(head));
  if (discussion && !directHead) return false;
  return refusal.test(normalize(text));
}
