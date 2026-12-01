// Shape lines (egress-learn lane, 2026-10-02): one line per request the gate decides, in the run's folder
// (runs/<id>/shapes.jsonl), so rules for a new site are drafted from recorded traffic and replayed before a person
// merges them, instead of written by hand after a live send ends "unknown" (three times on 2026-09-24/25).
//
// A line holds a request's shape and never a value: the origin, the method, the path with every part that is not a
// code name replaced by a class ({num}, {uuid}, {hex}, {id}, {seg}), the query's key names (a value only as its class,
// except a code name under a name key such as action=), the body's kind and key names (a key that is not a code name is
// <key>), the GraphQL operation type and persisted name, each method-override header's method, the gate's decision,
// its marks, and the phase (outside a claim, during it, after the claimed request's 2xx). The judgments that need the
// values (does it name an action, the claim's outbound words) are made on the real request when the line is written,
// and only their yes or no is kept. Never a body, a cookie, a header value or typed text. Kept 14 days.
//
// A code name is what a program names, not what a person writes: no digits (but a version, v2), letters, _, . and -,
// starting lower case (so "Alice" or "customer42" is never kept). A person's lower-case slug in a POST path still is
// (accepted: no rule is drafted from a read, where a slug is replaced).
//
// Offline, draftRules() groups the requests blocked after a claimed 2xx and drafts HousekeepingRule and renderPosts
// entries for one site, each with the template it was made from, and replay() checks a draft on the recorded shapes:
// by shape (every line, even one it cannot rebuild) and through the gate's own functions on a rebuilt request. It fails
// when a rule may fit a request that names an action, a request blocked before the send's answer, or the send itself.
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { RUN_FILE_MODE } from "./util.ts";
import type { NetworkRequestInfo } from "@tallis/contracts";
import {
  afterSendHousekeeping, bodyShape, canonicalPath, namesAnAction, namesOutbound, nonWebScheme, persistedOperationName, renderAfterSend, renderSignature,
  type GatedRequest,
} from "./gate.ts";
import type { HousekeepingRule } from "./site.ts";

export const SHAPES_FILE = "shapes.jsonl";
export const SHAPES_KEEP_DAYS = 14;
const MAX_OUTSIDE_LINES = 20_000;      // distinct shapes outside a claim, per run
const MAX_CLAIM_LINES = 5_000;         // every line during claims, per run
const MAX_KEYS = 200;
const MAX_QUERY = 50;
const MAX_PATH = 2000;

export type ShapePhase = "outside" | "during" | "after_2xx";

// What the gate tells the log about one request: its record (the marks it already carries), the request's headers and
// body (read here in memory, never written), and whether it left.
export interface GateSight {
  rec: GatedRequest;
  headers: Record<string, string>;
  postData: string | null;
  decision: "left" | "blocked";
  why?: string;                     // a pass the record does not name: sensor, permit, read, claimed, claimed_failed
  phase: ShapePhase;
  tool?: string;                    // the tool running when it was decided (find-in-messages lane)
  op?: number;                      // which op window of that tool (outside a claim), for de-duplication only [open-conversation r2]
}
export interface ShapeSink { see(s: GateSight): void }

export interface ShapeLine {
  v: 1;
  at: string;
  origin: string;
  method: string;
  path: string;                     // segments kept or replaced by a class token; {long} when too long to keep
  type: string;                     // the resource type
  query: [string, string][];        // key (or <key>), and the value's class token or a kept code name
  body: { kind: string; keys: string[]; truncated?: true };
  gql?: "query" | "mutation" | "subscription" | "opaque";
  op?: string;                      // a persisted GraphQL read's operation name
  overrides?: { header: string; method: string }[];  // each method-override header: its name and method (or <value>)
  action: boolean;                  // the round 5 vocabulary (namesAnAction) on the real request
  outbound: boolean;                // the claim's outbound words in the real path, query, body keys and strings
  headerOutbound: boolean;          // ...or in a header value other than the browser's own
  decision: "left" | "blocked";
  why?: string;
  unrelated?: true;                 // blocked during a claim, not the claimed request (tools.ts counts these)
  phase: ShapePhase;
  // The tool running when the gate decided it: type, click, navigate, scroll, verifier_load, or outwardAction during a
  // claim; none between tools (a page's own timers). [find-in-messages lane]
  tool?: string;
  attempt?: string;
  main?: true;
  capped?: true;                    // a marker: the run's log was cut short here (lines after it are missing)
}

// ------------------------------------------------------------------------------------------ classes
// Each class is a pattern; a value gets the first class whose pattern matches it, and a drafted rule matches that class
// by the same pattern. Drafts use only the classes that cannot spell a word (DRAFT_CLASSES).
type Classes = readonly (readonly [string, RegExp, string])[];  // token, pattern (anchored), a sample for the replay
export const SEGMENT_CLASSES: Classes = [
  ["{num}", /^[0-9]{1,20}$/, "1"],
  ["{uuid}", /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "00000000-0000-4000-8000-000000000000"],
  ["{hex}", /^(?=[^/]*[0-9])[0-9a-fA-F]{8,128}$/, "0a0a0a0a"],
  ["{id}", /^(?=[^/]*[0-9])[A-Za-z0-9_-]{1,128}$/, "x1"],
  ["{seg}", /^[^/]+$/, "x-seg"],
];
export const VALUE_CLASSES: Classes = [
  ["{empty}", /^$/, ""],
  ["{num}", /^[0-9]{1,20}$/, "1"],
  ["{uuid}", /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, "00000000-0000-4000-8000-000000000000"],
  ["{hex}", /^(?=.*[0-9])[0-9a-fA-F]{8,128}$/, "0a0a0a0a"],
  ["{word}", /^[A-Za-z]{1,64}$/, "x"],
  ["{id}", /^[A-Za-z0-9_.-]{1,256}$/, "x1"],
  ["{urn}", /^urn:[^\s&]+$/, "urn:x:1"],
  ["{text}", /^[\s\S]+$/, "x x"],
];
const DRAFT_CLASSES = new Set(["{num}", "{uuid}", "{hex}", "{empty}"]);
const classOf = (classes: Classes, v: string): string => classes.find(([, re]) => re.test(v))?.[0] ?? classes[classes.length - 1]![0];
const classByToken = (classes: Classes, token: string) => classes.find(([t]) => t === token);
const isToken = (s: string) => /^\{[a-z]+\}$/.test(s);

