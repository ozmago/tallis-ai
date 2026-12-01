import { IDENTITY_MARK } from "../../../cell/server/identity-mark.mjs";
// make-it-yours item 4 (decision 57, Jev 0.95 for most word of mouth): a "done by my Tallis" card the customer may
// share, made from a finished action with proof, in their color. Counts only (decision 53): it is built from the kinds
// of what was done and the look, never from a target, a person's name, a page or a message. The functions below take
// nothing else, so nothing else can reach the image. Only i18n.ts at runtime (it runs in Node, in English): the tests run
// this file in Node. The words are in the chat's language when the card is made.
import type { EndReport, OutwardKind, Receipt } from "./types";
import type { Look } from "./types";
import { t } from "./i18n.ts";

export type ShareCounts = Partial<Record<OutwardKind, number>>;
// What the image says: the title and one line per kind of thing done, in the customer's color and mark. Never the
// name the customer typed for their Tallis (review: it may be a person's name or an address).
export type ShareCard = { title: string; lines: string[]; hex: string; markPath: string; defaultMark?: boolean; site: string };
// The sheet in the shell: the card, its picture once drawn, a share on its way.
export type ShareSheet = { card: ShareCard; url: string | null; file: File | null; error: string; shared: boolean };
// share-invite: one of the customer's invite links for the card's text (null: none left), and whether it goes with it.
export type CardInvite = { url: string | null; on: boolean };

export const SHARE_TITLE = () => t("share.title");
export const SHARE_SITE = "tallis.works";
// Two kinds that read the same to a friend are one line (an invitation with or without a note). The group is the
// catalog key of the line's words ("1 invitation sent", "2 invitations sent").
type LineKey = "share.invites" | "share.messages" | "share.changes" | "share.uploads" | "share.apps" | "share.calls";
const WORDS: Record<OutwardKind, LineKey> = {
  "linkedin.connect": "share.invites",
  "linkedin.connect_note": "share.invites",
  "linkedin.message": "share.messages",
  "web.other": "share.changes",
  "web.upload": "share.uploads",
  "mcp.tool": "share.apps",
  "phone.call": "share.calls",
};

// A receipt that may be shared: done, checked on the page (its evidence, or the proof lane's picture), and not one line
// of a one-tap job (that job's end report has the Share instead, so a job is one card).
export function shareable(receipt: Receipt, proof: unknown = null): boolean {
  return receipt.state === "done" && !receipt.plan && (proof != null || (Array.isArray(receipt.evidence) && receipt.evidence.length > 0));
}
export const countsOfReceipt = (receipt: Receipt): ShareCounts => ({ [receipt.kind]: 1 });
export function countsOfReport(report: EndReport): ShareCounts {
  const counts: ShareCounts = {};
  for (const done of report.done) if (WORDS[done.kind]) counts[done.kind] = (counts[done.kind] ?? 0) + 1;
  return counts;
}

export function shareLines(counts: ShareCounts): string[] {
  const groups = new Map<LineKey, number>();
  for (const [kind, n] of Object.entries(counts) as [OutwardKind, number][]) {
    const key = WORDS[kind];
    if (!key || !Number.isInteger(n) || n < 1) continue;
    groups.set(key, (groups.get(key) ?? 0) + Math.min(n, 9999));
  }
  return [...groups].map(([key, n]) => t(key, n));
}

// The card from the counts and the look's color and mark alone.
export function shareCard(look: Pick<Look, "color" | "mark"> & Partial<Pick<Look, "custom">>, counts: ShareCounts): ShareCard | null {
  const lines = shareLines(counts);
  if (!lines.length) return null;
  return { title: SHARE_TITLE(), lines, hex: look.color.hex, markPath: look.mark.path, defaultMark: look.custom === false, site: SHARE_SITE };
}
// inviteUrl: share-invite, the customer's own invite in place of the site.
export const shareText = (card: ShareCard, inviteUrl: string | null = null) => `${card.title}: ${card.lines.join(", ")}. ${inviteUrl ?? card.site}`;

// The picture: 1080 by 1080, the chosen color full bleed, the mark, and white title, counts and site.
export function drawShareCard(card: ShareCard, canvas: HTMLCanvasElement): void {
  const size = 1080;
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext("2d");
  if (!g) throw new Error("no canvas here");
  const sans = getComputedStyle(document.documentElement).getPropertyValue("--sans").trim() || "sans-serif";
  g.fillStyle = card.hex;
  g.fillRect(0, 0, size, size);
  g.fillStyle = "#ffffff";
  g.save();
  g.translate(96, 120);
  if (card.defaultMark) {
    g.scale(1.92, 1.92); // approved 100-unit vector at the existing 192px placement
    g.fillStyle = IDENTITY_MARK.cream;
    g.strokeStyle = IDENTITY_MARK.ink;
    g.lineWidth = 3;
    g.lineJoin = "round";
    const body = new Path2D(IDENTITY_MARK.body);
    g.fill(body); g.stroke(body);
    if (IDENTITY_MARK.curl) { g.fillStyle = IDENTITY_MARK.rust; g.fill(new Path2D(IDENTITY_MARK.curl)); }
    g.fillStyle = IDENTITY_MARK.ink;
    for (const eye of IDENTITY_MARK.eyes) {
      g.save(); g.translate(eye.cx, eye.cy); g.rotate(-20 * Math.PI / 180);
      g.beginPath(); g.ellipse(0, 0, eye.rx, eye.ry, 0, 0, Math.PI * 2); g.fill(); g.restore();
    }
  } else {
    g.scale(8, 8);   // the customer's existing 24-unit mark at 192 px
    g.fill(new Path2D(card.markPath), "evenodd");
  }
  g.restore();
  g.textBaseline = "alphabetic";
  g.font = `700 92px ${sans}`;
  g.fillText(card.title, 96, 480, size - 192);
  g.font = `500 60px ${sans}`;
  card.lines.slice(0, 4).forEach((line, i) => g.fillText(line, 96, 600 + i * 84, size - 192));
  g.globalAlpha = 0.86;
  g.font = `500 40px ${sans}`;
  g.fillText(card.site, 96, size - 96, size - 192);
  g.globalAlpha = 1;
}
