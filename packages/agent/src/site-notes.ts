// Site notes (files-edit lane, docs/research/2026-10-12-harness-audit.md P1; decision 50): what Tallis knows about one
// site is data, not code or skill text. One JSON file per site under packages/agent/site-notes; a generic skill reads
// the part it needs (find-people: the people search and the link shape) from the SITE NOTES block the prompt adds.
// A note is written by us and checked here when it loads, so a bad note fails at start, never in a run:
//   site     the site's host, lowercase ("example.com"); the file is named <site>.json
//   source   where the facts came from (a research note or a lane); never shown to the model
//   people   optional: search (an https address on the site with <query> once), link (an https address on the site
//            with <slug> once: a person's page) and skip (optional: which links are not a person's page)
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const SITE_NOTES_DIR = join(import.meta.dirname, "..", "site-notes");

export interface PeopleNote { search: string; link: string; skip?: string }
export interface SiteNote { site: string; source: string; people?: PeopleNote }

export class SiteNoteError extends Error {}

const HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

// An https address on the note's site (the site or one of its subdomains) that holds `slot` exactly once.
function onSite(value: unknown, site: string, slot: string, what: string): string {
  if (typeof value !== "string" || value.split(slot).length !== 2) throw new SiteNoteError(`${site}: ${what} must hold ${slot} once`);
  let url: URL;
  try { url = new URL(value.replace(slot, "x")); } catch { throw new SiteNoteError(`${site}: ${what} is not an address`); }
  if (url.protocol !== "https:" || !(url.hostname === site || url.hostname.endsWith(`.${site}`))) throw new SiteNoteError(`${site}: ${what} must be an https address on ${site}`);
  if (/[<>]/.test(value.replace(slot, ""))) throw new SiteNoteError(`${site}: ${what} holds another slot`);
  return value;
}

const line = (value: unknown, site: string, what: string): string => {
  if (typeof value !== "string" || !value.trim() || value.length > 200 || /[\n\r<>]/.test(value)) throw new SiteNoteError(`${site}: ${what} must be one short line`);
  return value.trim();
};

export function parseSiteNote(text: string, file: string): SiteNote {
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(text) as Record<string, unknown>; } catch { throw new SiteNoteError(`${file}: not JSON`); }
  const site = typeof raw.site === "string" ? raw.site : "";
  if (!HOST.test(site) || file !== `${site}.json`) throw new SiteNoteError(`${file}: site must be the file's lowercase host`);
  const extra = Object.keys(raw).filter((k) => !["site", "source", "people"].includes(k));
  if (extra.length) throw new SiteNoteError(`${site}: unknown fields ${extra.join(", ")}`);
  if (typeof raw.source !== "string" || !raw.source.trim()) throw new SiteNoteError(`${site}: source says where the facts came from`);
  const note: SiteNote = { site, source: raw.source };
  if (raw.people !== undefined) {
    const p = raw.people as Record<string, unknown>;
    if (!p || typeof p !== "object" || Object.keys(p).some((k) => !["search", "link", "skip"].includes(k))) throw new SiteNoteError(`${site}: people has search, link and skip`);
    note.people = { search: onSite(p.search, site, "<query>", "people.search"), link: onSite(p.link, site, "<slug>", "people.link"), ...(p.skip !== undefined ? { skip: line(p.skip, site, "people.skip") } : {}) };
  }
  return note;
}

export function loadSiteNotes(dir = SITE_NOTES_DIR): SiteNote[] {
  return readdirSync(dir).filter((f) => f.endsWith(".json")).sort().map((f) => parseSiteNote(readFileSync(join(dir, f), "utf8"), f));
}

// The SITE NOTES block for the find-people skill: one line per site with a people search; empty when none has one.
export function peopleNotesSection(notes: readonly SiteNote[]): string {
  const lines = notes.filter((n) => n.people).map((n) => `- ${n.site}: search ${n.people!.search}; links ${n.people!.link}${n.people!.skip ? `; skip ${n.people!.skip}` : ""}.`);
  return lines.length ? `SITE NOTES:\n${lines.join("\n")}` : "";
}
