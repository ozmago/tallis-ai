// Which addresses the check may open: public ones only. Strangers type the address, so a name that resolves to this
// machine, a private network, a cloud metadata address or a multicast range is refused before any byte is sent, and
// again on every redirect (the lookup runs per connection, so a name cannot answer public first and private later).
import { isIP } from "node:net";

const V4_BLOCKED: [number, number][] = [   // [network, prefix length]
  [ip4("0.0.0.0"), 8], [ip4("10.0.0.0"), 8], [ip4("100.64.0.0"), 10], [ip4("127.0.0.0"), 8], [ip4("169.254.0.0"), 16],
  [ip4("172.16.0.0"), 12], [ip4("192.0.0.0"), 24], [ip4("192.0.2.0"), 24], [ip4("192.88.99.0"), 24], [ip4("192.168.0.0"), 16],
  [ip4("198.18.0.0"), 15], [ip4("198.51.100.0"), 24], [ip4("203.0.113.0"), 24], [ip4("224.0.0.0"), 4], [ip4("240.0.0.0"), 4],
];

function ip4(text: string): number {
  return text.split(".").reduce((n, part) => (n << 8) + Number(part), 0) >>> 0;
}

function v4Public(text: string): boolean {
  const n = ip4(text);
  return !V4_BLOCKED.some(([net, bits]) => (n >>> (32 - bits)) === (net >>> (32 - bits)));
}

// The 16 bytes of an IPv6 address (with "::" and an embedded IPv4 tail).
function v6Bytes(text: string): number[] {
  let s = text.toLowerCase().replace(/%.*$/, "");
  const tail = s.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (tail) {
    const n = ip4(tail[1]!);
    s = s.slice(0, -tail[1]!.length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, rest] = s.split("::") as [string, string | undefined];
  const a = head ? head.split(":") : [];
  const b = rest !== undefined && rest !== "" ? rest.split(":") : [];
  const groups = rest === undefined ? a : [...a, ...Array(8 - a.length - b.length).fill("0"), ...b];
  return groups.flatMap((g) => { const v = parseInt(g, 16) || 0; return [v >> 8, v & 0xff]; });
}

export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return v4Public(address);
  if (kind !== 6) return false;
  const b = v6Bytes(address);
  if (b.length !== 16) return false;
  const zeroTo = (n: number) => b.slice(0, n).every((x) => x === 0);
  if (zeroTo(15) && (b[15] === 0 || b[15] === 1)) return false;                         // :: and ::1
  if (zeroTo(10) && b[10] === 0xff && b[11] === 0xff) return v4Public(b.slice(12).join("."));   // ::ffff:a.b.c.d
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return v4Public(b.slice(12).join("."));  // 64:ff9b::/96
  if ((b[0]! & 0xfe) === 0xfc) return false;                                             // fc00::/7 unique local
  if (b[0] === 0xfe && (b[1]! & 0xc0) === 0x80) return false;                            // fe80::/10 link local
  if (b[0] === 0xff) return false;                                                       // multicast
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false;    // 2001:db8::/32 documentation
  if (b[0] === 0x20 && b[1] === 0x02) return false;                                      // 2002::/16 6to4 wraps any IPv4
  return (b[0]! & 0xe0) === 0x20;                                                        // 2000::/3 global unicast only
}
