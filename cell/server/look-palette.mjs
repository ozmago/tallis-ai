// make-it-yours (decision 57): the pure part of a look, its colors and marks and the default picked from an id. No
// file, no state: the cell (look.mjs) and the sign-in app's invite page (apps/signin, growth-polish) share it, so a
// friend's invite shows the same default color and mark the inviter's Tallis has.
import { createHash } from "node:crypto";

// Each color: `hex` carries white text (contrast at least 4.5 to 1, tested), `onDark` is the same hue for text and marks
// on a dark surface (at least 4.5 to 1 on #191b19). `soft` is the light tint behind a chip or a line.
export const COLORS = Object.freeze([
  { id: "pine", hex: "#2f6b4f", onDark: "#7fcfa6" },
  { id: "teal", hex: "#1f6b73", onDark: "#73cdd6" },
  { id: "ocean", hex: "#235f96", onDark: "#8ec2f0" },
  { id: "indigo", hex: "#4a4fa8", onDark: "#aeb2f5" },
  { id: "violet", hex: "#6d4aa6", onDark: "#c7aef2" },
  { id: "plum", hex: "#8a3f86", onDark: "#eaa6e4" },
  { id: "rose", hex: "#a83a5c", onDark: "#f4a3bb" },
  { id: "brick", hex: "#a5402d", onDark: "#f5ab99" },
  { id: "amber", hex: "#8a5a12", onDark: "#e9be6f" },
  { id: "olive", hex: "#5c6a1e", onDark: "#c2d27a" },
  { id: "slate", hex: "#465566", onDark: "#b2c0cf" },
  { id: "ink", hex: "#202522", onDark: "#d6dbd7" },
].map((color) => Object.freeze({ ...color, soft: mix(color.hex, "#ffffff", 0.9) })));

// Each mark: polygons on a 24 by 24 grid, filled even-odd (a ring is its outer and inner circle). The same shapes make the
// SVG in the chat and the PNG on the home screen.
const circle = (cx, cy, r, n = 48) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((2 * Math.PI * i) / n), cy + r * Math.sin((2 * Math.PI * i) / n)]);
const star = (points, outer, inner) => Array.from({ length: points * 2 }, (_, i) => {
  const r = i % 2 === 0 ? outer : inner;
  const a = -Math.PI / 2 + (Math.PI * i) / points;
  return [12 + r * Math.cos(a), 12 + r * Math.sin(a)];
});
const dome = () => Array.from({ length: 25 }, (_, i) => [12 + 8 * Math.cos(Math.PI + (Math.PI * i) / 24), 16 + 8 * Math.sin(Math.PI + (Math.PI * i) / 24)]);
export const MARKS = Object.freeze([
  { id: "dot", polygons: [circle(12, 12, 7)] },
  { id: "diamond", polygons: [[[12, 3.5], [20.5, 12], [12, 20.5], [3.5, 12]]] },
  { id: "peak", polygons: [[[12, 4.5], [20.5, 19], [3.5, 19]]] },
  { id: "hex", polygons: [Array.from({ length: 6 }, (_, i) => [12 + 8 * Math.cos(Math.PI / 6 + (Math.PI * i) / 3), 12 + 8 * Math.sin(Math.PI / 6 + (Math.PI * i) / 3)])] },
  { id: "star", polygons: [star(5, 9, 3.9)] },
  { id: "ring", polygons: [circle(12, 12, 8), circle(12, 12, 4)] },
  { id: "plus", polygons: [[[9.5, 4], [14.5, 4], [14.5, 9.5], [20, 9.5], [20, 14.5], [14.5, 14.5], [14.5, 20], [9.5, 20], [9.5, 14.5], [4, 14.5], [4, 9.5], [9.5, 9.5]]] },
  { id: "block", polygons: [[[5.5, 5.5], [18.5, 5.5], [18.5, 18.5], [5.5, 18.5]]] },
  { id: "dome", polygons: [dome()] },
  { id: "bolt", polygons: [[[13.5, 3], [5.5, 13.5], [11, 13.5], [10, 21], [18.5, 10], [13, 10]]] },
  { id: "spark", polygons: [star(4, 9, 2.6)] },
  { id: "pair", polygons: [circle(8, 12, 4), circle(16, 12, 4)] },
].map((mark) => Object.freeze({ ...mark, path: svgPath(mark.polygons) })));

// What the chat's picker offers (the chat keeps no copy of the lists).

function mix(a, b, t) {
  const channel = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(channel(a, i) * (1 - t) + channel(b, i) * t).toString(16).padStart(2, "0")).join("")}`;
}

function svgPath(polygons) {
  const n = (v) => Number(v.toFixed(2));
  return polygons.map((points) => `M${points.map(([x, y]) => `${n(x)} ${n(y)}`).join("L")}Z`).join("");
}

// The relative luminance and contrast ratio of WCAG 2.
export function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

// The default look of one customer: two independent picks from the hash of their id. The same id, the same look.
export function defaultLook(customerId) {
  const digest = createHash("sha256").update(`tallis-look:${customerId}`).digest();
  return { color: COLORS[digest.readUInt32BE(0) % COLORS.length].id, mark: MARKS[digest.readUInt32BE(4) % MARKS.length].id };
}

export const colorOf = (id) => COLORS.find((color) => color.id === id) ?? null;
export const markOf = (id) => MARKS.find((mark) => mark.id === id) ?? null;
