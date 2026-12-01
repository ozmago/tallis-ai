#!/bin/sh
set -eu
umask 077
export TALLIS_OPENCLAW_ROOT=${TALLIS_OPENCLAW_ROOT:-/data/openclaw}
export OPENCLAW_STATE_DIR="$TALLIS_OPENCLAW_ROOT"
export OPENCLAW_CONFIG_PATH=/run/tallis-openclaw/openclaw.json
export HOME="$TALLIS_OPENCLAW_ROOT"
: "${TALLIS_OPENCLAW_GATEWAY_TOKEN:?Set the per-cell gateway token}"
: "${TALLIS_OPENCLAW_MODEL_BASE_URL:?Set the protected per-cell model proxy URL}"
: "${TALLIS_OPENCLAW_MODEL_TOKEN:?Set the per-cell model proxy credential}"
node /opt/tallis/cell/openclaw/bootstrap.mjs "$TALLIS_OPENCLAW_ROOT" "$OPENCLAW_CONFIG_PATH"
if [ ! -f "$TALLIS_OPENCLAW_ROOT/gbrain/.gbrain/config.json" ]; then
  /opt/tallis/cell/openclaw/gbrain.sh init --pglite --no-embedding --non-interactive
fi
exec node /opt/tallis/cell/openclaw/runtime.mjs
