#!/bin/sh
set -eu

config_path=${TALLIS_CONFIG_PATH:-/run/tallis/config.json}
if [ ! -r "$config_path" ]; then
  printf 'cell config is not readable: %s\n' "$config_path" >&2
  exit 64
fi

# Validate the assistant switch before staging any native runtime state.
assistant_runtime=$(node --input-type=module -e '
  import {readFileSync} from "node:fs";
  import {runtimeOf} from "/opt/tallis/cell/server/runtime.mjs";
  process.stdout.write(runtimeOf(JSON.parse(readFileSync(process.argv[1], "utf8"))));
' "$config_path") || exit 64

# lanes/country.md: the browser shows the tenant's own time zone and language (TZ in supervisord.conf; --lang and
# --accept-lang by /opt/tallis/bin/start-chromium). A present but invalid value stops the cell here (exit 64);
# browser-locale.mjs prints only checked values, four lines. first-minute (R-SC4): the language is the customer's own
# (Settings, else the record's), never the exit IP's; the cell server writes a later change to /run/tallis-locale.
browser_locale=$(node /opt/tallis/cell/server/browser-locale.mjs "$config_path" /data/conversations/language.json) || exit 64
TALLIS_BROWSER_TZ=$(printf '%s\n' "$browser_locale" | sed -n 1p)
TALLIS_BROWSER_LANG=$(printf '%s\n' "$browser_locale" | sed -n 2p)
TALLIS_ACCEPT_LANG=$(printf '%s\n' "$browser_locale" | sed -n 3p)
TALLIS_BROWSER_COUNTRY=$(printf '%s\n' "$browser_locale" | sed -n 4p)
export TALLIS_BROWSER_TZ TALLIS_BROWSER_LANG TALLIS_ACCEPT_LANG TALLIS_BROWSER_COUNTRY
# Fresh at each start (a change from before this start is already in the lines above); the cell's user writes, the
# browser's user reads.
rm -rf /run/tallis-locale
install --directory --owner tallis --group tallis --mode 0755 /run/tallis-locale

# The network rule for the Chromium user goes in first, while this script still holds CAP_NET_ADMIN
# (the engine adds it for the start only; it is dropped below before anything else runs). If it cannot
# be installed and proven, the cell stops here and Chromium never starts (cell/egress.sh). The fixture
# cell's own fixture site on 127.0.0.1 is reachable only when both the engine and the config say
# fixture.
egress_mode=
if [ "${TALLIS_TEST_FIXTURE:-0}" = 1 ] && node -e '
  const config = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  process.exit(config.testFixture === true ? 0 : 1);
' "$config_path"; then
  egress_mode=--fixture
fi
# egress-hardening: the cell's host relay for the rented address (its rented_credential names it; Docker stages the
# secrets at /run/tallis-secrets-in, podman mounts them at /run/secrets). Only a relay pointer gives an address; any other
# key, or none, gives none, and Chromium reaches no private address.
relay=$(node /opt/tallis/cell/server/rented-address.mjs relay-of /run/tallis-secrets-in/rented_credential /run/secrets/rented_credential) || relay=""



browse_exit=$(node /opt/tallis/cell/server/rented-address.mjs browse-exit "$config_path") || exit 64
relay_only=""
TALLIS_CHROMIUM_PROXY=""
if [ "$browse_exit" = relay ]; then
  if [ -z "$relay" ]; then
    printf '%s\n' 'browseExit is relay but the cell has no host relay (rented_credential): not started, never on the server address instead' >&2
    exit 64
  fi
  relay_only=--relay-only
  TALLIS_CHROMIUM_PROXY=$(node /opt/tallis/cell/server/rented-address.mjs chromium-proxy "$relay") || exit 64
fi
export TALLIS_CHROMIUM_PROXY
# hosts-small: the host's NAT64 prefix (an IPv6-only host): the host's TALLIS_NAT64_PREFIX, else what the resolver reports
# (RFC 7050, 2 s at most; nothing on an IPv4 host). A relay-only cell reaches nothing but its relay, so it needs none.
nat64=${TALLIS_NAT64_PREFIX:-}
if [ -z "$nat64" ] && [ -z "$relay_only" ]; then nat64=$(node /opt/tallis/cell/server/nat64.mjs detect 2>/dev/null) || nat64=""; fi
/usr/local/bin/tallis-egress $egress_mode ${relay:+--relay "$relay"} $relay_only ${nat64:+--nat64 "$nat64"}

# Under Docker (cell/run-local.sh with the docker engine) the secrets arrive as read-only files only
# root can read, at /run/tallis-secrets-in; the cell's user gets its own copies (0400) on the tmpfs at
# /run/secrets, never on the image's disk. Under podman the engine mounts them at /run/secrets itself.
if [ -d /run/tallis-secrets-in ]; then
  if [ "$(stat -f -c %T /run/secrets 2>/dev/null)" != tmpfs ]; then
    printf '%s\n' '/run/secrets must be a tmpfs to take the secrets' >&2
    exit 64
  fi
  for secret in model_credential risk_credential broker_agent_credential customer_session_key search_credential mail_credential mail_provision_credential store_credential founder_inbox_pass rented_credential; do
    if [ -f "/run/tallis-secrets-in/${secret}" ] && [ ! -L "/run/tallis-secrets-in/${secret}" ]; then
      install -o tallis -g tallis -m 0400 "/run/tallis-secrets-in/${secret}" "/run/secrets/${secret}"
    fi
  done
fi

for secret in model_credential risk_credential broker_agent_credential customer_session_key; do
  path="/run/secrets/${secret}"
  if [ ! -r "$path" ]; then
    printf 'required secret mount is not readable: %s\n' "$path" >&2
    exit 64
  fi
done

# cell-hardening (decision 2, st-key-proxy): each secret belongs to the one user that needs it. The model key is the key
# proxy's alone (tallis-keys); the risk key is the broker's and the proxy's (the progress check); the two broker
# credentials are the cell server's and the broker's. Then the cell's own user must not be able to read either key: if it
# still can (an engine whose secret mounts cannot be given another owner), the cell stops here.
own_secret() {
  # A host that stages the secret read-only with this owner already (hosts/common/vm/tallis-vm.sh) needs no change.
  [ "$(stat -c '%U:%G %a' "/run/secrets/$1")" = "$2 ${3#0}" ] && return 0
  chown "$2" "/run/secrets/$1" && chmod "$3" "/run/secrets/$1" || {
    printf 'cannot give the secret %s to %s\n' "$1" "$2" >&2
    exit 64
  }
}
own_secret model_credential tallis-keys:tallis-keys 0400
own_secret risk_credential tallis-broker:tallis-keys 0440
own_secret broker_agent_credential tallis:tallis-broker 0440
own_secret customer_session_key tallis:tallis-broker 0440
# The proof says "unreadable" in so many words; anything else (setpriv or the shell failing) stops the cell too.
for secret in model_credential risk_credential; do
  seen=$(setpriv --reuid=tallis --regid=tallis --init-groups /bin/sh -c 'if test -r "$1"; then echo readable; else echo unreadable; fi' sh "/run/secrets/${secret}" 2>/dev/null) || seen=failed
  if [ "$seen" != unreadable ]; then
    printf 'the cell user may read %s (%s): not started\n' "$secret" "$seen" >&2
    exit 64
  fi
done

ports=$(node -e '
  const fs = require("node:fs");
  const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  for (const name of ["cellPort", "liveViewPort"]) {
    const value = config[name];
    if (!Number.isInteger(value) || value < 7200 || value > 7299) {
      throw new Error(`${name} must be an integer in 7200-7299`);
    }
  }
  if (config.cellPort === config.liveViewPort) throw new Error("cell ports must differ");
  process.stdout.write(`${config.cellPort} ${config.liveViewPort}`);
' "$config_path")
export TALLIS_CELL_PORT=${ports%% *}
export TALLIS_LIVE_VIEW_PORT=${ports#* }

for path in conversations model-key memory files schedules runs continuations broker login recordings profile mail site plan orders brain tables imported-chats access points rented undo proofs account connectors calls forget agent-profiles rechecks push telegram; do
  mkdir -p "/data/${path}"
  chmod 0700 "/data/${path}"
done
# agent-process lane: the folders the agent's own process writes and the cell server reads and writes too (runs and
# their suspensions, proofs, rechecks, agent profiles) are the cell's, in the group the two users share (tallis-shared),
# set-group-id so what either writes stays in it; each process has umask 007. Only these: every other folder stays the
# cell user's alone.
shared_data="/data/runs /data/continuations /data/proofs /data/rechecks /data/agent-profiles"
tenant_id=${TALLIS_TENANT_ID:-}
case "$tenant_id" in
  ""|*[!a-z0-9-]*)
    printf 'invalid or missing TALLIS_TENANT_ID: %s\n' "$tenant_id" >&2
    exit 64
    ;;
esac
mkdir -p "/data/${tenant_id}"
if [ ! -e "/data/${tenant_id}/broker" ]; then
  ln -s ../broker "/data/${tenant_id}/broker"
fi
# Only what has the wrong owner is changed (a volume from before the :U mount was dropped, a new
# folder made above). A start never rewrites the cell's own files.
find /data/conversations /data/model-key /data/memory /data/files /data/schedules \
  /data/login /data/mail /data/recordings /data/site /data/plan /data/orders /data/brain /data/tables /data/imported-chats /data/access /data/points /data/rented /data/undo /data/account /data/connectors /data/calls /data/forget /data/push /data/telegram "/data/${tenant_id}" \( ! -user tallis -o ! -group tallis \) \
  -exec chown -h tallis:tallis {} +
# shellcheck disable=SC2086 # the list above, one word each
find $shared_data \( ! -user tallis ! -user tallis-agent \) -exec chown -h tallis {} +
# shellcheck disable=SC2086
find $shared_data ! -group tallis-shared -exec chgrp -h tallis-shared {} +
# shellcheck disable=SC2086
find $shared_data -type d \( ! -perm -2070 -o -perm /0007 \) -exec chmod g+rwxs,o-rwx {} +
# shellcheck disable=SC2086
find $shared_data -type f \( ! -perm -0060 -o -perm /0007 \) -exec chmod g+rw,o-rwx {} +
find /data/profile \( ! -user chromium -o ! -group chromium \) -exec chown -h chromium:chromium {} +
# cell-hardening: the broker's records are the broker's user's alone (a cell from before is moved over once).
find /data/broker \( ! -user tallis-broker -o ! -group tallis-broker \) -exec chown -h tallis-broker:tallis-broker {} +
# ip-nowait: on the shared exit the marker is made; the first start on the cell's own IP empties the browser profile
# before Chromium ever starts (cell/server/exit-shared.mjs). A failure stops the cell here.
exit_shared=$(node /opt/tallis/cell/server/exit-shared.mjs "$config_path") || exit 64
printf 'exit: %s\n' "$exit_shared"
# files-2 slice 3: the browser saves downloads here; the cell (group tallis) moves each into /data/files and removes it.
mkdir -p /data/downloads
chown chromium:tallis /data/downloads
chmod 2770 /data/downloads
mkdir -p /run/tallis /run/sshd /var/log/tallis
chmod 0700 /run/tallis
chmod 0755 /run/sshd
chown root:root /run/sshd
chown tallis:tallis /run/tallis /var/log/tallis
# cell-hardening: the key proxy's token, the broker's socket and the file reader's socket each sit in their user's folder, in the cell's group
# (set-group-id, so the token file and the socket take it); nobody else may look in. The config (no secret in it) is
# copied where those two users can read it; /run/tallis stays the cell user's alone.
# agent-process lane: the key proxy's and the broker's folders are in the group the cell server shares with the agent's
# user (both send the proxy's token and reach the broker's agent routes); the file reader's stays the cell's alone. The
# agent's own socket folder is the agent's, in the cell's group: only the cell server reaches it.
for triple in tallis-keys:tallis-shared:/run/tallis-keys tallis-broker:tallis-shared:/run/tallis-broker tallis-reader:tallis:/run/tallis-reader tallis-agent:tallis:/run/tallis-agent; do
  owner=${triple%%:*}
  rest=${triple#*:}
  rm -rf "${rest#*:}"
  install --directory --owner "$owner" --group "${rest%%:*}" --mode 2750 "${rest#*:}"
done
# agent-process lane: with the agent-process flag, the agent's own user gets its own copy of its broker credential (and of
# the search key, when the cell has one) on a tmpfs of its own, at each start; no other key. The host's staged secrets
# keep their owners (hosts/common/vm/tallis-vm.sh stages them read-only).
rm -rf /dev/shm/tallis-agent
if node -e '
  const config = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  process.exit(config.runtime !== "openclaw" && Array.isArray(config.flags) && config.flags.includes("agent-process") ? 0 : 1);
' "$config_path"; then
  if [ "$(stat -f -c %T /dev/shm 2>/dev/null)" != tmpfs ]; then
    printf '%s\n' 'the agent-process flag needs /dev/shm to be a tmpfs: not started' >&2
    exit 64
  fi
  install --directory --owner tallis-agent --group tallis-agent --mode 0500 /dev/shm/tallis-agent
  for secret in broker_agent_credential search_credential; do
    if [ -f "/run/secrets/${secret}" ] && [ ! -L "/run/secrets/${secret}" ]; then
      install --owner tallis-agent --group tallis-agent --mode 0400 "/run/secrets/${secret}" "/dev/shm/tallis-agent/${secret}"
    fi
  done
  [ -r /dev/shm/tallis-agent/broker_agent_credential ] || { printf '%s\n' 'the agent process has no broker credential: not started' >&2; exit 64; }
  # The proof: the agent's user can read its own copy, and none of the customer's approval key, the model key or the risk key.
  for secret in customer_session_key model_credential risk_credential; do
    seen=$(setpriv --reuid=tallis-agent --regid=tallis-agent --init-groups /bin/sh -c 'if test -r "$1"; then echo readable; else echo unreadable; fi' sh "/run/secrets/${secret}" 2>/dev/null) || seen=failed
    if [ "$seen" != unreadable ]; then
      printf 'the agent user may read %s (%s): not started\n' "$secret" "$seen" >&2
      exit 64
    fi
  done
fi
# Optional read-only operator key mount, staged as private files for the two browser-driving users.
node /opt/tallis/cell/signing-key.mjs

# Root stages distinct server/runtime copies; native exec cannot read the server copy or proxy token file.
if [ "$assistant_runtime" = openclaw ]; then
  node /opt/tallis/cell/server/openclaw-start.mjs stage
fi

# The X display's socket folder: only the browser's and the cell's users may reach it (supervisord.conf, Xvfb).
rm -rf /tmp/.X11-unix
install --directory --owner root --group tallis-display --mode 0770 /tmp/.X11-unix
rm -rf /run/tallis-shared
install --directory --owner root --group root --mode 0755 /run/tallis-shared
install --owner root --group root --mode 0444 "$config_path" /run/tallis-shared/config.json

vnc_password=$(node -e 'process.stdout.write(require("node:crypto").randomBytes(24).toString("base64url"))')
x11vnc -storepasswd "$vnc_password" /run/tallis/vnc.pass >/dev/null 2>&1
unset vnc_password
chmod 0600 /run/tallis/vnc.pass
chown tallis:tallis /run/tallis/vnc.pass

# The page the cell browser opens on start (run-local.sh sets the sign-in page in real mode).
export TALLIS_START_URL=${TALLIS_START_URL:-about:blank}

# lanes/vm-per-cell: in a Kata VM, x11vnc's single loop spins (about 55% of a CPU) and never takes a connection, so the
# live screen stays black; its own accept thread (-threads) works (measured 2026-10-08). A container cell keeps the
# loop it always had. run-local.sh sets TALLIS_CELL_IN_VM=1 for a VM cell; supervisord.conf adds the flag.
case "${TALLIS_CELL_IN_VM:-0}" in
  0) export TALLIS_X11VNC_EXTRA="" ;;
  1) export TALLIS_X11VNC_EXTRA="-threads" ;;
  *) printf '%s\n' 'TALLIS_CELL_IN_VM must be 0 or 1' >&2; exit 64 ;;
esac

# CAP_NET_ADMIN was for the rule above only: it leaves the bounding and inheritable sets, so neither
# supervisord (root) nor anything it starts can change the rule again.
exec setpriv --bounding-set=-net_admin --inh-caps=-net_admin -- "$@"
