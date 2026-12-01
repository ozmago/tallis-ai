#!/bin/sh












































set -eu

CHROMIUM_UID=10002
# cell-hardening (decision 2): the file reader's user (cell/server/reader-service.mjs) reaches no network at all, loopback
# included: a parser tricked by a file can send nothing anywhere. Its one way in and out is its unix socket.
READER_UID=10005
CDP_PORT=9222
FIXTURE_PORT=7210
TABLE=tallis_egress

fixture=0
relay_only=0
relay_ip=""
relay_port=""
nat64=""
usage() { echo "usage: tallis-egress [--fixture] [--relay <private ipv4>:<port> [--relay-only]] [--nat64 <prefix>/<len>]" >&2; exit 64; }
while [ $# -gt 0 ]; do
  case "$1" in
    --fixture) fixture=1 ;;
    --relay-only) relay_only=1 ;;
    --nat64)
      [ $# -ge 2 ] || usage
      case "$2" in *[!0-9A-Fa-f:/]*|"") usage ;; esac
      nat64=$2
      shift ;;
    --relay)
      [ $# -ge 2 ] || usage
      case "$2" in *[!0-9.:]*|"") usage ;; esac
      relay_ip=${2%:*}
      relay_port=${2##*:}
      [ "$relay_ip:$relay_port" = "$2" ] || usage
      # Four octets of 0-255, private (10/8, 172.16/12 or 192.168/16); a port of 1-65535.
      relay_ok=$(printf '%s %s\n' "$relay_ip" "$relay_port" | awk '{
        n = split($1, o, "."); p = $2
        if (n != 4 || p !~ /^[0-9]+$/ || p < 1 || p > 65535) { print "no"; exit }
        for (i = 1; i <= 4; i++) if (o[i] !~ /^[0-9]+$/ || length(o[i]) > 3 || o[i] > 255) { print "no"; exit }
        if (o[1] == 10 || (o[1] == 172 && o[2] >= 16 && o[2] <= 31) || (o[1] == 192 && o[2] == 168)) print "yes"; else print "no" }')
      [ "$relay_ok" = yes ] || usage
      shift ;;
    *) usage ;;
  esac
  shift
done

# --relay-only without a relay would leave Chromium with nowhere to go, or (worse) be read as "no rule": refused.
[ "$relay_only" = 0 ] || [ -n "$relay_ip" ] || usage

fail() {
  printf 'tallis-egress: %s; refusing to start Chromium\n' "$*" >&2
  exit 70
}

[ "$(id -u)" = 0 ] || fail "must run as root"
command -v nft >/dev/null 2>&1 || fail "nft is not installed"
[ "$(id -u chromium 2>/dev/null)" = "$CHROMIUM_UID" ] || fail "the chromium user is not uid $CHROMIUM_UID"
[ "$(id -u tallis-reader 2>/dev/null)" = "$READER_UID" ] || fail "the tallis-reader user is not uid $READER_UID"

# The cell's resolvers, exactly as the engine wrote them (pasta: 169.254.1.1 and the host's; Docker: the
# host's upstream servers or 127.0.0.11). Anything that is not a plain address is refused, not skipped.
dns4=""
dns6=""
if [ -r /etc/resolv.conf ]; then
  for server in $(awk '$1 == "nameserver" { print $2 }' /etc/resolv.conf); do
    server=${server%%%*}   # an IPv6 zone (fe80::1%eth0): the address alone is matched
    case "$server" in
      *[!0-9.]*) ;;
      *.*.*.*)
        dns4="${dns4:+$dns4, }$server"
        continue
        ;;
    esac
    case "$server" in
      *:*)
        case "$server" in *[!0-9A-Fa-f:.]*) fail "unexpected nameserver in /etc/resolv.conf: $server" ;; esac
        dns6="${dns6:+$dns6, }$server"
        continue
        ;;
    esac
    fail "unexpected nameserver in /etc/resolv.conf: $server"
  done
fi

