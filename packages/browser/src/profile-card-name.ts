const CARD_SEPARATOR = /\s*[•·|]\s*|\s+[–—]\s+|[\r\n]+/u;
export function compositeProfileLabel(label: string): boolean {
  return CARD_SEPARATOR.test(label.normalize("NFC").trim());
}

// Accessible profile links may label a whole result card. Only explicit source
// boundaries and a repeated name may separate identity from its metadata.
export function profileCardName(label: string, rowText = ""): { name: string; headline: string } | undefined {
  // Plain labels retain the original observation semantics, including punctuation and long text.
  if (!compositeProfileLabel(label)) return { name: label, headline: rowText.slice(0, 500) };
  const clean = (value: string) => value.normalize("NFC").replace(/\s+/g, " ").trim();
  const text = label.normalize("NFC").trim();
  const parts = text.split(CARD_SEPARATOR).map(clean);
  // The ordinal field distinguishes composite cards from two ordinary name fields.
  if (parts.length > 1 && !/^\d\S{0,7}(?:\s|$)/u.test(parts[1] ?? "")) return undefined;
  let name = parts[0] ?? "";
  if (!name || name.length > 80 || !/^[\p{L}\p{M}][\p{L}\p{M} .’'\-]*$/u.test(name)
    || name.split(/\s+/).length > 8) return undefined;
  // A row often includes its link label verbatim. Remove those copies so they
  // cannot corroborate themselves. Keep the remaining segments separate: joining
  // their ends could manufacture a name that never appeared in the card.
  const elsewhere = [...parts.slice(1), ...clean(rowText).split(clean(label))].map(part => clean(part).toLowerCase());
  const words = name.split(/\s+/);
  const word = (char: string | undefined) => !!char && /[\p{L}\p{M}\p{N}’'\-]/u.test(char);
  for (let count = words.length; count >= 2; count--) {
    const prefix = words.slice(0, count).join(" "), lower = prefix.toLowerCase();
    for (const segment of elsewhere) {
      let at = segment.indexOf(lower);
      while (at >= 0) {
        if (!word(segment[at - 1]) && !word(segment[at + lower.length])) {
          name = prefix;
          return { name, headline: parts.slice(1).filter(part => !/^\d\S{0,7}$/u.test(part)).join(" — ").slice(0, 500) };
        }
        at = segment.indexOf(lower, at + 1);
      }
    }
  }
  return { name, headline: parts.slice(1).filter(part => !/^\d\S{0,7}$/u.test(part)).join(" — ").slice(0, 500) };
}