const CODE_NAME = /^[a-z_][A-Za-z_.-]{0,63}$/;
export const codeName = (s: string): boolean => CODE_NAME.test(s) && !/[.-]{2}/.test(s);
const VERSION = /^v[0-9]{1,2}$/;
// A read keeps a segment after the first only when it is one lowercase word, camelCase or snake_case (no hyphen: a
// person's slug, /in/jun-gong); a page load keeps only its first segment. (Jev path_rule all_ids 0.56 at confidence
// 0.33: my call, strict_reads; no rule is drafted from a read.)
const READ_SEGMENT = /^(?:[a-z]{1,24}|[a-z]+(?:[A-Z][a-z]*)+|[a-z]+(?:_[a-z]+)+)$/;
export function pathTemplate(pathname: string, method: string, resourceType: string, mainFrame = false): string {
  if (pathname.length > MAX_PATH) return "{long}";
  const read = ["GET", "HEAD", "OPTIONS", "WS_SEND", "WS_CONNECT"].includes(method.toUpperCase()) || ["document", "websocket", "eventsource"].includes(resourceType);
  const page = resourceType === "document" || mainFrame;
  let seen = 0;
  return pathname.split("/").map((seg) => {
    if (seg === "") return seg;
    seen += 1;
    if (page && seen > 1) return "{seg}";
    if ((codeName(seg) || VERSION.test(seg)) && !(read && seen > 1 && !READ_SEGMENT.test(seg) && !VERSION.test(seg))) return seg;
    return classOf(SEGMENT_CLASSES, seg);
  }).join("/");
}

// A query value kept as it is: a code name under a name key (action=sendDeliveryAcknowledgement, a persisted query's
// operation name). Every other value is its class. (Jev query_rule class_plus_names 0.85.)
const NAME_QUERY_KEY = /^(?:action|actionName|operation|operationName|op|queryName|type|method)$/;
export function queryShape(search: URLSearchParams): [string, string][] {
  const out: [string, string][] = [];
  for (const [k, v] of search) {
    if (out.length >= MAX_QUERY) { out.push(["<key>", "{text}"]); break; }
    const key = codeName(k) ? k : "<key>";
    const persisted = /^queryId$/.test(k) ? v.match(/^([A-Za-z_][A-Za-z0-9_]*)\.[0-9a-f]{6,128}$/) : null;
    if (persisted && codeName(persisted[1]!)) out.push([key, `${persisted[1]}.{hex}`]);
    else if (key !== "<key>" && NAME_QUERY_KEY.test(k) && codeName(v)) out.push([key, v]);
    else out.push([key, classOf(VALUE_CLASSES, v)]);
  }
  return out;
}

// The body's kind and key paths (bodyShape, the gate's own evidence shape), each part that is not a code name made
// <key>; more than 200 keys, or a key path longer than 300 characters, is a body cut short.
function bodyOf(postData: string | null): ShapeLine["body"] {
  const sig = renderSignature({}, postData);
  const shape = bodyShape(postData);
  const keys = shape.keys.map((path) => path === "{}" || path === "(value)" ? path
    : path.split(".").map((seg) => { const m = seg.match(/^(.*?)((?:\[\])*)$/)!; return `${codeName(m[1]!) ? m[1] : "<key>"}${m[2]}`; }).join("."));
  const dedup = [...new Set(keys)].sort();
  if (sig.truncated || shape.keys.length > MAX_KEYS || shape.keys.some((k) => k.length > 300)) return { kind: shape.bodyKind, keys: [], truncated: true };
  return { kind: shape.bodyKind, keys: dedup };
}

// ------------------------------------------------------------------------------------------ the line
const METHOD_OVERRIDE = /^x-(?:http-)?method(?:-override)?$|^x-restli-method$/i;
const METHOD_NAMES = new Set(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE", "BATCH_GET", "FINDER", "GET_ALL", "ACTION", "CREATE", "UPDATE",
  "PARTIAL_UPDATE", "BATCH_CREATE", "BATCH_UPDATE", "BATCH_DELETE", "BATCH_PARTIAL_UPDATE"]);
const BROWSER_HEADER = /^(?:user-agent|sec-ch-ua(?:-.*)?|sec-fetch-.*)$/i;

function bodyOutbound(postData: string | null): boolean {
  if (!postData) return false;
  let body: unknown;
  try { body = JSON.parse(postData); } catch {
    try { return [...new URLSearchParams(postData)].some(([k, v]) => namesOutbound(k) || namesOutbound(v)); } catch { return namesOutbound(postData.slice(0, 200_000)); }
  }
  let nodes = 0;
  const walk = (v: unknown, depth: number): boolean => {
    if (++nodes > 20_000 || depth > 32) return true;
    if (typeof v === "string") return namesOutbound(v);
    if (Array.isArray(v)) return v.some((x) => walk(x, depth + 1));
    if (v && typeof v === "object") return Object.entries(v as Record<string, unknown>).some(([k, x]) => namesOutbound(k) || walk(x, depth + 1));
    return false;
  };
  return walk(body, 0);
}

// Why the gate passed or blocked it, from the marks its record carries (the gate's own words).
function whyOf(s: GateSight): string | undefined {
  const r = s.rec;
  if (s.why === "claimed_failed") return s.why;
  if (r.quiet) return "quiet";
  if (r.telemetry) return "telemetry";
  if (r.afterSend) return "after_send";
  if (r.renderAfterSend) return "render_after_send";
  if (r.typing) return "typing";
  if (r.background) return "background";
  if (r.unbound) return "unbound";
  if (r.rendering) return "rendering";
  if (r.blockedFor) return r.blockedFor;
  if (r.readDuringClaim) return "read";
  if (s.why) return s.why;
  return s.decision === "blocked" ? (r.attemptId ? "unrelated" : "blocked") : undefined;
}

