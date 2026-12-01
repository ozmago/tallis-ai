// Skills as files in the Agent Skills format (agentskills.io; pi and Claude Code read the same; decision 11): one
// folder per skill under packages/agent/skills, holding SKILL.md with `name` and `description` frontmatter and the
// skill's text as its body. Written by the rules in docs/research/2026-09-26-skills-tools-and-model-evals.md.
// Today each body goes into the system prompt as a whole, chosen by the job's kind; the description is there for
// loading a body on demand later (a change of the prompt, so of every qualification).
// Every body is a spec (skill-spec lane, 2026-10-02; engineering brief 2026-09-25, item 3): one or two lines that name
// the skill, then five sections in this order, each a line of its own word and a colon followed by its text:
// Preconditions (what must be true before it runs, and when it does not run), Parameters (each <placeholder> the
// skill uses, as "- <placeholder>: what it is"), Steps, Checks (what to verify before finishing) and Recovery (what
// to do when a step fails). A placeholder used anywhere in the body must be listed under Parameters.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SKILLS_DIR = join(import.meta.dirname, "..", "skills");

export const SKILL_SECTIONS = ["Preconditions", "Parameters", "Steps", "Checks", "Recovery"] as const;
export type SkillSection = (typeof SKILL_SECTIONS)[number];

export interface Skill {
  name: string;                    // lowercase words joined by hyphens, the same as the folder
  description: string;             // what it does and when to use it, one line
  body: string;                    // the text the model reads
  sections: Record<SkillSection, string>;
  parameters: string[];            // the placeholders listed under Parameters, without their brackets
}

export class SkillFormatError extends Error {}

// A placeholder: words in angle brackets, as the skills write their content slots (<query>, <ageDays>, <who and why>,
// <order_id>, <profile-link>).
const PLACEHOLDER = /<([A-Za-z][A-Za-z0-9 _-]*)>/g;
// A Parameters line that declares: "- " then placeholders joined by commas, a colon and a definition.
const DECLARATION = /^- (<[^<>\n]+>(?:, <[^<>\n]+>)*): *\S/;
const placeholders = (text: string) => [...text.matchAll(PLACEHOLDER)].map((m) => m[1]!);

export function parseSections(body: string, folder: string): { sections: Record<SkillSection, string>; parameters: string[] } {
  const lines = body.split("\n");
  const heads = lines.flatMap((l, at) => SKILL_SECTIONS.find((s) => l === `${s}:`) ? [{ name: l.slice(0, -1) as SkillSection, at }] : []);
  const found = heads.map((h) => h.name).join(", ");
  if (found !== SKILL_SECTIONS.join(", ")) throw new SkillFormatError(`${folder}/SKILL.md: the body needs the sections ${SKILL_SECTIONS.join(", ")}, each once and in this order (found: ${found || "none"})`);
  if (!lines.slice(0, heads[0]!.at).join("\n").trim()) throw new SkillFormatError(`${folder}/SKILL.md: the body starts with a line that names the skill, before ${SKILL_SECTIONS[0]}`);
  const sections = {} as Record<SkillSection, string>;
  heads.forEach((h, k) => {
    const text = lines.slice(h.at + 1, heads[k + 1]?.at ?? lines.length).join("\n").trim();
    if (!/[A-Za-z]/.test(text)) throw new SkillFormatError(`${folder}/SKILL.md: ${h.name} is empty`);
    sections[h.name] = text;
  });
  // Declared: the placeholders of a declaring Parameters line ("- <name>, <headline>: ..."); any other line's are uses.
  const parameters = sections.Parameters.split("\n").flatMap((l) => placeholders(DECLARATION.exec(l)?.[1] ?? ""));
  const undeclared = [...new Set(placeholders(body))].filter((p) => !parameters.includes(p));
  if (undeclared.length) throw new SkillFormatError(`${folder}/SKILL.md: ${undeclared.map((p) => `<${p}>`).join(", ")} used but not listed under Parameters`);
  return { sections, parameters };
}

export function parseSkill(text: string, folder: string): Skill {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text);
  if (!m) throw new SkillFormatError(`${folder}/SKILL.md has no frontmatter`);
  const fields = new Map<string, string>();
  for (const line of m[1]!.split("\n")) {
    const at = line.indexOf(":");
    if (at > 0) fields.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const name = fields.get("name") ?? "";
  const description = fields.get("description") ?? "";
  if (name !== folder || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) throw new SkillFormatError(`${folder}/SKILL.md: name must be the folder's name, lowercase words joined by hyphens`);
  if (!description || description.length > 1024) throw new SkillFormatError(`${folder}/SKILL.md: description must be 1 to 1024 characters`);
  const body = m[2]!.replace(/\n$/, "");
  if (!body.trim()) throw new SkillFormatError(`${folder}/SKILL.md has no body`);
  return { name, description, body, ...parseSections(body, folder) };
}

export function loadSkill(name: string, dir = SKILLS_DIR): Skill {
  return parseSkill(readFileSync(join(dir, name, "SKILL.md"), "utf8"), name);
}

export function loadSkills(dir = SKILLS_DIR): Skill[] {
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => loadSkill(e.name, dir));
}