# IPv4 special-use blocks (IANA IPv4 Special-Purpose Address Registry, RFC 6890 and updates), plus
# multicast and the reserved block (224.0.0.0/3 covers 224/4, 240/4 and 255.255.255.255).
special4="0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, \
192.0.0.0/24, 192.0.2.0/24, 192.31.196.0/24, 192.52.193.0/24, 192.88.99.0/24, 192.168.0.0/16, \
192.175.48.0/24, 198.18.0.0/15, 198.51.100.0/24, 203.0.113.0/24, 224.0.0.0/3"
# IPv6: only 2000::/3 is allowed at all; inside it these are special-use (IETF protocol assignments with
# Teredo and ORCHID, documentation, 6to4, AS112 direct delegation, the newer documentation block;
# IANA IPv6 Special-Purpose Address Registry). NAT64 prefixes: --nat64 (above).
special6="2001::/23, 2001:db8::/32, 2002::/16, 2620:4f:8000::/48, 3fff::/20"
reject="reject with icmpx admin-prohibited"
nat64_kind=""
special64=""
if [ -n "$nat64" ]; then
  nat64_out=$(/usr/local/bin/node /opt/tallis/cell/server/nat64.mjs elements "$nat64" "$special4") || fail "bad NAT64 prefix $nat64"
  nat64_kind=$(printf '%s\n' "$nat64_out" | sed -n 1p)
  special64=$(printf '%s\n' "$nat64_out" | sed -n 2p)
  case "$nat64_kind" in global|well-known) ;; *) fail "bad NAT64 prefix $nat64" ;; esac
  [ -n "$special64" ] || fail "no NAT64 blocks for $nat64"
fi
elements() { if [ -n "$1" ]; then printf 'elements = { %s }' "$1"; fi; }

{
  # Replace the table in one transaction: add (so delete never fails), delete, then define.
  printf 'table inet %s\n' "$TABLE"
  printf 'delete table inet %s\n' "$TABLE"
  printf 'table inet %s {\n' "$TABLE"
  printf '  set special4 { type ipv4_addr; flags interval; elements = { %s } }\n' "$special4"
  printf '  set special6 { type ipv6_addr; flags interval; elements = { %s } }\n' "$special6"
  printf '  set special64 { type ipv6_addr; flags interval; %s }\n' "$(elements "$special64")"
  printf '  set dns4 { type ipv4_addr; %s }\n' "$(elements "$dns4")"
  printf '  set dns6 { type ipv6_addr; %s }\n' "$(elements "$dns6")"
  printf '  chain output {\n'
  printf '    type filter hook output priority filter; policy accept;\n'
  printf '    meta skuid %s jump chromium\n' "$CHROMIUM_UID"
  printf '    meta skuid %s counter %s comment "reader"\n' "$READER_UID" "$reject"
  printf '  }\n'
  printf '  chain chromium {\n'
  # Chromium answering the cell on its DevTools port (the cell opened that connection).
  printf '    ct direction reply oifname "lo" tcp sport %s counter accept comment "cdp"\n' "$CDP_PORT"
  if [ "$fixture" = 1 ]; then
    printf '    ct direction original meta l4proto tcp ct original ip daddr 127.0.0.1 ct original proto-dst %s ip daddr 127.0.0.1 tcp dport %s counter accept comment "fixture"\n' \
      "$FIXTURE_PORT" "$FIXTURE_PORT"
  fi
  # The host relay: its one address and port (before every private-address reject below).
  if [ -n "$relay_ip" ]; then
    printf '    ct direction original meta l4proto tcp ct original ip daddr %s ct original proto-dst %s ip daddr %s tcp dport %s counter accept comment "relay"\n' \
      "$relay_ip" "$relay_port" "$relay_ip" "$relay_port"
  fi
  # DNS to the cell's own resolvers, by the address and port Chromium asked for (Docker's 127.0.0.11 is
  # translated to another port inside the cell). Relay-all: none (the relay resolves the names).
  [ "$relay_only" = 1 ] || for proto in udp tcp; do
    printf '    ct direction original meta l4proto %s ct original ip daddr @dns4 ct original proto-dst 53 counter accept comment "dns"\n' "$proto"
    printf '    ct direction original meta l4proto %s ct original ip6 daddr @dns6 ct original proto-dst 53 counter accept comment "dns"\n' "$proto"
  done
  # The cell itself (loopback and every address of its own), then anything not plain unicast
  # (broadcast, multicast, anycast, blackhole), then the special-use blocks, after and before any
  # address translation.
  printf '    oifname "lo" counter %s comment "local"\n' "$reject"
  printf '    fib daddr type != unicast counter %s comment "not-unicast"\n' "$reject"
  printf '    ip daddr @special4 counter %s comment "special"\n' "$reject"
  printf '    ct original ip daddr @special4 counter %s comment "special"\n' "$reject"
  # NAT64: the special IPv4 blocks under the prefix, then (well-known prefixes, outside 2000::/3) the rest of it.
  printf '    ip6 daddr @special64 counter %s comment "nat64-special"\n' "$reject"
  printf '    ct original ip6 daddr @special64 counter %s comment "nat64-special"\n' "$reject"
  if [ "$nat64_kind" = well-known ] && [ "$relay_only" = 0 ]; then
    printf '    ip6 daddr %s ct original ip6 daddr %s counter accept comment "nat64"\n' "$nat64" "$nat64"
  fi
  printf '    ip6 daddr != 2000::/3 counter %s comment "special"\n' "$reject"
  printf '    ip6 daddr @special6 counter %s comment "special"\n' "$reject"
  printf '    ct original ip6 daddr != 2000::/3 counter %s comment "special"\n' "$reject"
  printf '    ct original ip6 daddr @special6 counter %s comment "special"\n' "$reject"
  if [ "$relay_only" = 1 ]; then
    printf '    counter %s comment "relay-only"\n' "$reject"
  else
    printf '    counter accept comment "public"\n'
  fi
  printf '  }\n'
  printf '}\n'
} | nft -f - || fail "the egress rule could not be installed (the cell needs CAP_NET_ADMIN at start and a kernel with nf_tables)"