export function shapeLine(s: GateSight): ShapeLine {
  const { rec: r, headers, postData } = s;
  const method = r.method.toUpperCase();
  let u: URL | undefined;
  try { u = new URL(r.url); } catch { u = undefined; }
  const frame = method === "WS_SEND" || method === "WS_CONNECT";
  // A non-web scheme (chrome-extension:, ...) keeps the scheme only: its host and path can name an extension or a file.
  // [open-conversation r5]
  const web = !!u && !nonWebScheme(r.url);
  const line: ShapeLine = {
    v: 1,
    at: r.at,
    origin: !u ? "invalid" : !web ? u.protocol : u.protocol === "ws:" || u.protocol === "wss:" ? `${u.protocol}//${u.host}` : u.origin,
    method,
    path: !u ? "{seg}" : !web ? "-" : pathTemplate(u.pathname, method, r.resourceType, !!r.mainFrame),
    type: r.resourceType,
    query: web ? queryShape(u!.searchParams) : [],
    body: frame ? { kind: "frame", keys: [] } : bodyOf(postData),
    action: frame ? true : namesAnAction(r.url, headers, postData, method),
    outbound: frame ? true : (!!u && (namesOutbound(canonicalPath(r.url) ?? u.pathname) || [...u.searchParams].some(([k, v]) => namesOutbound(k) || namesOutbound(v)))) || bodyOutbound(postData),
    headerOutbound: Object.entries(headers).some(([k, v]) => !BROWSER_HEADER.test(k) && namesOutbound(String(v))),
    decision: s.decision,
    phase: s.phase,
  };
  if (r.graphqlOperation !== undefined) line.gql = r.graphqlOperation === null ? "opaque" : r.graphqlOperation;
  const op = web ? persistedOperationName(r.url) : undefined;
  if (op && codeName(op)) line.op = op;
  // Every override header, its value kept exactly when it is a method name (the live rule matches it exactly).
  const overs = Object.entries(headers).filter(([k]) => METHOD_OVERRIDE.test(k)).map(([k, v]) => {
    const m = String(v).trim();
    return { header: k.toLowerCase(), method: /^[A-Za-z_]{1,24}$/.test(m) && METHOD_NAMES.has(m.toUpperCase()) ? m : "<value>" };
  });
  if (overs.length) line.overrides = overs;
  const why = whyOf(s);
  if (why) line.why = why;
  if (r.unrelated && s.decision === "blocked") line.unrelated = true;
  if (s.tool) line.tool = s.tool;
  if (r.attemptId) line.attempt = r.attemptId;
  if (r.mainFrame) line.main = true;
  return line;
}

// The requests a tool's refusal answers for, as shapes only (open-conversation round 4: a click was refused for 9 to 10
// requests nobody could name): each one's method, its path, an action or operation name its query keeps under a name key
// (action=...), a persisted read's operation name, its GraphQL operation type and the gate's reason. Identical shapes are
// counted; at most `max` are shown, then how many more. Never a value.
//
// Stricter than a shape line (review f1), since the model and the run record read it: a lower-case word or slug can be a
// person (omar-haddad) and a word under a name key can be typed text (type=confidential). So only a program's own names
// stay: camelCase words (markAllMessagesAsSeen), versions and a few generic API words; every other part is {seg}, and
// any other query value is "...". The run's shape log keeps the fuller shape.
const REFUSAL_NAME = /^[a-z]+(?:[A-Z][a-z0-9]*)+$/;
const REFUSAL_WORDS = new Set(["api", "graphql", "rest", "rpc", "realtime", "connect", "ws"]);
const refusalPart = (seg: string): string => (REFUSAL_NAME.test(seg) || VERSION.test(seg) || REFUSAL_WORDS.has(seg) ? seg : "{seg}");
export function blockedShapes(blocked: GatedRequest[], max = 5): string {
  const counts = new Map<string, number>();
  for (const r of blocked) { const k = blockedShape(r); counts.set(k, (counts.get(k) ?? 0) + 1); }
  const all = [...counts];
  const more = all.slice(max).reduce((n, [, c]) => n + c, 0);
  return all.slice(0, max).map(([k, c]) => (c > 1 ? `${k} (${c} times)` : k)).join("; ") + (more ? `; and ${more} more` : "");
}
function blockedShape(r: GatedRequest): string {
  const method = r.method.toUpperCase();
  let u: URL | undefined;
  try { u = new URL(r.url); } catch { u = undefined; }
  const path = !u ? "{seg}" : u.pathname.length > MAX_PATH ? "{long}" : u.pathname.split("/").map((seg) => (seg === "" ? seg : refusalPart(seg))).join("/");
  const names = u ? [...u.searchParams].filter(([k]) => NAME_QUERY_KEY.test(k)).slice(0, MAX_QUERY).map(([k, v]) => `${k}=${REFUSAL_NAME.test(v) ? v : "..."}`) : [];
  const op = persistedOperationName(r.url);
  const marks = [
    ...(op && REFUSAL_NAME.test(op) ? [`operation ${op}`] : []),
    ...(r.graphqlOperation ? [`graphql ${r.graphqlOperation}`] : r.graphqlOperation === null ? ["graphql opaque"] : []),
    r.background ? "background" : r.typing ? "typing" : r.blockedFor ?? (r.strict ? "strict_site" : "blocked"),
  ];
  return `${method} ${path}${names.length ? `?${names.join("&")}` : ""} (${marks.join(", ")})`;
}

