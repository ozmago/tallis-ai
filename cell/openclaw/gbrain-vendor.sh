#!/usr/bin/env bash
# ops-gbrain-binary-mirror (2026-11-08): this host's copy of the pinned GBrain binary, for image builds when GitHub's release
# download is down. Build scripts pass the printed directory as `--build-context gbrain-vendor=<dir>`; install.sh
# (install-gbrain.mjs) checks the pinned sha256 again inside the build, which stays the only trust.
#
#   gbrain-vendor.sh dir <podman|docker>              print a directory holding a verified gbrain-linux-x64, or nothing.
#                                                     Seeds the cache once from a local tallis-cell image that holds it.
#   gbrain-vendor.sh refresh <podman|docker> <image>  after a build: copy the image's binary into the cache when missing.
#
# Never fails a build: any problem prints nothing (the build then downloads as before). No binary is kept in git.
# The cache: ${TALLIS_GBRAIN_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/tallis}/gbrain-<sha256>/gbrain-linux-x64.
set -uo pipefail
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
pin=${TALLIS_GBRAIN_PIN:-$here/gbrain.sha256}
in_image=/opt/tallis-openclaw/bin/gbrain
sha=$(sed -n 's/^\([a-f0-9]\{64\}\)  gbrain-linux-x64$/\1/p' "$pin" 2>/dev/null | head -1)
[[ -n "$sha" ]] || exit 0
root=${TALLIS_GBRAIN_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/tallis}
dir=$root/gbrain-$sha
file=$dir/gbrain-linux-x64

valid() { [[ -f "$1" ]] && [[ "$(sha256sum "$1" 2>/dev/null | cut -d' ' -f1)" == "$sha" ]]; }

# Docker builds take a named context only through buildx (Docker 23+ builds with it); without it they download as before.
engine_ok() {
  case "$1" in
    podman) command -v podman >/dev/null 2>&1 ;;
    docker) command -v docker >/dev/null 2>&1 && docker buildx build --help 2>/dev/null | grep -q -- '--build-context' ;;
    *) return 1 ;;
  esac
}

# Copy the binary out of an image into the cache, keeping it only when its checksum is the pinned one.
from_image() {
  local engine=$1 image=$2 tmp
  mkdir -p "$dir" 2>/dev/null || return 1
  tmp=$(mktemp "$dir/.gbrain.XXXXXX") || return 1
  if "$engine" run --rm --network none --entrypoint cat "$image" "$in_image" > "$tmp" 2>/dev/null && valid "$tmp"; then
    chmod 0644 "$tmp" && mv -f "$tmp" "$file" && return 0
  fi
  rm -f "$tmp"; return 1
}

case "${1:-}" in
  dir)
    engine=${2:-podman}
    engine_ok "$engine" || exit 0
    if ! valid "$file"; then
      # Seed once from the newest local tallis-cell images (built after a verified download or a verified copy).
      while read -r image; do
        [[ -n "$image" && "$image" != *"<none>"* ]] || continue
        from_image "$engine" "$image" && break
      done < <("$engine" images --format '{{.Repository}}:{{.Tag}}' 2>/dev/null | grep -E '(^|/)tallis-cell:' | head -5)
    fi
    valid "$file" && printf '%s\n' "$dir"
    exit 0 ;;
  refresh)
    engine=${2:-podman}; image=${3:-}
    [[ -n "$image" ]] || exit 0
    engine_ok "$engine" || exit 0
    valid "$file" || from_image "$engine" "$image" || true
    exit 0 ;;
  *) printf 'usage: %s dir <podman|docker> | refresh <podman|docker> <image>\n' "$0" >&2; exit 2 ;;
esac
