#!/usr/bin/env bash
# A one-time login code for a running cell's tenant, written to ~/tallis-codes/<tenant>.txt (mode 600;
# TALLIS_CODES_DIR to change it) and never printed. The code is valid for 7 days and logs in once
# (POST /login, the chat's code screen). A cell started by run-local.sh in real mode verifies
# operator-signed sessions: the code is minted here with the tenant's signing key and only its sealed
# record goes into the cell (cell/give-login-code.mjs). Prints the file's path.
#
#   cell/login-code.sh <tenant-id> [customer-id]
set -euo pipefail

cell_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
repo_root=$(cd "$cell_dir/.." && pwd)

usage() {
  printf 'usage: %s <tenant-id> [customer-id]\n' "$0" >&2
  exit 64
}

[[ $# -ge 1 && $# -le 2 ]] || usage
tenant=$1
customer=${2:-$tenant}
if [[ ! "$tenant" =~ ^[a-z0-9][a-z0-9-]{0,62}$ || ! "$customer" =~ ^[a-z0-9][a-z0-9-]{0,62}$ ]]; then
  printf '%s\n' 'tenant and customer ids must be 1-63 lowercase letters, numbers, or hyphens' >&2
  exit 64
fi
state_root_input=${TALLIS_STATE_DIR:-.state/cell}
if [[ "$state_root_input" == /* ]]; then
  state_root=$(realpath -m "$state_root_input")
else
  state_root=$(realpath -m "$repo_root/../$state_root_input")
fi
# shellcheck source=engine.sh
source "$cell_dir/engine.sh"
container="tallis-cell-${tenant}"
if ! container_exists "$container"; then
  printf 'no cell for %s: start it first with cell/run-local.sh\n' "$tenant" >&2
  exit 1
fi
exec node "$cell_dir/give-login-code.mjs" "$tenant" --state-dir "$state_root" --engine "$engine" --customer "$customer"
