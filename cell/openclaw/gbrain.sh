#!/bin/sh
set -eu
root=${TALLIS_OPENCLAW_ROOT:-/data/openclaw}
# Do not inherit another brain, database, provider credential or source override.
# GBrain is a private loopback service, never publicly reachable.
exec env -i HOME="$root" PATH=/usr/local/bin:/usr/bin:/bin \
  GBRAIN_HOME="$root/gbrain" \
  /opt/tallis-openclaw/bin/gbrain "$@"