// One run's shape lines: appended to <stateRoot>/<runDir>/shapes.jsonl (mode 600). Outside a claim a shape the run
// already wrote (same decision and marks) is not written again, except a blocked one in a new op window of a tool
// (open-conversation round 2: a refused type must name its requests even when navigate already logged the same shape),
// and at most 20,000 distinct ones; during claims every
// line, at most 5,000. When a limit is reached one capped marker is written, and a replay over that run fails. A log
// prunes shape files older than 14 days in its runs folder, at most once an hour per folder.
const PRUNED = new Map<string, number>();
export class ShapeLog implements ShapeSink {
  readonly path: string;
  private readonly seen = new Set<string>();
  private outside = 0;
  private claim = 0;
  private capped = false;
  private broken = false;

  constructor(runFolder: string, now = Date.now()) {
    this.path = join(runFolder, SHAPES_FILE);
    const root = dirname(runFolder);
    if (now - (PRUNED.get(root) ?? -Infinity) > 3600_000) { PRUNED.set(root, now); pruneShapes(root, now); }
  }

  see(s: GateSight): void {
    if (this.broken || this.capped) return;
    const line = shapeLine(s);
    if (line.phase === "outside") {
      const { at: _at, ...rest } = line;
      const key = JSON.stringify(rest) + (line.decision === "blocked" && s.op !== undefined ? `#${s.op}` : "");
      if (this.seen.has(key)) return;
      if (this.outside >= MAX_OUTSIDE_LINES) { this.cap(line.at); return; }
      this.seen.add(key);
      this.outside += 1;
    } else if (++this.claim > MAX_CLAIM_LINES) { this.cap(line.at); return; }
    this.write(line);
  }

  private cap(at: string): void {
    this.capped = true;
    this.write({ v: 1, at, origin: "*", method: "-", path: "-", type: "-", query: [], body: { kind: "empty", keys: [] }, action: false, outbound: false,
      headerOutbound: false, decision: "blocked", phase: "outside", capped: true });
  }

  private write(line: ShapeLine): void {
    try {
      mkdirSync(dirname(this.path), { recursive: true });
      appendFileSync(this.path, `${JSON.stringify(line)}\n`, { mode: RUN_FILE_MODE });
    } catch { this.broken = true; }   // a full disk never stops the browser; the run just has no shapes
  }
}

// Shape files older than SHAPES_KEEP_DAYS in a runs folder (runs/<id>/shapes.jsonl), by their last write.
export function pruneShapes(runsRoot: string, now = Date.now(), days = SHAPES_KEEP_DAYS): number {
  let removed = 0;
  let ids: string[] = [];
  try { ids = readdirSync(runsRoot); } catch { return 0; }
  for (const id of ids) {
    const file = join(runsRoot, id, SHAPES_FILE);
    try {
      if (now - statSync(file).mtimeMs > days * 24 * 3600_000) { rmSync(file, { force: true }); removed += 1; }
    } catch { /* no shapes in that run */ }
  }
  return removed;
}

// Every line of one runs folder's shape files (or of a folder of .jsonl files), since a time.
export function readShapes(dir: string, since = 0): ShapeLine[] {
  const files: string[] = [];
  const visit = (d: string, depth: number) => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try { st = statSync(p); } catch { continue; }
      if (st.isDirectory() && depth < 2) visit(p, depth + 1);
      else if (st.isFile() && n.endsWith(".jsonl")) files.push(p);
    }
  };
  if (existsSync(dir)) visit(dir, 0);
  return files.flatMap((f) => readFileSync(f, "utf8").split("\n").flatMap((l) => {
    if (!l.trim()) return [];
    try { const x = JSON.parse(l) as ShapeLine; return x && x.v === 1 && Date.parse(x.at) >= since ? [x] : []; } catch { return []; }
  }));
}

// ------------------------------------------------------------------------------------------ matching by shape
// Does a rule's template fit a recorded line? "yes", "no", or "maybe" (the real value is unknown and could fit). A
// rule's class takes the same values as the line's class, or (a {hex} rule part) maybe a long {num}; a literal never
// meets a class (a literal is a code name, a class holds what is not one). Used for every safety check, so a line that
// cannot be rebuilt is still checked.
type Fit = "yes" | "no" | "maybe";
const both = (a: Fit, b: Fit): Fit => (a === "no" || b === "no" ? "no" : a === "maybe" || b === "maybe" ? "maybe" : "yes");
function partFits(classes: Classes, rule: string, line: string): Fit {
  const rc = isToken(rule), lc = isToken(line);
  if (!rc && !lc) return rule === line ? "yes" : "no";
  if (rc && !lc) return classByToken(classes, rule)?.[1].test(line) ? "yes" : "no";
  if (!rc && lc) return "maybe";
  if (rule === line) return "yes";
  return rule === "{hex}" && line === "{num}" ? "maybe" : line === "{long}" || rule === "{long}" ? "maybe" : "no";
}
export function pathFits(rule: string, line: string): Fit {
  if (line === "{long}") return "maybe";
  const a = rule.split("/"), b = line.split("/");
  if (a.length !== b.length) return "no";
  return a.reduce<Fit>((f, seg, i) => both(f, partFits(SEGMENT_CLASSES, seg, b[i]!)), "yes");
}
function queryFits(rule: [string, string][], line: [string, string][]): Fit {
  if (line.some(([k]) => k === "<key>")) return "maybe";
  if (rule.length !== line.length || new Set(line.map(([k]) => k)).size !== line.length) return "no";
  const want = new Map(rule);
  return line.reduce<Fit>((f, [k, v]) => {
    const r = want.get(k);
    if (r === undefined) return "no";
    const persisted = (t: string) => t.match(/^([A-Za-z_][A-Za-z0-9_]*)\.\{hex\}$/)?.[1];
    const fit = persisted(r) !== undefined || persisted(v) !== undefined ? (r === v ? "yes" : persisted(r) === undefined || persisted(v) === undefined ? "maybe" : "no") : partFits(VALUE_CLASSES, r, v);
    return both(f, fit);
  }, "yes");
}
// The address only (origin, method, path, query): what every safety check uses.
function addressFits(rule: { method: string; template: { path: string; query?: [string, string][] } }, origin: string, l: ShapeLine): Fit {
  if (l.capped || l.origin !== origin || l.method !== rule.method) return "no";
  const q = rule.template.query ? queryFits(rule.template.query, l.query) : "yes";
  return both(pathFits(rule.template.path, l.path), q);
}

