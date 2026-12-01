// point-at-page: the elements the customer pointed at in the pane (POST /live/point), each good for one chat message.
//
// A point lives in memory only (a restart forgets it: the message then says so and sends without it), for one customer
// session, for MAX_AGE_MS, and only while the agent's tab still shows the very visit of the page it was made on: any
// navigation of that tab since (a reload, back and forward, a fragment or a script's history change) ends it (review f3). The message that takes it
// keeps it on disk with its job (points/<jobId>.json), so a job that waits in the queue, for a plan check or across a
// restart still starts with it. Pointing is never a click on the page and never an approval: it only names an element.
// Its role, name and text are page content (untrusted): the chip and the chat show them as text only, the run as quoted
// page data (packages/agent pointed.ts).
import { randomBytes } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const POINT_ID = /^pt_[a-f0-9]{24}$/;
export const MAX_AGE_MS = 15 * 60_000;
const MAX_POINTS = 20;
const LABEL_MAX = 80;

// The plain lines the chat shows when a message's point is not used. The message itself always goes.
export const POINT_GONE_TEXT = "I could not use the part of the page you pointed at (it is too old or was already used), so I read your words without it. Point again if you need it.";
export const POINT_MOVED_TEXT = "The page changed after you pointed, so I read your words without the point. Point again on the page as it is now.";
export const POINT_OTHER_SITE_TEXT = "Your message names another site than the page you pointed at, so I used your link and not the point.";
export const POINT_NOT_THIS_JOB_TEXT = "You pointed at a page on a site this job does not work on, so I passed your words on without the point.";

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const clip = (text, max) => text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`;

// What the chip and the chat show: role and name, or the block's text (same rule as the browser's pointLabel).
export function labelOf(element) {
  const name = oneLine(element?.name);
  return clip(name ? `${element.role} "${name}"` : oneLine(element?.text) || String(element?.role ?? ""), LABEL_MAX);
}

export class PointStore {
  constructor({ stateRoot, now = () => Date.now(), id = () => `pt_${randomBytes(12).toString("hex")}` } = {}) {
    this.dir = stateRoot ? join(stateRoot, "points") : null;
    this.now = now;
    this.id = id;
    this.points = new Map();
  }

  // A new point for this customer session: { pointId, label, url } (PointView). The oldest is forgotten past MAX_POINTS.
  // `generation`: the agent tab's navigation count when the page was read (agent-host pageGeneration).
  create(element, sessionId = null, generation = 0) {
    const pointId = this.id();
    this.points.set(pointId, { element, sessionId: sessionId ?? null, at: this.now(), generation });
    while (this.points.size > MAX_POINTS) this.points.delete(this.points.keys().next().value);
    return { pointId, label: labelOf(element), url: element.url };
  }

  // The message's point, used up: { element } or { why } (the plain line). `pageUrl`, `generation`: the agent's tab now.
  take(pointId, { sessionId = null, pageUrl = null, generation = 0 } = {}) {
    const point = typeof pointId === "string" && POINT_ID.test(pointId) ? this.points.get(pointId) : undefined;
    if (point) this.points.delete(pointId);
    if (!point || point.sessionId !== (sessionId ?? null) || this.now() - point.at > MAX_AGE_MS) return { why: POINT_GONE_TEXT };
    if (typeof pageUrl !== "string" || pageUrl !== point.element.url || generation !== point.generation) return { why: POINT_MOVED_TEXT };
    return { element: point.element };
  }

  // The point a job starts with: written only once the job is admitted (queued or about to launch; review f4), taken
  // (read and removed) by the launch that passes it to the run, and removed when an admission has none.
  saveForJob(jobId, element) {
    if (!this.dir || !/^job_[A-Za-z0-9_-]+$/.test(jobId)) return;
    mkdirSync(this.dir, { recursive: true });
    const path = join(this.dir, `${jobId}.json`);
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(element));
    const fd = openSync(tmp, "r");
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, path);
  }

  forJob(jobId) {
    if (!this.dir || !/^job_[A-Za-z0-9_-]+$/.test(String(jobId))) return null;
    try { return JSON.parse(readFileSync(join(this.dir, `${jobId}.json`), "utf8")); } catch { return null; }
  }

  takeForJob(jobId) {
    const element = this.forJob(jobId);
    this.dropForJob(jobId);
    return element;
  }

  dropForJob(jobId) {
    if (!this.dir || !/^job_[A-Za-z0-9_-]+$/.test(String(jobId))) return;
    try { unlinkSync(join(this.dir, `${jobId}.json`)); } catch { /* none */ }
  }
}