nft list chain inet "$TABLE" chromium >/dev/null 2>&1 || fail "the egress rule is not in place after install"

# Proof, as the Chromium user: a loopback connection must be refused by the rule (EHOSTUNREACH from the
# admin-prohibited answer), not reach a port (ECONNREFUSED would mean the rule does not see this user).
probe=$(setpriv --reuid="$CHROMIUM_UID" --regid="$CHROMIUM_UID" --clear-groups --inh-caps=-all \
  /usr/local/bin/node -e '
    const socket = require("node:net").connect(9, "127.0.0.1");
    socket.on("connect", () => { process.stdout.write("open"); process.exit(0); });
    socket.on("error", (error) => { process.stdout.write(String(error.code)); process.exit(0); });
    setTimeout(() => { process.stdout.write("timeout"); process.exit(0); }, 3000);
  ' 2>/dev/null) || fail "the egress probe did not run"
[ "$probe" = EHOSTUNREACH ] || fail "the egress rule does not hold for the Chromium user (probe: ${probe:-none})"
# The same proof for the file reader: even loopback is refused by the rule.
probe=$(setpriv --reuid="$READER_UID" --regid="$READER_UID" --clear-groups --inh-caps=-all \
  /usr/local/bin/node -e '
    const socket = require("node:net").connect(9, "127.0.0.1");
    socket.on("connect", () => { process.stdout.write("open"); process.exit(0); });
    socket.on("error", (error) => { process.stdout.write(String(error.code)); process.exit(0); });
    setTimeout(() => { process.stdout.write("timeout"); process.exit(0); }, 3000);
  ' 2>/dev/null) || fail "the reader's egress probe did not run"
[ "$probe" = EHOSTUNREACH ] || fail "the egress rule does not hold for the file reader (probe: ${probe:-none})"

if [ "$relay_only" = 1 ]; then
  printf 'tallis-egress: Chromium (uid %s) reaches its relay %s:%s only (relay-all)%s\n' "$CHROMIUM_UID" "$relay_ip" "$relay_port" \
    "$([ "$fixture" = 1 ] && printf ' (fixture: and 127.0.0.1:%s)' "$FIXTURE_PORT")"
  exit 0
fi
printf 'tallis-egress: Chromium (uid %s) reaches public addresses and DNS only%s%s%s\n' "$CHROMIUM_UID" \
  "$([ "$fixture" = 1 ] && printf ' (fixture: and 127.0.0.1:%s)' "$FIXTURE_PORT")" \
  "$([ -n "$relay_ip" ] && printf ', and its relay %s:%s' "$relay_ip" "$relay_port")" \
  "$([ -n "$nat64" ] && printf ', public IPv4 only under NAT64 %s' "$nat64")"