const best = (fits: Fit[]): Fit => (fits.includes("yes") ? "yes" : fits.includes("maybe") ? "maybe" : "no");
// Everything afterSendHousekeeping checks, by shape: the address, never a page load or a stream, no GraphQL, a JSON or
// empty body not cut short whose key set is one of the rule's, and exactly the override the rule names (or none).
function housekeepingFits(rule: Rules["hk"][number], origin: string, l: ShapeLine): Fit {
  const address = addressFits(rule, origin, l);
  if (address === "no") return "no";
  if (l.main || ["document", "websocket", "eventsource"].includes(l.type) || l.gql) return "no";
  if (l.body.truncated || (l.body.kind !== "json" && l.body.kind !== "empty")) return "no";
  const overs = l.overrides ?? [];
  let over: Fit;
  if (rule.override) over = overs.length !== 1 || overs[0]!.header !== "x-http-method-override" ? "no" : overs[0]!.method === "<value>" ? "maybe" : rule.override.test(overs[0]!.method) ? "yes" : "no";
  else over = overs.length ? "no" : "yes";
  const keys = [...l.body.keys].sort().join("\n");
  const body: Fit = l.body.keys.some((k) => k.includes("<key>")) ? "maybe" : rule.shapes.some((sh) => [...sh].sort().join("\n") === keys) ? "yes" : "no";
  return both(address, both(over, body));
}

