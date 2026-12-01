// The site and store brief (wp-skills slice 1; skills/store-brief/SKILL.md): a written skill, added to the system prompt when the cell
// has a connected site (store_credential) and the job names no person. Written by the rules in
// docs/research/2026-09-26-skills-tools-and-model-evals.md: the pattern, not an instance; placeholders in
// content slots; conditional rules; no examples. Evals: ./evals.ts (on the fixture shop).
import { loadSkill } from "../skills.ts";

export const STORE_BRIEF_SKILL = loadSkill("store-brief").body;

// Order lookup and a reply draft (wp-skills slice 2, read skill 2 of the research note's section 4;
// skills/order-reply/SKILL.md): one order the customer means, its facts, and a reply the customer sends
// themselves. Written by the same rules. Evals: ./evals.ts (the order cases).
export const ORDER_REPLY_SKILL = loadSkill("order-reply").body;
