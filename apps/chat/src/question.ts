// mobile-polish: the question's first sentences that the answer right above already says are not said again (the
// answer opens with "I took X to mean Y."; the question did too). Only a whole sentence of the answer counts (review
// F3: "Send the draft." inside "Do not send the draft." stays). Never empties the question.
const sentences = (text: string) => text.trim().split(/(?<=[.?!])\s+/).map((s) => s.trim()).filter(Boolean);
const flat = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

export function unsaid(question: string, above: string): string {
  const parts = sentences(question);
  const said = new Set(sentences(above.replace(/\n+/g, " ")).map(flat));
  let from = 0;
  while (from < parts.length - 1 && said.has(flat(parts[from]!))) from++;
  return parts.slice(from).join(" ");
}