// ------------------------------------------------------------------------------------------ drafts
// A draft is a file for the integrator, never a live change. Patterns are strings (RegExp sources, anchored), each with
// the template it was made from; replay refuses a pattern that is not its template's.
export interface DraftHousekeeping {
  method: string; path: string; query: Record<string, string>; override?: string; shapes: string[][];
  template: { path: string; query: [string, string][] };
  seen: number; attempts: string[];
}
export interface DraftRender { path: string; template: { path: string }; seen: number; attempts: string[] }
export interface Draft {
  v: 1;
  site: string;
  madeAt: string;
  since: string;
  lines: number;
  cappedRuns: number;
  afterSendHousekeeping: DraftHousekeeping[];
  renderPosts: DraftRender[];
  notDrafted: { method: string; path: string; why: string; seen: number }[];
  navigateFailed: { method: string; path: string; why: string; seen: number }[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
const unanchored = (re: RegExp) => re.source.replace(/^\^/, "").replace(/\$$/, "");

// The anchored pattern a path template stands for: literal segments exactly, each class by its pattern.
export function pathPattern(template: string): string {
  return `^${template.split("/").map((seg) => {
    const c = isToken(seg) ? classByToken(SEGMENT_CLASSES, seg) : undefined;
    return c ? `(?:${unanchored(c[1])})` : escapeRe(seg);
  }).join("\\/")}$`;
}
export function valuePattern(token: string): string {
  const m = token.match(/^([A-Za-z_][A-Za-z0-9_]*)\.\{hex\}$/);
  if (m) return `^${escapeRe(m[1]!)}\\.[0-9a-f]{6,128}$`;
  const c = isToken(token) ? classByToken(VALUE_CLASSES, token) : undefined;
  return c ? c[1].source : `^${escapeRe(token)}$`;
}
// Why a template cannot be a drafted rule, or undefined: a class that can spell a word (free text, an id), no fixed
// part of three characters or more, or a first segment that is a class.
function templateProblem(path: string, query: [string, string][] = []): string | undefined {
  const segs = path.split("/").filter(Boolean);
  if (path === "{long}" || segs.some((s) => isToken(s) && !DRAFT_CLASSES.has(s))) return "a part of the path is free text or an id: pin it by hand";
  if (!segs.length || isToken(segs[0]!) || !segs.some((s) => !isToken(s) && s.length >= 3)) return "too wide: the path has no fixed part";
  if (query.some(([k, v]) => k === "<key>" || (isToken(v) && !DRAFT_CLASSES.has(v)))) return "a query value is free text: pin it by hand";
  return undefined;
}

const SENDER_WHYS = new Set(["claimed", "claimed_failed"]);
// Per attempt: was its one claimed request answered 2xx and not failed after (tools.ts sentOk)? From the claimed line
// (one, written as it left) and no claimed_failed line. A line's phase after_2xx says its answer began 2xx.
function sentOk(lines: ShapeLine[]): Map<string, boolean> {
  const by = new Map<string, { sent: number; failed: boolean; after: boolean }>();
  for (const l of lines) {
    if (!l.attempt) continue;
    const a = by.get(l.attempt) ?? { sent: 0, failed: false, after: false };
    if (l.why === "claimed") a.sent += 1;
    if (l.why === "claimed_failed") a.failed = true;
    if (l.phase === "after_2xx") a.after = true;
    by.set(l.attempt, a);
  }
  return new Map([...by].map(([k, a]) => [k, a.sent === 1 && !a.failed && a.after]));
}

// Counted against the send as tools.ts counts it: blocked during the claim, not the claimed request, not quiet, not
// telemetry, and not marked after_send / render_after_send while the send was ok.
function counts(l: ShapeLine, ok: boolean): boolean {
  if (!l.unrelated || l.why === "quiet" || l.why === "telemetry") return false;
  return !((l.why === "after_send" || l.why === "render_after_send") && ok);
}

export function draftRules(lines: ShapeLine[], site: string, opts: { since?: string; now?: Date } = {}): Draft {
  const origin = new URL(site).origin;
  const mine = lines.filter((l) => l.origin === origin || l.capped);
  const ok = sentOk(mine);
  const draft: Draft = {
    v: 1, site: origin, madeAt: (opts.now ?? new Date()).toISOString(), since: opts.since ?? "", lines: mine.length, cappedRuns: mine.filter((l) => l.capped).length,
    afterSendHousekeeping: [], renderPosts: [], notDrafted: [], navigateFailed: [],
  };
  const groupKey = (l: ShapeLine) => JSON.stringify([l.method, l.path, [...l.query].sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1])), l.overrides ?? null]);
  const groups = new Map<string, ShapeLine[]>();
  for (const l of mine) {
    if (l.capped || l.phase !== "after_2xx" || l.decision !== "blocked" || !l.attempt || !ok.get(l.attempt) || !counts(l, true)) continue;
    const k = groupKey(l);
    groups.set(k, [...(groups.get(k) ?? []), l]);
  }
  for (const g of groups.values()) {
    const l = g[0]!;
    const attempts = [...new Set(g.flatMap((x) => x.attempt ? [x.attempt] : []))].sort();
    const no = (why: string) => draft.notDrafted.push({ method: l.method, path: l.path, why, seen: g.length });
    const hk = { method: l.method, template: { path: l.path, query: l.query } };
    if (["GET", "HEAD", "OPTIONS", "WS_SEND", "WS_CONNECT"].includes(l.method)) { no("a read or a frame: the gate already decides those"); continue; }
    if (g.some((x) => x.main || x.type === "document" || x.type === "websocket" || x.type === "eventsource")) { no("a page load or a stream"); continue; }
    if (g.some((x) => x.gql)) { no("GraphQL: a rule never excuses it"); continue; }
    if (g.some((x) => x.body.truncated || (x.body.kind !== "json" && x.body.kind !== "empty"))) { no("its body is not JSON or empty, or is cut short"); continue; }
    if (g.some((x) => x.body.keys.some((key) => key.includes("<key>")))) { no("a body key is not a code name"); continue; }
    const problem = templateProblem(l.path, l.query);
    if (problem) { no(problem); continue; }
    if (new Set(l.query.map(([q]) => q)).size !== l.query.length) { no("a query key repeats"); continue; }
    // A rule that would fit a request naming an action, or one blocked before a send's answer, is never drafted.
    if (mine.some((x) => x.action && addressFits(hk, origin, x) !== "no")) { no("names an action, or its address also carries one: a rule never excuses it"); continue; }
    if (mine.some((x) => x.phase === "during" && x.unrelated && addressFits(hk, origin, x) !== "no")) { no("also blocked before the send's answer: it may be part of the send"); continue; }
    if (mine.some((x) => SENDER_WHYS.has(x.why ?? "") && addressFits(hk, origin, x) !== "no")) { no("the send's own address"); continue; }
    // The page also sends it outside a claim (it renders through it), and nothing in it names an outbound action:
    // a rendering POST (renderAfterSend then checks every value at the send). Otherwise an exact housekeeping rule.
    const leftOutside = mine.some((x) => x.phase === "outside" && x.decision === "left" && x.method === "POST" && pathFits(l.path, x.path) === "yes");
    if (l.method === "POST" && leftOutside && !l.query.length && !l.overrides && g.every((x) => !x.outbound && !x.headerOutbound)) {
      draft.renderPosts.push({ path: pathPattern(l.path), template: { path: l.path }, seen: g.length, attempts });
      continue;
    }
    const overs = l.overrides ?? [];
    if (overs.length > 1 || overs.some((o) => o.header !== "x-http-method-override" || o.method === "<value>")) { no("its method-override headers are not one X-HTTP-Method-Override with a method"); continue; }
    const shapes = [...new Map(g.map((x) => [JSON.stringify(x.body.keys), [...x.body.keys]])).values()];
    const rule: DraftHousekeeping = {
      method: l.method, path: pathPattern(l.path), query: Object.fromEntries(l.query.map(([q, v]) => [q, valuePattern(v)])), shapes,
      template: { path: l.path, query: l.query }, seen: g.length, attempts,
    };
    if (overs[0]) rule.override = `^${escapeRe(overs[0].method)}$`;
    draft.afterSendHousekeeping.push(rule);
  }
  // What made a navigate fail: a page load or a rendering POST blocked outside a claim. No rule excuses those (they
  // name an action, or move the page); listed for a person to look at.
  const nav = new Map<string, { method: string; path: string; why: string; seen: number }>();
  for (const l of mine) {
    if (l.capped || l.phase !== "outside" || l.decision !== "blocked" || !(l.main || l.why === "rendering")) continue;
    const why = l.main ? `the page moved itself (${l.why ?? "blocked"})` : "a rendering POST named an action";
    const k = `${l.method} ${l.path} ${why}`;
    const n = nav.get(k) ?? { method: l.method, path: l.path, why, seen: 0 };
    n.seen += 1;
    nav.set(k, n);
  }
  draft.navigateFailed = [...nav.values()].sort((a, b) => b.seen - a.seen);
  return draft;
}

// A draft's patterns as the site profile holds them.
export function rulesFromDraft(d: Pick<Draft, "afterSendHousekeeping" | "renderPosts">): { afterSendHousekeeping: HousekeepingRule[]; renderPosts: RegExp[] } {
  return {
    afterSendHousekeeping: d.afterSendHousekeeping.map((r) => ({
      method: r.method, path: new RegExp(r.path), query: Object.fromEntries(Object.entries(r.query).map(([k, v]) => [k, new RegExp(v)])),
      ...(r.override ? { override: new RegExp(r.override) } : {}), shapes: r.shapes.map((s) => [...s]),
    })),
    renderPosts: d.renderPosts.map((r) => new RegExp(r.path)),
  };
}

