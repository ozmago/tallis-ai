// google-connect lane: file reads (decision 48: reads never ask). With the drive.file scope the API itself lists only
// the files the customer picked for Tallis or Tallis made, so nothing else in the customer's storage is ever seen.
// Documents, sheets and slides are read as plain text or CSV exports; other files only when they are text.
import type { drive_v3 } from "@googleapis/drive";
import type { AccountApis } from "./client.ts";
import { AccountRefusal, statusOf } from "./calendar.ts";

export const MAX_FILES = 50;
export const FILE_TEXT_MAX = 30_000;
const DOWNLOAD_MAX_BYTES = 2_000_000;

const APP = "application/vnd.google-apps.";
const EXPORT_AS: Record<string, string> = {
  [`${APP}document`]: "text/plain",
  [`${APP}spreadsheet`]: "text/csv",
  [`${APP}presentation`]: "text/plain",
};
const TEXT_TYPES = /^(text\/|application\/(json|xml|csv|x-yaml|yaml)\b)/;

export interface FileView {
  id: string;
  name: string;
  kind: string;                    // document, spreadsheet, presentation, folder, or the file's own type
  modified?: string;
  bytes?: number;
  link?: string;
}

const FILE_FIELDS = "id,name,mimeType,modifiedTime,size,webViewLink,trashed";

export function fileView(f: drive_v3.Schema$File): FileView {
  const type = f.mimeType ?? "";
  return {
    id: f.id ?? "",
    name: f.name ?? "(no name)",
    kind: type.startsWith(APP) ? type.slice(APP.length) : type || "unknown",
    ...(f.modifiedTime ? { modified: f.modifiedTime } : {}),
    ...(f.size ? { bytes: Number(f.size) } : {}),
    ...(f.webViewLink ? { link: f.webViewLink } : {}),
  };
}

// Drive's query language quotes with single quotes; a backslash escapes.
const quoted = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

export async function listFiles(apis: AccountApis, search?: string): Promise<{ count: number; items: FileView[]; more: boolean }> {
  const q = ["trashed = false", ...(search ? [`name contains ${quoted(search)}`] : [])].join(" and ");
  const r = await apis.drive.files.list({ q, pageSize: MAX_FILES, orderBy: "modifiedTime desc", fields: `nextPageToken,files(${FILE_FIELDS})`, spaces: "drive" });
  const items = (r.data.files ?? []).map(fileView);
  return { count: items.length, items, more: !!r.data.nextPageToken };
}

export async function fileMeta(apis: AccountApis, id: string): Promise<FileView | null> {
  try {
    const r = await apis.drive.files.get({ fileId: id, fields: FILE_FIELDS });
    return r.data.trashed ? null : fileView(r.data);
  } catch (e) {
    if (statusOf(e) === 404) return null;
    throw e;
  }
}

export async function readFileText(apis: AccountApis, id: string, offset = 0): Promise<{ file: FileView; text: string; offset: number; nextOffset?: number; totalChars: number }> {
  let meta: drive_v3.Schema$File;
  try {
    meta = (await apis.drive.files.get({ fileId: id, fields: FILE_FIELDS })).data;
  } catch (e) {
    if (statusOf(e) === 404) throw new AccountRefusal("not_found", "no such file, or the customer has not picked it for Tallis");
    throw e;
  }
  if (meta.trashed) throw new AccountRefusal("not_found", "the file is in the trash");
  const type = meta.mimeType ?? "";
  let text: string;
  if (EXPORT_AS[type]) {
    const r = await apis.drive.files.export({ fileId: id, mimeType: EXPORT_AS[type] }, { responseType: "text" });
    text = String(r.data ?? "");
  } else if (TEXT_TYPES.test(type)) {
    if (Number(meta.size ?? 0) > DOWNLOAD_MAX_BYTES) throw new AccountRefusal("too_large", "the file is over 2 MB");
    const r = await apis.drive.files.get({ fileId: id, alt: "media" }, { responseType: "text" });
    text = String(r.data ?? "");
  } else {
    throw new AccountRefusal("not_text", `this kind of file (${fileView(meta).kind}) cannot be read as text; its name and details are all Tallis can see`);
  }
  const start = Math.min(Math.max(0, offset), text.length);
  const part = text.slice(start, start + FILE_TEXT_MAX);
  const next = start + part.length < text.length ? start + part.length : undefined;
  return { file: fileView(meta), text: part, offset: start, ...(next !== undefined ? { nextOffset: next } : {}), totalChars: text.length };
}
