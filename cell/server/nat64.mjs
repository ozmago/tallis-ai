// The NAT64 prefix for the cell's egress rule (hosts-small, st-egress-followups). On an IPv6-only host a NAT64 gateway
// reaches IPv4 sites through addresses that embed the IPv4 one under a prefix (RFC 6052). The rule (cell/egress.sh)
// allows only 2000::/3, so the well-known prefix 64:ff9b::/96 is refused outright (IPv4 sites unreachable), while a
// network-specific prefix inside 2000::/3 would let Chromium reach a private or metadata IPv4 address through the
// gateway. Given the prefix, this prints every special-use IPv4 block embedded under it, which the rule rejects, and
// whether the prefix is the well-known kind (the rule then allows the rest of it: public IPv4 through NAT64).
//
//   node nat64.mjs elements <prefix>/<len> <ipv4 cidr, ...>   two lines: "global" or "well-known", then the IPv6 blocks
//   node nat64.mjs detect                                     the prefix the resolver reports (RFC 7050), or nothing
//
// Only these prefixes are taken: lengths 32, 40, 48, 56, 64 or 96 with bits 64-71 and every bit past the length zero,
// inside 2000::/3 (only rejects follow), or 64:ff9b::/96 and 64:ff9b:1::/48 (RFC 8215) and their longer prefixes.
import { Resolver } from "node:dns/promises";

const LENGTHS = [32, 40, 48, 56, 64, 96];
// Where each IPv4 byte sits in the IPv6 address for each prefix length (byte 8, bits 64-71, is always zero).
const PLACES = { 32: [4, 5, 6, 7], 40: [5, 6, 7, 9], 48: [6, 7, 9, 10], 56: [7, 9, 10, 11], 64: [9, 10, 11, 12], 96: [12, 13, 14, 15] };

export function parse6(text) {
  if (!/^[0-9A-Fa-f:]+$/.test(text) || (text.match(/::/g) ?? []).length > 1) return null;
  const [head, tail] = text.includes("::") ? text.split("::") : [text, null];
  const groups = (s) => (s ? s.split(":") : []);
  const h = groups(head), t = groups(tail);
  const all = tail === null ? h : [...h, ...Array(8 - h.length - t.length).fill("0"), ...t];
  if (all.length !== 8 || all.some((g) => !/^[0-9A-Fa-f]{1,4}$/.test(g))) return null;
  return Uint8Array.from(all.flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]));
}

export function format6(bytes) {
  const out = [];
  for (let i = 0; i < 16; i += 2) out.push(((bytes[i] << 8) | bytes[i + 1]).toString(16));
  return out.join(":");
}

const bit = (bytes, k) => (bytes[k >> 3] >> (7 - (k & 7))) & 1;
const inside = (bytes, net, len) => { for (let k = 0; k < len; k++) if (bit(bytes, k) !== bit(net, k)) return false; return true; };
const WELL_KNOWN = [[parse6("64:ff9b::"), 96], [parse6("64:ff9b:1::"), 48]];

// { bytes, len, kind: "global" | "well-known" } or a reason it is refused.
export function parsePrefix(text) {
  const m = /^([0-9A-Fa-f:]+)\/(\d{2})$/.exec(text ?? "");
  const bytes = m && parse6(m[1]);
  const len = m ? Number(m[2]) : NaN;
  if (!bytes || !LENGTHS.includes(len)) return { error: "a NAT64 prefix is <ipv6>/<32|40|48|56|64|96>" };
  if (bytes[8] !== 0) return { error: "bits 64-71 of a NAT64 prefix are zero (RFC 6052)" };
  for (let k = len; k < 128; k++) if (bit(bytes, k)) return { error: "a NAT64 prefix has no bits set past its length" };
  if (bit(bytes, 0) === 0 && bit(bytes, 1) === 0 && bit(bytes, 2) === 1) return { bytes, len, kind: "global" };
  if (WELL_KNOWN.some(([net, n]) => len >= n && inside(bytes, net, n))) return { bytes, len, kind: "well-known" };
  return { error: "a NAT64 prefix is inside 2000::/3, or 64:ff9b::/96 or 64:ff9b:1::/48" };
}

// The IPv6 block that holds every address of one IPv4 block under the prefix.
export function embed(prefix, cidr) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(cidr);
  if (!m || m.slice(1, 5).some((o) => Number(o) > 255) || Number(m[5]) > 32) throw new Error(`not an IPv4 block: ${cidr}`);
  const v4 = m.slice(1, 5).map(Number), n = Number(m[5]);
  const places = PLACES[prefix.len];
  const out = Uint8Array.from(prefix.bytes);
  for (let i = 0; i < 4; i++) out[places[i]] = v4[i];
  if (n === 0) return `${format6(prefix.bytes)}/${prefix.len}`;
  const last = n - 1;                                         // the last IPv4 bit of the block
  const len = places[last >> 3] * 8 + (last & 7) + 1;
  for (let k = len; k < 128; k++) out[k >> 3] &= ~(1 << (7 - (k & 7)));
  return `${format6(out)}/${len}`;
}

// RFC 7050: ipv4only.arpa has only 192.0.0.170 and .171; a DNS64 resolver answers AAAA with them under its prefix.
export function prefixFrom(addresses) {
  for (const a of addresses) {
    const bytes = parse6(a);
    if (!bytes) continue;
    for (const len of [96, 64, 56, 48, 40, 32]) {
      const v4 = PLACES[len].map((p) => bytes[p]);
      if (v4[0] !== 192 || v4[1] !== 0 || v4[2] !== 0 || (v4[3] !== 170 && v4[3] !== 171)) continue;
      const net = Uint8Array.from(bytes);
      for (let k = len; k < 128; k++) net[k >> 3] &= ~(1 << (7 - (k & 7)));
      const text = `${format6(net)}/${len}`;
      if (!parsePrefix(text).error) return text;
    }
  }
  return null;
}

async function detect(timeoutMs = 2000) {
  const resolver = new Resolver({ timeout: timeoutMs, tries: 1 });
  try { return prefixFrom(await resolver.resolve6("ipv4only.arpa")); } catch { return null; }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, prefixText, blocks] = process.argv.slice(2);
  if (cmd === "detect") {
    const found = await detect();
    if (found) process.stdout.write(`${found}\n`);
  } else if (cmd === "elements" && prefixText && blocks) {
    const prefix = parsePrefix(prefixText);
    if (prefix.error) { process.stderr.write(`${prefix.error}\n`); process.exit(64); }
    process.stdout.write(`${prefix.kind}\n${blocks.split(",").map((b) => embed(prefix, b.trim())).join(", ")}\n`);
  } else {
    process.stderr.write("usage: nat64.mjs elements <prefix>/<len> <ipv4 cidr, ...> | detect\n");
    process.exit(64);
  }
}