// The draft as TypeScript for site.ts, for the integrator to paste after a clean replay.
export function draftSnippet(d: Draft): string {
  const re = (s: string) => `/${s.replace(/(?<!\\)\//g, "\\/")}/`;
  const out = [`// Drafted by egress-draft from shape lines of ${d.site} since ${d.since || "the start"}; merge only after a clean egress-replay.`];
  out.push("afterSendHousekeeping: [");
  for (const r of d.afterSendHousekeeping) {
    const q = Object.entries(r.query).map(([k, v]) => `${JSON.stringify(k)}: ${re(v)}`).join(", ");
    out.push(`  { method: ${JSON.stringify(r.method)}, path: ${re(r.path)}, query: { ${q} }${r.override ? `, override: ${re(r.override)}` : ""}, shapes: ${JSON.stringify(r.shapes)} },  // seen ${r.seen}`);
  }
  out.push("],", "renderPosts: [");
  for (const r of d.renderPosts) out.push(`  ${re(r.path)},  // seen ${r.seen}`);
  out.push("],");
  return out.join("\n");
}

// ------------------------------------------------------------------------------------------ replay
// A request rebuilt from its shape: the path and query from their kept parts and a sample of each class, the body from
// its key names with a placeholder in each value, the override headers with their methods. Enough for the gate's own
// functions; never the real request. undefined when its shape cannot be rebuilt faithfully (then it is never excused).
export interface Rebuilt { info: NetworkRequestInfo; headers: Record<string, string>; postData: string | null; mainFrame: boolean }
export function rebuild(l: ShapeLine): Rebuilt | undefined {
  if (l.capped || l.origin === "invalid" || l.path === "{long}" || l.body.truncated || l.body.kind === "frame") return undefined;
  const path = l.path.split("/").map((seg) => {
    const c = isToken(seg) ? classByToken(SEGMENT_CLASSES, seg) : undefined;
    return c ? c[2] : seg;
  }).join("/");
  const q = new URLSearchParams();
  for (const [k, v] of l.query) {
    if (k === "<key>") return undefined;
    const persisted = v.match(/^([A-Za-z_][A-Za-z0-9_]*)\.\{hex\}$/);
    const c = isToken(v) ? classByToken(VALUE_CLASSES, v) : undefined;
    q.append(k, persisted ? `${persisted[1]}.0a0a0a0a` : c ? c[2] : v);
  }
  const search = q.toString();
  const url = `${l.origin}${path}${search ? `?${search}` : ""}`;
  const headers: Record<string, string> = {};
  for (const o of l.overrides ?? []) {
    if (o.method === "<value>" || o.header in headers) return undefined;
    headers[o.header] = o.method;
  }
  let postData: string | null = null;
  if (l.body.kind === "json") {
    if (l.body.keys.some((k) => k.includes("<key>"))) return undefined;
    postData = JSON.stringify(bodyFromKeys(l.body.keys));
    const back = renderSignature({}, postData);
    if (back.truncated || back.keys.join("\n") !== [...l.body.keys].sort().join("\n")) return undefined;
  } else if (l.body.kind !== "empty") return undefined;
  const info: NetworkRequestInfo = { method: l.method, url, resourceType: l.type };
  if (l.gql) info.graphqlOperation = l.gql === "opaque" ? null : l.gql;
  return { info, headers, postData, mainFrame: !!l.main };
}

// A JSON body whose key paths (renderSignature's: a.b, list[], list[].x, {} for an empty object) are these.
function bodyFromKeys(keys: string[]): unknown {
  if (keys.length === 1 && keys[0] === "(value)") return "x";
  if (keys.length === 1 && keys[0] === "{}") return {};
  type Node = { fields: Map<string, Node>; scalar: boolean; items?: Node; itemScalar: boolean };
  const node = (): Node => ({ fields: new Map(), scalar: false, itemScalar: false });
  const root = node();
  for (const key of keys) {
    let at = root;
    const parts = key.split(".");
    parts.forEach((part, i) => {
      const m = part.match(/^(.*?)((?:\[\])*)$/)!;
      const depth = m[2]!.length / 2;
      const last = i === parts.length - 1;
      let cur = at.fields.get(m[1]!);
      if (!cur) { cur = node(); at.fields.set(m[1]!, cur); }
      for (let d = 0; d < depth; d++) {
        if (last && d === depth - 1) { cur.itemScalar = true; break; }
        cur.items ??= node();
        cur = cur.items;
      }
      if (last && depth === 0) cur.scalar = true;
      at = cur;
    });
  }
  const value = (n: Node): unknown => {
    if (n.items || n.itemScalar) return [...(n.items ? [value(n.items)] : []), ...(n.itemScalar ? ["x"] : [])];
    if (n.fields.size) return Object.fromEntries([...n.fields].map(([k, c]) => [k, value(c)]));
    return n.scalar ? "x" : {};
  };
  return value(root);
}

export interface ReplayReport {
  ok: boolean;
  failures: string[];
  excused: { method: string; path: string; by: string; phase: ShapePhase; count: number }[];
  stillCounting: { method: string; path: string; phase: ShapePhase; why: string; count: number }[];
  attempts: { attempt: string; before: number; after: number; settledByVerifier: boolean }[];
  unreplayable: number;
  newNavigateRefusals: number;      // outside a claim: blocked POSTs on a new rendering path (navigate refuses those pages)
}

type Rules = { hk: (HousekeepingRule & { template: { path: string; query: [string, string][] } })[]; render: { re: RegExp; template: { path: string } }[] };

