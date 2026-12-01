#!/usr/bin/env bash
# Starts one tenant's cell on this machine (podman, or Docker: see engine.sh), published on 127.0.0.1 only.
#
# Single-user start: bash cell/run-local.sh my-cell 7276 7277 --own-key --self-host
# Stop: bash cell/stop-local.sh my-cell (keeps saved work).
# The cell listens on 127.0.0.1:<cell-port>; the chat is served at / on the same port.
#
# Real mode (the default; TALLIS_TEST_FIXTURE=1 is the fixture cell) lists no signed-in site (first-minute, R-SC3:
# TALLIS_ALLOWED_ORIGIN names one) with Preview off for new cells, and the browser starts on a blank page. The Chromium
# profile lives in the volume tallis-cell-<tenant>, kept across restarts until
# stop-local.sh <tenant> --destroy.
#
# The model key: by default the tenant's own key made by the broker's key provisioner
# (packages/broker/src/keys-cli.ts). --own-key instead copies
# ~/.config/openrouter/key into the tenant's model_credential secret (mode 600); nothing else in the
# cell reads it. It refuses a tenant that has a provisioned key, and the fixture cell. When
# ~/.config/brave/key exists (mode 600) --own-key also copies it into search_credential, which turns on
# the web research tools; research jobs use TALLIS_RESEARCH_MODEL_ID (default: the agent's).
#
# --tenant-key (a tester on this host, scripts/tester.sh add --model-key-file): the tenant's own
# OpenRouter key, already placed in its secrets folder as model_credential (mode 600). It refuses the
# founder's own key, a provisioned tenant and the fixture cell. The tenant's search_credential, when
# scripts/tester.sh placed one, is mounted the same way (it turns on the web research tools).
#
# --store <file> (wp-skills slice 1): the customer's own site and store, a store_credential JSON file
# { baseUrl, consumerKey, consumerSecret, scope: "read" } (mode 600), checked and copied into the tenant's
# secrets folder; from then on every start mounts it (the site tool and the store brief). For the
# founder's laptop test against the local fixture (node fixtures/wordpress/fixture.ts up prints its
# credential file), a loopback http:// base URL gets a one-port forward into the cell (podman's pasta
# -T <port>, as for the mail provisioner) and storeLoopback in the config; Docker has no such forward.
#
# --sign-in <file> (customer sign-in, docs/research/2026-09-29-customer-sign-in.md): { controlPlaneOrigin, verifyKeys }
# of the sign-in control plane, checked and kept as sign-in.json in the tenant's state; every later start puts it in
# the config (POST /login/handoff takes that control plane's sessions). --no-sign-in removes it.
#
# TALLIS_RECORD_SESSIONS=1 writes recordSessions: true into the cell's config: the chat records its own
# page (rrweb, inputs masked) into /data/recordings for scripts/tester.sh replay. Off by default; the
# config is written at every start, so a start without it turns recording off again.
#
# TALLIS_PUBLIC_ORIGIN=https://<cell address> (wp-skills slice 2) writes publicOrigin into the config: the
# address the customer's shop sends its new key and the browser back to (Connect your shop in the chat).
# Without it only a fixture cell connects a shop.
#
# Limits (lanes/ops-hardening.md): every cell starts with a memory cap (no swap past it), a CPU share and a process
# cap, so one cell cannot starve the others on a shared server: 3g, 2 CPUs and 2048 processes unless the tenant has
# its own. --limits memory=<n>m|<n>g,cpus=<n>[,pids=<n>] (any of them; the rest keep the default) sets the tenant's
# own and keeps it as <state>/limits, used at every later start; --limits default removes it. A cell over its memory
# loses its largest process to the kernel (usually Chromium, which supervisord starts again); the others go on.
#
# TALLIS_EXIT_SHARED=1 writes exitShared metadata for the shared-server allocation. Decision 119: sign-in stays open,
# and changing this flag preserves every browser profile and customer file. Old .exit-shared markers are ignored.
set -euo pipefail
original_args=("$@")
exit_shared=${TALLIS_EXIT_SHARED:-0}
case $exit_shared in 0|1) ;; *) printf 'run-local.sh: TALLIS_EXIT_SHARED is 0 or 1\n' >&2; exit 64 ;; esac

cell_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo_root=$(cd "$cell_dir/.." && pwd)
# shellcheck source=engine.sh
source "$cell_dir/engine.sh"

# lanes/country.md: where the tenant is based. TALLIS_COUNTRY (ISO 3166-1 alpha-2, upper case), TALLIS_LANGUAGE (ISO 639-1)
# and TALLIS_TIME_ZONE (IANA) go into config.json; the browser shows that zone and language. A wrong value refuses here
# (and again in the entrypoint), never a silent fallback.
# A variable that is set but empty is a wrong value too (review 3): only an unset one takes the default or stays out.
time_zone=${TALLIS_TIME_ZONE-Europe/Madrid}
country=${TALLIS_COUNTRY-}
language=${TALLIS_LANGUAGE-}
node --input-type=module -e '
  const [module, timeZone, country, hasCountry, language, hasLanguage] = process.argv.slice(1);
  const { browserLocale } = await import(module);
  try { browserLocale({ timeZone, ...(hasCountry ? { country } : {}), ...(hasLanguage ? { language } : {}) }); }
  catch (error) { process.stderr.write(`run-local.sh: ${error.message} (TALLIS_TIME_ZONE, TALLIS_COUNTRY, TALLIS_LANGUAGE)\n`); process.exit(64); }
' "file://$cell_dir/server/browser-locale.mjs" "$time_zone" "$country" "${TALLIS_COUNTRY+1}" "$language" "${TALLIS_LANGUAGE+1}" || exit 64


rented_exit_country=${TALLIS_RENTED_EXIT_COUNTRY-}
if [[ -n "$rented_exit_country" && ! "$rented_exit_country" =~ ^[A-Z]{2}$ ]]; then
  echo "run-local.sh: TALLIS_RENTED_EXIT_COUNTRY must be two capital letters" >&2; exit 64
fi


browse_exit=${TALLIS_BROWSE_EXIT:-server}
case $browse_exit in server|relay) ;; *) echo "run-local.sh: TALLIS_BROWSE_EXIT must be relay or server" >&2; exit 64 ;; esac
# release-rings: the features on for this tenant alone (tester.ts start, from tester.sh flag), comma separated names;
# config.json flags (cell/server/flags.mjs reads them).
feature_flags=${TALLIS_FLAGS-}
if [[ -n "$feature_flags" && ! "$feature_flags" =~ ^[a-z][a-z0-9-]{0,31}(,[a-z][a-z0-9-]{0,31}){0,31}$ ]]; then
  echo "run-local.sh: TALLIS_FLAGS must be comma-separated lower-case names" >&2; exit 64
fi

usage() {
  printf 'usage: %s <tenant-id> [cell-port] [live-view-port] [--own-key | --tenant-key] [--self-host] [--host-search-key] [--host-founder-inbox] [--mail <config.json> --mail-credential <file> [--mail-provision-credential <file>]] [--store <store_credential file>] [--sign-in <sign-in.json> | --no-sign-in] [--limits default|memory=<n>g,cpus=<n>,pids=<n>]\n' "$0" >&2
  exit 64
}

