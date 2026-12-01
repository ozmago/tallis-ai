#!/usr/bin/env bash
# Stops one tenant's cell on this machine (podman or Docker, as engine.sh picks); --destroy also
# removes its volume, its engine secrets or staged secret copies, and its secret files.
set -euo pipefail

cell_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo_root=$(cd "$cell_dir/.." && pwd)

usage() {
  printf 'usage: %s <tenant-id> [--destroy]\n' "$0" >&2
  exit 64
}

[[ $# -ge 1 && $# -le 2 ]] || usage

tenant=$1
destroy=${2:-}
container="tallis-cell-${tenant}"
volume="tallis-cell-${tenant}"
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
secrets_dir="${state_root}/${tenant}/secrets"
staging="${state_root}/${tenant}/engine-secrets"
principals_path="${state_root}/${tenant}/ssh-principals"

if [[ ! "$tenant" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]]; then
  printf '%s\n' 'tenant id must be 1-63 lowercase letters, numbers, or hyphens' >&2
  exit 64
fi
if [[ -n "$destroy" && "$destroy" != "--destroy" ]]; then
  usage
fi
# shellcheck source=engine.sh
source "$cell_dir/engine.sh"

if container_exists "$container"; then
  "$engine" stop --time 10 "$container" >/dev/null
  "$engine" rm "$container" >/dev/null
fi
# Docker's staged secret copies go with the container; the next start stages them again.
rm -rf "$staging"

if [[ "$destroy" == "--destroy" ]] && volume_exists "$volume"; then
  "$engine" volume rm "$volume" >/dev/null
fi

if [[ "$destroy" == "--destroy" ]]; then
  for name in model_credential risk_credential broker_agent_credential customer_session_key search_credential mail_credential mail_provision_credential store_credential founder_inbox_pass; do
    if [[ "$engine" == podman ]]; then podman secret rm --ignore "tallis-cell-${tenant}-${name}" >/dev/null; fi
    # secret-rotation: its generation and last hash go with it (the volume, and so the broker's record, went above).
    rm -f "${secrets_dir}/${name}" "${secrets_dir}/${name}.generation" "${secrets_dir}/${name}.sha256" \
      "${secrets_dir}/${name}.generation.part" "${secrets_dir}/${name}.sha256.part"
  done
  # The session signing key: every session and code of this cell dies with it.
  rm -f "${secrets_dir}/customer_session_signing_key"
  if [[ -d "$secrets_dir" ]]; then
    rmdir "$secrets_dir"
  fi
  rm -f "$principals_path"

  live_volume_absent=false
  if ! volume_exists "$volume"; then
    live_volume_absent=true
  fi
  sessions_revoked=true
  if [[ "$engine" == podman ]]; then
    for name in model_credential risk_credential broker_agent_credential customer_session_key search_credential mail_credential mail_provision_credential store_credential founder_inbox_pass; do
      if podman secret exists "tallis-cell-${tenant}-${name}"; then
        sessions_revoked=false
      fi
    done
  fi
  [[ -e "$staging" || -e "${secrets_dir}/customer_session_signing_key" ]] && sessions_revoked=false

  TENANT_ID="$tenant" LIVE_VOLUME_ABSENT="$live_volume_absent" SESSIONS_REVOKED="$sessions_revoked" node -e '
    const now = new Date().toISOString();
    const receipt = {
      operationId: require("node:crypto").randomUUID(),
      tenantId: process.env.TENANT_ID,
      liveVolumeAbsent: process.env.LIVE_VOLUME_ABSENT === "true",
      keyDestroyedAt: now,
      sessionsRevoked: process.env.SESSIONS_REVOKED === "true",
      backupsExpireBy: now,
      complete: process.env.LIVE_VOLUME_ABSENT === "true" && process.env.SESSIONS_REVOKED === "true",
    };
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
  '
fi