// The draft's rules, checked: every pattern is its template's, every template is draftable. Failures are listed.
function checkedRules(draft: Pick<Draft, "afterSendHousekeeping" | "renderPosts">, failures: string[]): Rules {
  const rules: Rules = { hk: [], render: [] };
  for (const r of draft.afterSendHousekeeping) {
    const t = r.template;
    if (!t || typeof t.path !== "string" || !Array.isArray(t.query)) { failures.push(`${r.method} ${r.path}: no template; replay cannot check a rule written by hand`); continue; }
    const problem = templateProblem(t.path, t.query);
    if (problem) failures.push(`${r.method} ${t.path}: ${problem}`);
    const want = Object.fromEntries(t.query.map(([k, v]) => [k, valuePattern(v)]));
    if (r.path !== pathPattern(t.path) || JSON.stringify(Object.entries(r.query).sort()) !== JSON.stringify(Object.entries(want).sort())) {
      failures.push(`${r.method} ${t.path}: its patterns are not its template's (edited by hand?)`);
    }
    if (r.override !== undefined && !/^\^[A-Za-z_]{1,24}\$$/.test(r.override)) failures.push(`${r.method} ${t.path}: its override is not one exact method`);
    rules.hk.push({ ...rulesFromDraft({ afterSendHousekeeping: [r], renderPosts: [] }).afterSendHousekeeping[0]!, template: t });
  }
  for (const r of draft.renderPosts) {
    if (!r.template || typeof r.template.path !== "string") { failures.push(`POST ${r.path}: no template; replay cannot check a rule written by hand`); continue; }
    const problem = templateProblem(r.template.path);
    if (problem) failures.push(`POST ${r.template.path}: ${problem}`);
    if (r.path !== pathPattern(r.template.path)) failures.push(`POST ${r.template.path}: its pattern is not its template's (edited by hand?)`);
    rules.render.push({ re: new RegExp(r.path), template: r.template });
  }
  return rules;
}

// The draft on the recorded shapes. Safety, by shape on every line (one that cannot be rebuilt included): no rule may
// fit (yes or maybe) a request that names an action (a rendering path: renderAfterSend refuses those itself), a request
// blocked during a claim before the send's answer, or a claimed send; no run's log may be cut short. Excused, only by
// both the shape and the gate's own function (afterSendHousekeeping, renderAfterSend) on the rebuilt request, after the
// claimed request's 2xx, while that send stayed ok. "settledByVerifier": nothing blocked counts against that attempt
// after the draft (the verifier's own proof then decides).
export function replay(draft: Pick<Draft, "site" | "afterSendHousekeeping" | "renderPosts">, lines: ShapeLine[]): ReplayReport {
  const origin = new URL(draft.site).origin;
  const origins = new Set([origin]);
  const failures: string[] = [];
  const rules = checkedRules(draft, failures);
  const mine = lines.filter((l) => l.origin === origin || l.capped);
  const ok = sentOk(mine);
  const excused = new Map<string, ReplayReport["excused"][number]>();
  const still = new Map<string, ReplayReport["stillCounting"][number]>();
  const perAttempt = new Map<string, { before: number; after: number }>();
  let unreplayable = 0;
  let newRefusals = 0;
  if (mine.some((l) => l.capped)) failures.push("a run's shape log was cut short (capped): lines that could fail this draft may be missing");
  for (const l of mine) {
    if (l.capped) continue;
    // Safety checks use the address alone (wider than the gate); excusing needs the whole shape and the gate's function.
    const hkAddress = best(rules.hk.map((r) => addressFits(r, origin, l)));
    const hkWhole = best(rules.hk.map((r) => housekeepingFits(r, origin, l)));
    const renderFit = l.method !== "POST" ? "no" : best(rules.render.map((r) => addressFits({ method: "POST", template: { path: r.template.path } }, origin, l)));
    const anyFit = hkAddress !== "no" || renderFit !== "no";
    if (hkAddress !== "no" && l.action) failures.push(`${l.method} ${l.path} (${l.phase}) names an action, and a housekeeping rule may fit it`);
    if (anyFit && SENDER_WHYS.has(l.why ?? "")) failures.push(`${l.method} ${l.path} is the claimed send's own shape, and a rule may fit it`);
    if (anyFit && l.phase === "during" && l.unrelated) failures.push(`${l.method} ${l.path} was blocked during the claim before the send's answer, and a rule may fit it`);
    if (l.phase === "outside" && l.decision === "blocked" && renderFit !== "no") newRefusals += 1;
    if (l.phase === "outside" || l.decision !== "blocked" || !l.attempt) continue;
    const sendOk = ok.get(l.attempt) ?? false;
    if (!counts(l, sendOk)) continue;
    const a = perAttempt.get(l.attempt) ?? { before: 0, after: 0 };
    a.before += 1;
    let by: "housekeeping" | "render" | undefined;
    if (l.phase === "after_2xx" && sendOk && anyFit) {
      const r = rebuild(l);
      if (!r) unreplayable += 1;
      else {
        const gateSays = afterSendHousekeeping(rules.hk, origins, r.info, r.headers, r.postData, r.mainFrame);
        if (hkWhole === "yes" && gateSays) by = "housekeeping";
        else if (renderFit === "yes" && !l.action && !l.outbound && !l.headerOutbound && renderAfterSend(rules.render.map((x) => x.re), origins, r.info, r.headers, r.postData)) by = "render";
        if ((hkWhole === "yes") !== gateSays) failures.push(`${l.method} ${l.path}: the shape check and the gate's own function disagree on a rule`);
      }
    }
    if (by) {
      const k = `${l.method} ${l.path} ${by}`;
      const e = excused.get(k) ?? { method: l.method, path: l.path, by, phase: l.phase, count: 0 };
      e.count += 1;
      excused.set(k, e);
    } else {
      a.after += 1;
      const k = `${l.method} ${l.path} ${l.phase} ${l.why}`;
      const s = still.get(k) ?? { method: l.method, path: l.path, phase: l.phase, why: l.why ?? "blocked", count: 0 };
      s.count += 1;
      still.set(k, s);
    }
    perAttempt.set(l.attempt, a);
  }
  for (const l of mine) if (l.attempt && l.why === "claimed" && !perAttempt.has(l.attempt)) perAttempt.set(l.attempt, { before: 0, after: 0 });
  return {
    ok: failures.length === 0,
    failures: [...new Set(failures)],
    excused: [...excused.values()],
    stillCounting: [...still.values()],
    attempts: [...perAttempt].map(([attempt, a]) => ({ attempt, ...a, settledByVerifier: a.after === 0 && (ok.get(attempt) ?? false) })).sort((x, y) => x.attempt.localeCompare(y.attempt)),
    unreplayable,
    newNavigateRefusals: newRefusals,
  };
}