own_key=0
tenant_key=0
drop_search_key=0
self_host=0
host_search_key=0
host_founder_inbox=0
recover_hosted=0
mail_config_path=""
mail_credential_path=""
mail_provision_path=""
store_path=""
sign_in_path=""
no_sign_in=0
limits_arg=""
positional=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --own-key) own_key=1 ;;
    --tenant-key) tenant_key=1 ;;
    --self-host) self_host=1 ;;
    --host-search-key) host_search_key=1 ;;
    --host-founder-inbox) host_founder_inbox=1 ;;
    --recover-hosted) recover_hosted=1 ;;
    --mail) [[ $# -ge 2 && -n "$2" ]] || usage; mail_config_path=$2; shift ;;
    --mail-credential) [[ $# -ge 2 && -n "$2" ]] || usage; mail_credential_path=$2; shift ;;
    --mail-provision-credential) [[ $# -ge 2 && -n "$2" ]] || usage; mail_provision_path=$2; shift ;;
    --store) [[ $# -ge 2 && -n "$2" ]] || usage; store_path=$2; shift ;;
    --sign-in) [[ $# -ge 2 && -n "$2" ]] || usage; sign_in_path=$2; shift ;;
    --no-sign-in) no_sign_in=1 ;;
    --limits) [[ $# -ge 2 && -n "$2" ]] || usage; limits_arg=$2; shift ;;
    *) positional+=("$1") ;;
  esac
  shift
done
set -- "${positional[@]}"

[[ $# -ge 1 && $# -le 3 ]] || usage
[[ "$own_key" == "1" && "$tenant_key" == "1" ]] && usage
[[ "$recover_hosted" == "1" && ( "$own_key" == "1" || "$tenant_key" == "1" || "$self_host" == "1" || "${TALLIS_TEST_FIXTURE:-0}" == "1" ) ]] && usage
[[ -n "$sign_in_path" && "$no_sign_in" == "1" ]] && usage

# The cell's limits: the defaults, then the tenant's own (kept), then this start's --limits (kept from now on).
cell_memory=3g
cell_cpus=2
cell_pids=2048
apply_limits() {
  local item key value
  [[ "$1" == "default" ]] && return 0
  IFS=, read -r -a items <<<"$1"
  (( ${#items[@]} > 0 )) || return 1
  for item in "${items[@]}"; do
    key=${item%%=*}
    value=${item#*=}
    [[ "$item" == *=* ]] || return 1
    case "$key" in
      # 512m to 64g: below that Chromium does not start; above it no plan of ours.
      memory) [[ "$value" =~ ^([1-9][0-9]{0,5})([mg])$ ]] || return 1
        local mb=${BASH_REMATCH[1]}
        [[ "${BASH_REMATCH[2]}" == "g" ]] && mb=$(( mb * 1024 ))
        (( mb >= 512 && mb <= 65536 )) || return 1
        cell_memory=$value ;;
      # 0.5 to 32 CPUs, at most two decimals.
      cpus) [[ "$value" =~ ^[0-9]{1,2}(\.[0-9]{1,2})?$ ]] || return 1
        node -e 'const n = Number(process.argv[1]); process.exit(n >= 0.5 && n <= 32 ? 0 : 1)' "$value" || return 1
        cell_cpus=$value ;;
      pids) [[ "$value" =~ ^[1-9][0-9]{2,4}$ ]] && (( value >= 512 && value <= 32768 )) || return 1
        cell_pids=$value ;;
      *) return 1 ;;
    esac
  done
}
if [[ -n "$limits_arg" ]] && ! apply_limits "$limits_arg"; then
  printf '%s\n' '--limits must be default, or memory=<512m-64g>,cpus=<0.5-32>,pids=<512-32768> (any of them)' >&2
  exit 64
fi
# Email self-serve: --mail with --mail-provision-credential and no --mail-credential is a cell whose AWS
# credentials come from the host's provisioner (POST /credentials, memory only); no key is mounted.
if [[ -z "$mail_config_path" && -n "$mail_credential_path" ]] \
  || [[ -n "$mail_config_path" && -z "$mail_credential_path" && -z "$mail_provision_path" ]]; then
  printf '%s\n' '--mail needs --mail-credential, or --mail-provision-credential for credentials from the provisioner' >&2
  exit 64
fi
if [[ -n "$mail_provision_path" && -z "$mail_config_path" ]]; then
  printf '%s\n' '--mail-provision-credential needs --mail' >&2
  exit 64
fi
# Which OpenRouter providers may serve the cell's model turns (files security follow-up, 2026-10-02): zdr (only
# zero-data-retention endpoints, the default), deny (no provider that stores or trains on the data) or none.
model_data_policy=${TALLIS_MODEL_DATA_POLICY:-zdr}
if [[ ! "$model_data_policy" =~ ^(zdr|deny|none)$ ]]; then
  printf '%s\n' 'TALLIS_MODEL_DATA_POLICY must be zdr, deny or none' >&2
  exit 64
fi






NATIVE_TURN_USD_CAP_DEFAULT="2"
turn_usd_cap_rule='^[0-9]{1,3}([.][0-9]{1,4})?$'
for value in "${TALLIS_NATIVE_TURN_USD_CAP:-}" "$NATIVE_TURN_USD_CAP_DEFAULT"; do
  if [[ -n "$value" ]] && { [[ ! "$value" =~ $turn_usd_cap_rule ]] || ! awk -v usd="$value" 'BEGIN { exit !(usd + 0 >= 0.01) }'; }; then
    printf '%s\n' 'TALLIS_NATIVE_TURN_USD_CAP must be a USD amount from 0.01 to 999.99, or unset' >&2
    exit 64
  fi
done
turn_usd_cap_given=0
[[ -n "${TALLIS_NATIVE_TURN_USD_CAP+set}" ]] && turn_usd_cap_given=1

# Native search (bug-native-search-limit-not-settable): web searches per cell per UTC day. TALLIS_NATIVE_SEARCH_DAILY_LIMIT
# set is the cell's own value in config.json.nativeSearchDailyLimit (0 keeps search off); empty drops it; unset keeps the
# one config.json has, so a restart or a release never loses it (tester.ts startPlan passes it again too). Without a value
# the key proxy's default applies (NATIVE_SEARCH_DAILY_LIMIT, 150), never written here, so a new default reaches every cell.
if [[ -n "${TALLIS_NATIVE_SEARCH_DAILY_LIMIT:-}" && ! "$TALLIS_NATIVE_SEARCH_DAILY_LIMIT" =~ ^[0-9]{1,4}$ ]]; then
  printf '%s\n' 'TALLIS_NATIVE_SEARCH_DAILY_LIMIT must be a whole number of searches a day from 0 to 9999, or unset' >&2
  exit 64
fi
search_limit_given=0
[[ -n "${TALLIS_NATIVE_SEARCH_DAILY_LIMIT+set}" ]] && search_limit_given=1
# Native model (decision 104): the cell's OpenClaw model and thinking default, config.json nativeModel and nativeThinking.
# TALLIS_NATIVE_MODEL / TALLIS_NATIVE_THINKING set write them; empty drops them; unset keeps config.json's (tester.ts
# startPlan passes them again too). Without a value the image's openclaw.json applies (gpt-5.6-sol, low), never written
# here. The lists are cell/openclaw/native-model.mjs's; a value outside them starts nothing (checked below, with the
# saved one).
native_model_given=0
[[ -n "${TALLIS_NATIVE_MODEL+set}" ]] && native_model_given=1
native_thinking_given=0
[[ -n "${TALLIS_NATIVE_THINKING+set}" ]] && native_thinking_given=1

tenant=$1
cell_port=${2:-7200}
live_view_port=${3:-7201}
container="tallis-cell-${tenant}"
volume="tallis-cell-${tenant}"
image=${TALLIS_CELL_IMAGE:-localhost/tallis-cell:dev}
state_root_input=${TALLIS_STATE_DIR:-.state/cell}
if [[ "$state_root_input" == /* ]]; then
  state_root=$(realpath -m "$state_root_input")
else
  state_root=$(realpath -m "$repo_root/../$state_root_input")
fi
if [[ "$state_root/" == "$repo_root/"* ]]; then
  printf 'TALLIS_STATE_DIR must resolve outside the image build context: %s\n' "$state_root" >&2
  exit 64
fi
tenant_state="${state_root}/${tenant}"
secrets_dir="${tenant_state}/secrets"
principals_path="${tenant_state}/ssh-principals"

if [[ ! "$tenant" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]]; then
  printf '%s\n' 'tenant id must be 1-63 lowercase letters, numbers, or hyphens' >&2
  exit 64
fi
# Once selected, self-host isolation survives ordinary restarts without another flag.
isolation_marker="${tenant_state}/.self-hosted"
if [[ -L "$isolation_marker" || ( -e "$isolation_marker" && ! -f "$isolation_marker" ) ]]; then
  printf '%s\n' 'invalid self-host isolation marker; refusing to select host credentials' >&2
  exit 64
fi
if [[ "$recover_hosted" == "1" && ( -e "${tenant_state}/config.json" || -L "${tenant_state}/config.json" ) ]]; then
  printf '%s\n' 'hosted recovery requires an absent config.json' >&2
  exit 64
fi
if [[ ! -f "${tenant_state}/config.json" && ( -e "$isolation_marker" || ( "$recover_hosted" != "1" && ( -e "${secrets_dir}/broker_agent_credential" || -L "${secrets_dir}/broker_agent_credential" || -e "${secrets_dir}/customer_session_key" || -L "${secrets_dir}/customer_session_key" ) ) ) ]]; then
  printf '%s\n' 'existing cell config.json is missing; restore it before starting' >&2
  exit 64
fi
if [[ -f "${tenant_state}/config.json" ]]; then
  saved_self_host=$(node -e 'try { const v=JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).selfHosted; if (v !== undefined && typeof v !== "boolean") process.exit(1); process.stdout.write(v === true ? "1" : "0"); } catch { process.exit(1); }' "${tenant_state}/config.json") || {
    printf '%s\n' 'config.json is invalid; refusing to select host credentials' >&2
    exit 64
  }
  if [[ -e "$isolation_marker" && "$saved_self_host" != "1" ]]; then
    printf '%s\n' 'self-host isolation policy is missing; restore config.json before starting' >&2
    exit 64
  fi
  [[ "$saved_self_host" == "1" ]] && self_host=1
fi
if [[ "$self_host" != "1" && ( "$host_search_key" == "1" || "$host_founder_inbox" == "1" ) ]]; then
  printf '%s\n' 'host credential opt-ins require --self-host' >&2
  exit 64
fi
if [[ "$host_search_key" == "1" && ( "$own_key" != "1" || ! -f "${HOME}/.config/brave/key" || -L "${HOME}/.config/brave/key" || ! -s "${HOME}/.config/brave/key" ) ]]; then
  printf '%s\n' '--host-search-key requires --own-key and a regular nonempty host search key' >&2
  exit 64
fi
if [[ "$host_founder_inbox" == "1" ]]; then
  checked_inbox_master="${TALLIS_FOUNDER_INBOX_SECRET_FILE:-${HOME}/.config/tallis/keys/founder-inbox}"
  if [[ ! -f "$checked_inbox_master" || -L "$checked_inbox_master" || ! -s "$checked_inbox_master" ]]; then
    printf '%s\n' '--host-founder-inbox requires a regular nonempty host inbox master' >&2
    exit 64
  fi
fi

# A saved search limit is checked like a given one (Codex review), before any secret or engine step: a hand-edited
# wrong value starts nothing, never a guess. Set the variable (0-9999) or empty to replace or drop it.
if [[ "$search_limit_given" == 0 && -f "${tenant_state}/config.json" ]] && ! node -e '
  let value; try { value = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).nativeSearchDailyLimit; } catch { process.exit(0); }
  process.exit(value === undefined || Number.isInteger(value) && value >= 0 && value <= 9999 ? 0 : 1);
' "${tenant_state}/config.json"; then
  printf '%s\n' 'config.json has a wrong nativeSearchDailyLimit: start with TALLIS_NATIVE_SEARCH_DAILY_LIMIT set to 0-9999, or empty to drop it' >&2
  exit 64
fi
# The native model and thinking, given or saved, against native-model.mjs's lists, before any secret or engine step.
if ! NATIVE_MODEL_GIVEN="$native_model_given" NATIVE_MODEL="${TALLIS_NATIVE_MODEL:-}" NATIVE_THINKING_GIVEN="$native_thinking_given" \
  NATIVE_THINKING="${TALLIS_NATIVE_THINKING:-}" node --input-type=module -e '
  const { existsSync, readFileSync } = await import("node:fs");
  const { checkNativeChoice } = await import(process.argv[1]);
  let saved = {};
  try { if (existsSync(process.argv[2])) saved = JSON.parse(readFileSync(process.argv[2], "utf8")); } catch { saved = {}; }
  const pick = (given, value, previous) => given === "1" ? (value === "" ? undefined : value) : previous;
  try {
    checkNativeChoice({ model: pick(process.env.NATIVE_MODEL_GIVEN, process.env.NATIVE_MODEL, saved.nativeModel),
      thinking: pick(process.env.NATIVE_THINKING_GIVEN, process.env.NATIVE_THINKING, saved.nativeThinking) });
  } catch (error) {
    console.error(`${error.message} (TALLIS_NATIVE_MODEL / TALLIS_NATIVE_THINKING, or the saved config.json)`);
    process.exit(1);
  }
' "$repo_root/cell/openclaw/native-model.mjs" "${tenant_state}/config.json"; then
  exit 64
fi

# The cell's runtime (lanes/vm-per-cell.md, decision 36): empty runs it as a container on the host's kernel (the engine's
# default runtime); TALLIS_CELL_RUNTIME=kata (Docker only: Kata has no podman support) runs it in its own small VM,
# with the same image, limits, mounts and secrets. The choice is the host's, never kept in a tenant's state.
cell_runtime=${TALLIS_CELL_RUNTIME-}
case "$cell_runtime:$engine" in
  :*|kata:docker) ;;
  *) printf 'TALLIS_CELL_RUNTIME must be empty, or kata with docker; not %s with %s\n' "$cell_runtime" "$engine" >&2
    exit 64 ;;
esac
runtime_options=()
# On a shared server root's Docker runs only VM cells: a Docker cell there without Kata would share the server's kernel
# as root, off its tenant network (Codex merge M-1).
if [[ "$engine" == docker && "$cell_runtime" != kata && -e /etc/tallis/server.env ]]; then
  printf '%s\n' 'on a shared server a Docker cell runs in its own VM: TALLIS_CELL_RUNTIME=kata' >&2
  exit 64
fi
if [[ "$cell_runtime" == kata ]]; then
  # TALLIS_CELL_IN_VM: the entrypoint gives x11vnc its accept thread (its single loop never accepts in a Kata VM).
  runtime_options+=(--runtime kata --env TALLIS_CELL_IN_VM=1)
  # The VM's network (TALLIS_CELL_NETWORK, required): on the shared server the tenant's own Docker network, which
  # setup.sh makes with source NAT to the tenant's exit IP; "bridge" is Docker's default one (laptop tests only).
  # Never a silent default: a cell on the wrong network leaves from the wrong IP.
  cell_network=${TALLIS_CELL_NETWORK-}
  if [[ ! "$cell_network" =~ ^(bridge|tallis-vm-[a-z0-9][a-z0-9-]{0,62})$ ]]; then
    printf '%s\n' 'TALLIS_CELL_RUNTIME=kata needs TALLIS_CELL_NETWORK: tallis-vm-<tenant> (setup.sh makes it) or bridge' >&2
    exit 64
  fi
  # Docker's own bridge has no tenant source NAT and is outside the server's VM firewall: never on a shared server.
  if [[ "$cell_network" == bridge && -e /etc/tallis/server.env ]]; then
    printf '%s\n' 'TALLIS_CELL_NETWORK=bridge is for laptop tests: a shared server cell runs on its tallis-vm-<tenant> network' >&2
    exit 64
  fi
  if [[ "$cell_network" != bridge && "$cell_network" != "tallis-vm-${tenant}" ]]; then
    printf 'TALLIS_CELL_NETWORK %s is not tenant %s'"'"'s network\n' "$cell_network" "$tenant" >&2
    exit 64
  fi
  runtime_options+=(--network "$cell_network")
  # Docker's resolver on a user network (127.0.0.11) lives in the host's namespace, out of the VM's reach: the VM
  # gets the server's own upstream resolvers as its resolv.conf (TALLIS_CELL_RESOLV, written by setup.sh).
  if [[ -n "${TALLIS_CELL_RESOLV:-}" ]]; then
    if [[ ! -f "$TALLIS_CELL_RESOLV" ]] || grep -Evq '^(nameserver [0-9.]+|#.*)?$' "$TALLIS_CELL_RESOLV"; then
      printf 'TALLIS_CELL_RESOLV is not a resolv.conf of nameserver lines: %s\n' "$TALLIS_CELL_RESOLV" >&2
      exit 64
    fi
    runtime_options+=(--volume "$(realpath "$TALLIS_CELL_RESOLV"):/etc/resolv.conf:ro")
  elif [[ "$cell_network" != bridge ]]; then
    printf '%s\n' 'TALLIS_CELL_RUNTIME=kata on a tenant network needs TALLIS_CELL_RESOLV (setup.sh writes /etc/tallis/vm-resolv.conf)' >&2
    exit 64
  fi
fi

# One start of a tenant at a time (secret-rotation review SR-04): two starts could interleave the secrets'
# generations, the config and the mounts. The script runs again under flock --close, so the lock belongs to that
# flock process only and no container or engine helper started here can keep it (as scripts/gate.sh).
if [[ "${TALLIS_RUN_LOCAL_LOCKED:-}" != "$tenant" ]]; then
  (umask 077 && mkdir -p "${state_root}/.locks")
  lock_status=0
  TALLIS_RUN_LOCAL_LOCKED=$tenant flock --nonblock --conflict-exit-code 75 --close "${state_root}/.locks/${tenant}.lock" \
    bash "${BASH_SOURCE[0]}" "${original_args[@]}" || lock_status=$?
  if [[ "$lock_status" == "75" ]]; then
    printf 'another start of tenant %s is running (lock %s); nothing was changed\n' "$tenant" "${state_root}/.locks/${tenant}.lock" >&2
  fi
  exit "$lock_status"
fi

validate_port() {
  local port=$1
  if [[ ! "$port" =~ ^[0-9]+$ ]] || (( port < 7200 || port > 7299 )); then
    printf 'port must be in the cell lane range 7200-7299: %s\n' "$port" >&2
    exit 64
  fi
}

validate_port "$cell_port"
validate_port "$live_view_port"
if [[ "$cell_port" == "$live_view_port" ]]; then
  printf '%s\n' 'cell and live-view ports must differ' >&2
  exit 64
fi

# Record this choice under the tenant lock before copying any host credential. A failed initial
# start with no config must be recovered explicitly rather than silently reverting to hosted mode.
if [[ "$self_host" == "1" && ! -e "$isolation_marker" ]]; then
  (umask 077 && mkdir -p "$tenant_state")
  node -e '
    const fs = require("node:fs"), path = require("node:path");
    const marker = process.argv[1];
    try {
      const fd = fs.openSync(marker, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_NOFOLLOW, 0o600);
      try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      const dir = fs.openSync(path.dirname(marker), fs.constants.O_RDONLY | fs.constants.O_DIRECTORY);
      try { fs.fsyncSync(dir); } finally { fs.closeSync(dir); }
    } catch { process.stderr.write("cannot persist self-host isolation marker; start refused\n"); process.exit(1); }
  ' "$isolation_marker" || exit 64
fi

test_fixture=${TALLIS_TEST_FIXTURE:-0}
if [[ "$own_key" == "1" ]]; then
  # Founder only: his own OpenRouter key file becomes this tenant's model_credential. Never
  # printed; checked by mode and size only.
  own_key_path="${HOME}/.config/openrouter/key"
  if [[ "$test_fixture" == "1" ]]; then
    printf '%s\n' '--own-key is for a real cell, not the fixture cell' >&2
    exit 64
  fi
  if [[ -e "${secrets_dir}/model-key.json" ]]; then
    printf '%s\n' "--own-key refused: tenant ${tenant} has a provisioned model key" >&2
    exit 64
  fi
  if [[ ! -f "$own_key_path" || ! -s "$own_key_path" ]]; then
    printf '%s\n' "--own-key: no key file at ${own_key_path}" >&2
    exit 64
  fi
  own_key_mode=$(stat -L --format '%a' "$own_key_path")
  if (( (8#$own_key_mode & 8#077) != 0 )); then
    printf '%s\n' "--own-key: ${own_key_path} must be private (mode 600), not ${own_key_mode}" >&2
    exit 64
  fi
  # Match the key proxy's minimum after trimming; reject locally before copying or starting a cell.
  if ! node -e 'const fs = require("node:fs"); try { if (Buffer.byteLength(fs.readFileSync(process.argv[1], "utf8").trim(), "utf8") < 32) process.exit(1); } catch { process.exit(1); }' "$own_key_path"; then
    printf '%s\n' '--own-key: key file must contain at least 32 bytes after trimming' >&2
    exit 64
  fi
  (umask 077 && mkdir -p "$secrets_dir")
  install -m 0600 "$own_key_path" "${secrets_dir}/model_credential"
  # The founder's Brave Search key, when he has one, becomes this tenant's search_credential (the web
  # research tools). Same checks; never printed. Without it the cell has no web tools.
  own_search_key_path="${HOME}/.config/brave/key"
  if [[ "$self_host" == "1" && "$host_search_key" != "1" ]]; then
    : # Preserve any existing secret but do not read or mount it without this start's opt-in.
  elif [[ -e "$own_search_key_path" ]]; then
    if [[ ! -f "$own_search_key_path" || ! -s "$own_search_key_path" ]]; then
      printf '%s\n' "--own-key: ${own_search_key_path} is empty or not a file" >&2
      exit 64
    fi
    own_search_key_mode=$(stat -L --format '%a' "$own_search_key_path")
    if (( (8#$own_search_key_mode & 8#077) != 0 )); then
      printf '%s\n' "--own-key: ${own_search_key_path} must be private (mode 600), not ${own_search_key_mode}" >&2
      exit 64
    fi
    install -m 0600 "$own_search_key_path" "${secrets_dir}/search_credential"
  else
    # The founder removed his key: the tenant's copy and its podman secret go too, once no container
    # of this tenant runs (below) (review RT-04).
    drop_search_key=1
  fi
elif [[ "$tenant_key" == "1" ]]; then
  # A tester's own key, placed by scripts/tester.sh. Checked by type, mode and size; compared with the
  # founder's key by content only (cmp), never printed.
  given_key_path="${secrets_dir}/model_credential"
  if [[ "$test_fixture" == "1" ]]; then
    printf '%s\n' '--tenant-key is for a real cell, not the fixture cell' >&2
    exit 64
  fi
  if [[ -e "${secrets_dir}/model-key.json" ]]; then
    printf '%s\n' "--tenant-key refused: tenant ${tenant} has a provisioned model key" >&2
    exit 64
  fi
  if [[ -L "$given_key_path" || ! -f "$given_key_path" || ! -s "$given_key_path" ]]; then
    printf '%s\n' "--tenant-key: no key file at ${given_key_path} (scripts/tester.sh add --model-key-file places it)" >&2
    exit 64
  fi
  given_key_mode=$(stat --format '%a' "$given_key_path")
  if (( (8#$given_key_mode & 8#077) != 0 )); then
    printf '%s\n' "--tenant-key: ${given_key_path} must be private (mode 600), not ${given_key_mode}" >&2
    exit 64
  fi
  founder_key_path="${HOME}/.config/openrouter/key"
  if [[ -f "$founder_key_path" ]] && cmp -s <(tr -d '[:space:]' <"$founder_key_path") <(tr -d '[:space:]' <"$given_key_path"); then
    printf '%s\n' "--tenant-key refused: tenant ${tenant}'s key is the founder's own key" >&2
    exit 64
  fi
elif [[ "$test_fixture" != "1" ]]; then
  # The tenant's own OpenRouter key, made by the broker's key provisioner in this same secrets
  # folder. It is never generated here, and no shared key is ever used.
  node "$cell_dir/model-key.mjs" "$state_root" "$tenant" >/dev/null || exit 64
fi
# The progress and risk checks (OpenRouter's decisions endpoint) spend the tenant's own model key: the same
# per-tenant monthly limit, and no new exposure (the cell already holds it). Before 2026-09-29 real cells got a
# random risk_credential, so every check answered 401 and long runs stopped (Jev 0.86: reuse the model key).
if [[ "$test_fixture" != "1" && -s "${secrets_dir}/model_credential" ]]; then
  install -m 0600 "${secrets_dir}/model_credential" "${secrets_dir}/risk_credential"
fi

if container_exists "$container"; then
  printf 'container already exists: %s\n' "$container" >&2
  exit 1
fi
# The agent's own address (contract 7c): the checked config goes into CellConfig.mail, and the tenant's
# AWS key becomes its mail_credential secret (JSON, mode 600), read in the cell by the mail code only.
# Refused: a fixture cell, an incomplete or unknown config, a prefix that is not this tenant's, a
# credential file that is missing, a link, not private (mode 600) or not one AWS profile. Never printed.
# Email round 2b: the config may name the host's MailProvisioner (provisionerUrl: http://127.0.0.1:<port>
# or https://, nothing else). It goes together with --mail-provision-credential <file> (the token
# hosts/aws-mail provision-credential writes), installed as mail_provision_credential (mode 600, same
# checks); one without the other is refused. A loopback URL gets a one-port forward (podman's pasta
# -T <port>: the cell's 127.0.0.1:<port> is the host's, and no other host port); Docker has no such
# forward, so there only an https:// provisioner is taken (Jev 0.43: my call).
mail_config=""
mail_provision=0
mail_vended=0
provisioner_port=""
if [[ -n "$mail_config_path" ]]; then
  if [[ "$test_fixture" == "1" ]]; then
    printf '%s\n' '--mail is for a real cell, not the fixture cell' >&2
    exit 64
  fi
  (umask 077 && mkdir -p "$secrets_dir")
  provision_args=()
  if [[ -n "$mail_provision_path" ]]; then
    provision_args=("$mail_provision_path" "${secrets_dir}/mail_provision_credential")
    mail_provision=1
  fi
  if [[ -n "$mail_credential_path" ]]; then
    mail_config=$(MAIL_ENGINE="$engine" node "$cell_dir/server/mail-config.mjs" install "$tenant" "$mail_config_path" \
      "$mail_credential_path" "${secrets_dir}/mail_credential" "${provision_args[@]}") || exit 64
  else
    # Self-serve: no key; a key file left from before (a migrated tenant) is never mounted again.
    mail_vended=1
    mail_config=$(MAIL_ENGINE="$engine" node "$cell_dir/server/mail-config.mjs" install-vended "$tenant" "$mail_config_path" \
      "${provision_args[@]}") || exit 64
  fi
  provisioner_port=$(node "$cell_dir/server/mail-config.mjs" loopback-port "$mail_config") || exit 64
fi
# The customer's own site and store: --store installs the checked file; an installed one is mounted at
# every start. A loopback base URL (the local fixture) needs podman's one-port forward.
store_port=""
if [[ -n "$store_path" ]]; then
  (umask 077 && mkdir -p "$secrets_dir")
  node "$cell_dir/server/store-credential.mjs" install "$store_path" "${secrets_dir}/store_credential" || exit 64
fi
if [[ -s "${secrets_dir}/store_credential" ]]; then
  store_port=$(node "$cell_dir/server/store-credential.mjs" loopback-port "${secrets_dir}/store_credential") || exit 64
  if [[ -n "$store_port" && "$(basename "$engine")" != podman ]]; then
    printf '%s\n' 'a loopback store (the local fixture) needs podman: Docker has no one-port forward into the cell' >&2
    exit 64
  fi
fi
if [[ "$drop_search_key" == "1" ]]; then
  rm -f "${secrets_dir}/search_credential"
  if [[ "$engine" == podman ]]; then podman secret rm --ignore "tallis-cell-${tenant}-search_credential" >/dev/null; fi
fi

if [[ "${TALLIS_SKIP_BUILD:-0}" != "1" ]]; then
  build_image "$image" "$cell_dir" "$repo_root"
fi
image_digest=$(image_digest "$image")

# secret-rotation: a cell with no volume yet has no broker state, so its secrets start at generation 1.
new_cell=0
if ! volume_exists "$volume"; then
  new_cell=1
  "$engine" volume create "$volume" >/dev/null
fi

umask 077
mkdir -p "$secrets_dir"
for name in model_credential risk_credential broker_agent_credential customer_session_key; do
  path="${secrets_dir}/${name}"
  # Outside fixture mode the model key is the provisioner's (checked above). The fixture cell's
  # scripted model gets a random stand-in.
  if [[ ! -f "$path" && ( "$name" != model_credential || "$test_fixture" == "1" ) ]]; then
    node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))' >"$path"
  fi
  chmod 0600 "$path"
done

# Message the founder (apps/founder-inbox): the tenant's own pass, HMAC-SHA256(master, "founder-inbox:<tenant>"),
# derived here when this machine has the operator's master secret (mode 600; the same derivation as
# hosts/common/src/tenant-secrets.ts). Never in the fixture cell; never printed. Without it the cell keeps notes only.
founder_inbox_master="${TALLIS_FOUNDER_INBOX_SECRET_FILE:-${HOME}/.config/tallis/keys/founder-inbox}"
if [[ "$test_fixture" != "1" && ( "$self_host" != "1" || "$host_founder_inbox" == "1" ) && -f "$founder_inbox_master" && ! -L "$founder_inbox_master" ]]; then
  founder_inbox_mode=$(stat --format '%a' "$founder_inbox_master")
  if (( (8#$founder_inbox_mode & 8#077) != 0 )); then
    printf '%s\n' "${founder_inbox_master} must be private (mode 600), not ${founder_inbox_mode}" >&2
    exit 64
  fi
  MASTER_FILE="$founder_inbox_master" TENANT="$tenant" node -e '
    const master = require("node:fs").readFileSync(process.env.MASTER_FILE, "utf8").trim();
    if (master.length < 32) { process.stderr.write("the founder inbox secret must be 32 characters or more\n"); process.exit(64); }
    process.stdout.write(require("node:crypto").createHmac("sha256", master).update(`founder-inbox:${process.env.TENANT}`).digest("base64url"));
  ' >"${secrets_dir}/founder_inbox_pass.new" || { rm -f "${secrets_dir}/founder_inbox_pass.new"; exit 64; }
  mv -f "${secrets_dir}/founder_inbox_pass.new" "${secrets_dir}/founder_inbox_pass"
fi

# Beta safety: a real cell verifies operator-signed sessions only. The tenant's Ed25519 signing key is
# made here once, stays in this secrets folder (never mounted into the cell), and login-code.sh mints
# codes with it; the cell's config gets the verify key. The fixture cell keeps round 5's sessions.
verify_key=""
if [[ "$test_fixture" != "1" ]]; then
  signing_key="${secrets_dir}/customer_session_signing_key"
  if [[ -e "$signing_key" ]]; then
    verify_key=$(node "$cell_dir/server/session-keys.mjs" verify-key "$signing_key")
  else
    verify_key=$(node "$cell_dir/server/session-keys.mjs" keygen "$signing_key")
  fi
fi

# Sign-in (docs/research/2026-09-29-customer-sign-in.md): --sign-in <file> checks { controlPlaneOrigin, verifyKeys }
# (public: an origin and verify keys, never the operator's own) and keeps it as sign-in.json, used at every start;
# --no-sign-in removes it. Without it the cell takes operator codes only (POST /login).
sign_in_kept="${tenant_state}/sign-in.json"
if [[ "$no_sign_in" == "1" ]]; then rm -f "$sign_in_kept"; fi
if [[ -n "$sign_in_path" ]]; then
  checked=$(node "$cell_dir/server/sign-in-config.mjs" check "$sign_in_path" "$verify_key") || exit 64
  printf '%s\n' "$checked" > "$sign_in_kept"
  chmod 0644 "$sign_in_kept"
fi
limits_kept="${tenant_state}/limits"
if [[ "$limits_arg" == "default" ]]; then rm -f "$limits_kept"; fi
if [[ -n "$limits_arg" && "$limits_arg" != "default" ]]; then
  # One value per name, this start's over the kept ones: --limits cpus=3 keeps a kept memory.
  declare -A kept_by_name=()
  kept_order=()
  kept_limits=""
  [[ -s "$limits_kept" ]] && kept_limits=$(<"$limits_kept")
  IFS=, read -r -a kept_items <<<"${kept_limits:+${kept_limits},}${limits_arg}"
  for item in "${kept_items[@]}"; do
    [[ -n "${kept_by_name[${item%%=*}]+set}" ]] || kept_order+=("${item%%=*}")
    kept_by_name[${item%%=*}]=$item
  done
  merged=()
  for name in "${kept_order[@]}"; do merged+=("${kept_by_name[$name]}"); done
  (IFS=,; printf '%s\n' "${merged[*]}") > "$limits_kept"
fi
cell_memory=3g; cell_cpus=2; cell_pids=2048
if [[ -s "$limits_kept" ]] && ! apply_limits "$(<"$limits_kept")"; then
  printf 'the kept limits are not valid: %s (run with --limits default or new --limits)\n' "$limits_kept" >&2
  exit 64
fi
printf 'limits: memory %s, %s CPUs, %s processes\n' "$cell_memory" "$cell_cpus" "$cell_pids"
sign_in_config=""
if [[ -s "$sign_in_kept" ]]; then
  sign_in_config=$(node "$cell_dir/server/sign-in-config.mjs" check "$sign_in_kept" "$verify_key") || exit 64
  printf 'email sign-in: on (%s)\n' "$(SIGN_IN_CONFIG="$sign_in_config" node -e 'process.stdout.write(JSON.parse(process.env.SIGN_IN_CONFIG).controlPlaneOrigin)')"
fi
# Secret rotation (lanes/secret-rotation.md): the host owns each secret's generation. A secret whose value
# changed since the last start (a new model key) gets generation N+1 in the config, so the cell's broker takes it
# and revokes the old one; a secret changed inside the cell, with no new generation from here, is still refused.
# <name>.generation and <name>.sha256 (the hash only) stay in the secrets folder, mode 600, and move with it
# (tester.sh move). A cell started before this change gets generation 2 once (cell/secret-generations.mjs).
given_secrets=(model_credential risk_credential broker_agent_credential customer_session_key)
[[ -s "${secrets_dir}/search_credential" && "$test_fixture" != "1" && ( "$self_host" != "1" || "$host_search_key" == "1" ) ]] && given_secrets+=(search_credential)
[[ -n "$mail_config" && "$mail_vended" != "1" ]] && given_secrets+=(mail_credential)
[[ "$mail_provision" == "1" ]] && given_secrets+=(mail_provision_credential)
[[ -s "${secrets_dir}/store_credential" ]] && given_secrets+=(store_credential)
[[ -s "${secrets_dir}/founder_inbox_pass" && "$test_fixture" != "1" && ( "$self_host" != "1" || "$host_founder_inbox" == "1" ) ]] && given_secrets+=(founder_inbox_pass)
# egress-hardening (Codex review, finding 1): only a key that names the host relay (setup.sh writes it) reaches a cell.
# Any other rented_credential, the provider's own key with its password from before the relay, is removed here.
rented_relay=""
if [[ -e "${secrets_dir}/rented_credential" || -L "${secrets_dir}/rented_credential" ]]; then
  rented_relay=$(node "$cell_dir/server/rented-address.mjs" relay-of "${secrets_dir}/rented_credential") || rented_relay=""
  if [[ -z "$rented_relay" ]]; then
    rm -f "${secrets_dir}/rented_credential"
    printf 'tester %s: removed a rented address key that does not name the host relay (no provider key goes into a cell)\n' "$tenant" >&2
  fi
fi
[[ -n "$rented_relay" && "$test_fixture" != "1" ]] && given_secrets+=(rented_credential)
secret_generations=$(node "$cell_dir/secret-generations.mjs" "$secrets_dir" "$new_cell" "${given_secrets[@]}") || exit 64
config_path="${tenant_state}/config.json"
if [[ "$test_fixture" == "1" ]]; then
  model_base_url=http://127.0.0.1:7202/v1
  model_id=test/scripted
  allowed_origin=http://127.0.0.1:7210
  start_url=about:blank
  pace_seconds=0
else
  model_base_url=${TALLIS_MODEL_BASE_URL:-https://openrouter.ai/api/v1}
  # act-speed (integrator 2026-10-15): action jobs run on claude-haiku-5.5 (11 s a job, not 34 s); chat and research use the research model.
  model_id=${TALLIS_MODEL_ID:-anthropic/claude-haiku-5.5}
  # first-minute (R-SC3): no site by default; the pane opens when the agent visits a site or a sign-in is needed.
  allowed_origin=${TALLIS_ALLOWED_ORIGIN:-}
  pace_seconds=${TALLIS_PACE_SECONDS:-120}
  start_url=${TALLIS_START_URL:-about:blank}
fi
# Research jobs (no targets) use TALLIS_RESEARCH_MODEL_ID when it is set, else the agent's default.
research_model_id=${TALLIS_RESEARCH_MODEL_ID:-}
if [[ "$test_fixture" == "1" ]]; then research_model_id=""; fi
MODEL_BASE_URL="$model_base_url" MODEL_ID="$model_id" ALLOWED_ORIGIN="$allowed_origin" \
  OWNER_MANAGED_KEY="$((own_key || tenant_key))" SELF_HOSTED="$self_host" \
  ASSISTANT_RUNTIME="${TALLIS_ASSISTANT_RUNTIME:-}" RESEARCH_MODEL_ID="$research_model_id" VERIFY_KEY="$verify_key" MAIL_CONFIG="$mail_config" \
  RECORD_SESSIONS="${TALLIS_RECORD_SESSIONS:-0}" STORE_LOOPBACK="${store_port:+1}" PUBLIC_ORIGIN="${TALLIS_PUBLIC_ORIGIN:-}" \
  SIGN_IN_CONFIG="$sign_in_config" SECRET_GENERATIONS="$secret_generations" MODEL_DATA_POLICY="$model_data_policy" \
  TURN_USD_CAP_GIVEN="$turn_usd_cap_given" TURN_USD_CAP="${TALLIS_NATIVE_TURN_USD_CAP:-}" SEARCH_LIMIT_GIVEN="$search_limit_given" SEARCH_LIMIT="${TALLIS_NATIVE_SEARCH_DAILY_LIMIT:-}" NATIVE_MODEL_GIVEN="$native_model_given" NATIVE_MODEL="${TALLIS_NATIVE_MODEL:-}" NATIVE_THINKING_GIVEN="$native_thinking_given" NATIVE_THINKING="${TALLIS_NATIVE_THINKING:-}" PACE_SECONDS="$pace_seconds" TEST_FIXTURE="$test_fixture" TIME_ZONE="$time_zone" COUNTRY="$country" LANGUAGE_CODE="$language" RENTED_EXIT_COUNTRY="$rented_exit_country" BROWSE_EXIT="$browse_exit" EXIT_SHARED="$exit_shared" FEATURE_FLAGS="$feature_flags" node -e '
  const fs = require("node:fs");
  const [path, cellPort, liveViewPort] = process.argv.slice(1);
  const previous = fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")) : {};
  const assistantRuntime = process.env.ASSISTANT_RUNTIME || previous.runtime;
  if (assistantRuntime !== undefined && !["tallis", "openclaw"].includes(assistantRuntime)) throw new Error("runtime must be tallis or openclaw");
  const config = {
    cellPort: Number(cellPort),
    liveViewPort: Number(liveViewPort),
    cdpPort: 9222,
    modelBaseUrl: process.env.MODEL_BASE_URL,
    modelId: process.env.MODEL_ID,
    modelDataPolicy: process.env.MODEL_DATA_POLICY,
    allowedOrigins: process.env.ALLOWED_ORIGIN ? [process.env.ALLOWED_ORIGIN] : [],
    // New cells follow decision 86. A restart is never consent to migrate an existing cell.
    preview: fs.existsSync(path) ? JSON.parse(fs.readFileSync(path, "utf8")).preview !== false : false,
    paceSeconds: Number(process.env.PACE_SECONDS), timeZone: process.env.TIME_ZONE,
    testFixture: process.env.TEST_FIXTURE === "1",
    contractVersion: "2026-09-23.2"
  };
  if (process.env.OWNER_MANAGED_KEY === "1") config.modelKeyOwnerManaged = true;
  if (process.env.SELF_HOSTED === "1") config.selfHosted = true;
  if (assistantRuntime !== undefined) config.runtime = assistantRuntime;
  if (previous.openclawTurnTimeoutMs !== undefined) config.openclawTurnTimeoutMs = previous.openclawTurnTimeoutMs;
  const turnUsdCap = process.env.TURN_USD_CAP_GIVEN === "1" ? process.env.TURN_USD_CAP : previous.nativeTurnUsdCap;
  if (turnUsdCap !== undefined && turnUsdCap !== "") config.nativeTurnUsdCap = Number(turnUsdCap);
  const searchLimit = process.env.SEARCH_LIMIT_GIVEN === "1" ? process.env.SEARCH_LIMIT : previous.nativeSearchDailyLimit;
  if (searchLimit !== undefined && searchLimit !== "") config.nativeSearchDailyLimit = Number(searchLimit);
  // Decision 104: the native model and thinking default (checked above against native-model.mjs).
  const nativeModel = process.env.NATIVE_MODEL_GIVEN === "1" ? process.env.NATIVE_MODEL : previous.nativeModel;
  if (nativeModel !== undefined && nativeModel !== "") config.nativeModel = nativeModel;
  const nativeThinking = process.env.NATIVE_THINKING_GIVEN === "1" ? process.env.NATIVE_THINKING : previous.nativeThinking;
  if (nativeThinking !== undefined && nativeThinking !== "") config.nativeThinking = nativeThinking;
  if (process.env.COUNTRY) config.country = process.env.COUNTRY;
  if (process.env.LANGUAGE_CODE) config.language = process.env.LANGUAGE_CODE;
  if (process.env.RENTED_EXIT_COUNTRY) config.rentedExitCountry = process.env.RENTED_EXIT_COUNTRY;
  if (process.env.BROWSE_EXIT === "relay") config.browseExit = "relay";
  if (process.env.RESEARCH_MODEL_ID) config.researchModelId = process.env.RESEARCH_MODEL_ID;
  if (process.env.VERIFY_KEY) config.customerSessionVerifyKey = process.env.VERIFY_KEY;
  if (process.env.MAIL_CONFIG) config.mail = JSON.parse(process.env.MAIL_CONFIG);
  if (process.env.RECORD_SESSIONS === "1") config.recordSessions = true;
  if (process.env.EXIT_SHARED === "1") config.exitShared = true;
  if (process.env.FEATURE_FLAGS) config.flags = [...new Set(process.env.FEATURE_FLAGS.split(","))].sort();
  if (process.env.STORE_LOOPBACK === "1") config.storeLoopback = true;
  if (process.env.PUBLIC_ORIGIN) config.publicOrigin = process.env.PUBLIC_ORIGIN;
  if (process.env.SIGN_IN_CONFIG) config.signIn = JSON.parse(process.env.SIGN_IN_CONFIG);
  config.secretGenerations = JSON.parse(process.env.SECRET_GENERATIONS);
  fs.writeFileSync(path, `${JSON.stringify(config)}\n`, { mode: 0o600 });
' "$config_path" "$cell_port" "$live_view_port"
chmod 0644 "$config_path"

mounts=(--volume "$(realpath "$config_path"):/run/tallis/config.json:ro,Z")
# Each secret leaves its file through one no-follow read of the file that was checked, so a file
# swapped for a link or another key after the checks above is refused (beta-kit review f5). Podman
# takes it as an engine secret on stdin. Docker has no such secret: it goes into a fresh private
# staging folder, bind-mounted read-only at /run/tallis-secrets-in, and the entrypoint (root) copies it
# onto a tmpfs at /run/secrets for the cell's user (0400); nothing else in the cell can read either.
staging="${tenant_state}/engine-secrets"
if [[ "$engine" == docker ]]; then
  # Docker keeps a bind mount's numeric owner: staged as uid 10001 or 10002 they would be the cell's
  # or the browser's own files inside (review 2 g1). Refuse to stage them as those users.
  case "$(id -u)" in
    10001|10002) printf '%s\n' 'run-local.sh with docker: refusing to stage secrets as uid 10001 or 10002 (the cell'"'"'s users)' >&2; exit 64 ;;
  esac
  rm -rf "$staging"
  mkdir -m 0700 "$staging"
  # Until the cell has started, a failure takes the staged copies with it (review 2 g2).
  trap 'rm -rf "$staging"' EXIT
  mounts+=(--tmpfs "/run/secrets:rw,mode=0755,size=1m")
fi
give_secret() {
  local name=$1
  shift
  if [[ "$engine" == podman ]]; then
    # rm then create, not create --replace: podman 4.9 (Ubuntu 24.04, the shared server) fails --replace on a
    # secret that does not exist yet ("deleting secret : : no secret data with ID").
    podman secret rm --ignore "tallis-cell-${tenant}-${name}" >/dev/null
    node "$cell_dir/read-secret.mjs" "${secrets_dir}/${name}" --recorded "$@" \
      | podman secret create \
        --label "tallis.tenant=${tenant}" \
        "tallis-cell-${tenant}-${name}" - >/dev/null
    mounts+=(--secret "tallis-cell-${tenant}-${name},target=${name},uid=10001,gid=10001,mode=0400")
  else
    (umask 077 && node "$cell_dir/read-secret.mjs" "${secrets_dir}/${name}" --recorded "$@" >"${staging}/${name}")
    mounts+=(--volume "${staging}/${name}:/run/tallis-secrets-in/${name}:ro")
  fi
}
for name in model_credential risk_credential broker_agent_credential customer_session_key; do
  if [[ "$name" == model_credential && "$tenant_key" == "1" ]]; then give_secret "$name" --not-founder; else give_secret "$name"; fi
done
# Optional: the tenant's web search key (--own-key copies the founder's). Without it, no web tools.
if [[ -s "${secrets_dir}/search_credential" && "$test_fixture" != "1" && ( "$self_host" != "1" || "$host_search_key" == "1" ) ]]; then
  chmod 0600 "${secrets_dir}/search_credential"
  give_secret search_credential
fi
# Optional: the founder inbox pass (derived above). Without it, Message the founder notes stay in the cell.
if [[ -s "${secrets_dir}/founder_inbox_pass" && "$test_fixture" != "1" && ( "$self_host" != "1" || "$host_founder_inbox" == "1" ) ]]; then
  chmod 0600 "${secrets_dir}/founder_inbox_pass"
  give_secret founder_inbox_pass
elif [[ "$engine" == podman && "$self_host" != "1" ]]; then
  podman secret rm --ignore "tallis-cell-${tenant}-founder_inbox_pass" >/dev/null
fi
# Optional (proxy-fallback lane): the rented home address key. egress-hardening: setup.sh writes it for a VM cell as the
# address of its host relay only (no password; cell/server/rented-address.mjs). Without it a site that refuses the cell
# stays refused. Never in the fixture cell; one left from before goes with its podman secret.
if [[ -n "$rented_relay" && "$test_fixture" != "1" ]]; then
  chmod 0600 "${secrets_dir}/rented_credential"
  give_secret rented_credential
elif [[ "$engine" == podman ]]; then
  podman secret rm --ignore "tallis-cell-${tenant}-rented_credential" >/dev/null
fi
# Only with --mail and --mail-credential: a mail_credential left from an earlier start stays out of a cell
# without mail, and out of a self-serve cell (its podman secret goes too).
if [[ -n "$mail_config" && "$mail_vended" != "1" ]]; then
  give_secret mail_credential
elif [[ "$engine" == podman ]]; then
  podman secret rm --ignore "tallis-cell-${tenant}-mail_credential" >/dev/null
fi
# Only with --mail-provision-credential (and so a provisionerUrl): one left from before stays out, and
# its podman secret goes, so the cell never holds a token it was not started with.
if [[ "$mail_provision" == "1" ]]; then
  give_secret mail_provision_credential
elif [[ "$engine" == podman ]]; then
  podman secret rm --ignore "tallis-cell-${tenant}-mail_provision_credential" >/dev/null
fi
# The customer's site and store (wp-skills): mounted whenever the tenant has one; a left-over podman
# secret goes when it does not.
if [[ -s "${secrets_dir}/store_credential" ]]; then
  chmod 0600 "${secrets_dir}/store_credential"
  give_secret store_credential
elif [[ "$engine" == podman ]]; then
  podman secret rm --ignore "tallis-cell-${tenant}-store_credential" >/dev/null
fi
network_options=()
forward_ports=()
[[ -n "$provisioner_port" ]] && forward_ports+=(-T "$provisioner_port")
[[ -n "$store_port" ]] && forward_ports+=(-T "$store_port")
if (( ${#forward_ports[@]} > 0 )); then
  network_options+=(--network "pasta:$(IFS=,; printf '%s' "${forward_ports[*]}"),-U,none")
fi

if [[ -n "${TALLIS_OPERATIONS_CA_PATH:-}" ]]; then
  if [[ ! -f "$TALLIS_OPERATIONS_CA_PATH" ]] \
    || ! ssh-keygen -l -f "$TALLIS_OPERATIONS_CA_PATH" >/dev/null 2>&1; then
    printf 'operations CA path is not a valid SSH public key: %s\n' \
      "$TALLIS_OPERATIONS_CA_PATH" >&2
    exit 64
  fi
  printf 'cell-%s\n' "$tenant" >"$principals_path"
  chmod 0644 "$principals_path"
  operations_ca_path=$(realpath "$TALLIS_OPERATIONS_CA_PATH")
  mounts+=(
    --volume "${operations_ca_path}:/etc/ssh/tallis-ca.pub:ro,Z"
    --volume "$(realpath "$principals_path"):/etc/ssh/tallis-principals:ro,Z"
  )
fi

# The cell's entrypoint installs the Chromium user's network rule (cell/egress.sh) with CAP_NET_ADMIN and
# drops it before supervisord starts; without it the cell refuses to start (same under podman and Docker).
test_options=()





test_options+=(--security-opt "seccomp=${cell_dir}/seccomp.json")
if [[ -n "${TALLIS_TEST_LIVE_EXPIRY_SECONDS:-}" ]]; then
  test_options+=(--env "TALLIS_TEST_LIVE_EXPIRY_SECONDS=${TALLIS_TEST_LIVE_EXPIRY_SECONDS}")
fi
if [[ "$test_fixture" == "1" ]]; then
  test_options+=(--env TALLIS_TEST_FIXTURE=1)
fi
if [[ -n "$NATIVE_TURN_USD_CAP_DEFAULT" ]]; then
  test_options+=(--env "TALLIS_NATIVE_TURN_USD_CAP=${NATIVE_TURN_USD_CAP_DEFAULT}")
fi
# screencast lane: the live pane's view for this start only (screencast or vnc; anything else refused). Unset: the cell's
# default (vnc), so a later start without it falls back.
if [[ -n "${TALLIS_LIVE_VIEW:-}" ]]; then
  case "$TALLIS_LIVE_VIEW" in
    screencast|vnc) test_options+=(--env "TALLIS_LIVE_VIEW=${TALLIS_LIVE_VIEW}") ;;
    *) echo "run-local: TALLIS_LIVE_VIEW is screencast or vnc" >&2; exit 64 ;;
  esac
fi
# hosts-small: an IPv6-only host's NAT64 prefix for the cell's egress rule (cell/egress.sh --nat64; the cell checks it and
# stops on a bad one). Unset: the cell asks its resolver (RFC 7050).
if [[ -n "${TALLIS_NAT64_PREFIX:-}" ]]; then
  if [[ ! "$TALLIS_NAT64_PREFIX" =~ ^[0-9A-Fa-f:]+/[0-9]{2}$ ]]; then echo "run-local: TALLIS_NAT64_PREFIX is <ipv6>/<length>" >&2; exit 64; fi
  test_options+=(--env "TALLIS_NAT64_PREFIX=${TALLIS_NAT64_PREFIX}")
fi

# Operator host configuration only; never persisted in tenant config or secrets.
# Missing/invalid keys produce no options, so ordinary browsing remains unsigned.
while IFS= read -r -d '' signing_option; do
  mounts+=("$signing_option")
done < <(node "$repo_root/hosts/shared-server/request-signing.ts" options /etc/tallis/request-signing.conf)

"$engine" run --detach \
  "${runtime_options[@]}" \
  --name "$container" \
  --hostname "$container" \
  --label "tallis.tenant=${tenant}" \
  --publish "127.0.0.1:${cell_port}:${cell_port}" \
  --env "TALLIS_CELL_BIND=0.0.0.0" \
  --env "TALLIS_TENANT_ID=${tenant}" \
  --env "TALLIS_START_URL=${start_url}" \
  --env "TALLIS_IMAGE_DIGEST=${image_digest}" \
  --shm-size 256m \
  --memory "$cell_memory" \
  --memory-swap "$cell_memory" \
  --cpus "$cell_cpus" \
  --pids-limit "$cell_pids" \
  --cap-add NET_ADMIN \
  --tmpfs "/run/tallis:rw,mode=0700" \
  --volume "${volume}:/data" \
  "${mounts[@]}" \
  "${network_options[@]}" \
  "${test_options[@]}" \
  "$image" >/dev/null
# The cell runs: its staged copies stay mounted until stop-local.sh removes them.
trap - EXIT

printf 'cell API and chat: http://127.0.0.1:%s\n' "$cell_port"
if [[ "$test_fixture" != "1" ]]; then
  key_source=provisioned
  [[ "$own_key" == "1" ]] && key_source='operator key'
  [[ "$tenant_key" == "1" ]] && key_source="the tenant's own"
  printf 'real mode: allowed origin %s, model key %s\n' "$allowed_origin" "$key_source"
  web_search=off
  [[ -s "${secrets_dir}/search_credential" && ( "$self_host" != "1" || "$host_search_key" == "1" ) ]] && web_search=on
  printf 'web research tools: %s\n' "$web_search"
  if [[ -s "${secrets_dir}/store_credential" ]]; then
    printf 'site and store: on (%s)\n' "$(node -e 'process.stdout.write(new URL(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).baseUrl).host)' "${secrets_dir}/store_credential")"
  else
    printf '%s\n' 'site and store: off'
  fi
  if [[ -n "$mail_config" ]]; then
    printf 'agent mail: on (%s)\n' "$(MAIL_CONFIG="$mail_config" node -e 'process.stdout.write(JSON.parse(process.env.MAIL_CONFIG).address ?? "no address yet: the customer chooses it in Email settings")')"
    if [[ "$mail_vended" == "1" ]]; then printf '%s\n' 'mail credentials: from the provisioner (memory only, no key mounted)'; fi
    if [[ "$mail_provision" == "1" ]]; then
      printf 'mail provisioner: %s\n' "$(MAIL_CONFIG="$mail_config" node -e 'process.stdout.write(JSON.parse(process.env.MAIL_CONFIG).provisionerUrl)')"
    else
      printf '%s\n' 'mail provisioner: none (address and recipient changes answer 503)'
    fi
  else
    printf '%s\n' 'agent mail: off'
  fi
  printf 'login code: %s/login-code.sh %s\n' "$cell_dir" "$tenant"
fi
