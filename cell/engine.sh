# Sourced by run-local.sh, stop-local.sh and login-code.sh: the container engine for this host.
# TALLIS_ENGINE=podman|docker picks one; otherwise podman when it is installed (the founder's laptop),
# else docker (a Linux box with Docker only). Podman keeps its engine secrets; Docker gets the same
# secrets as read-only files the entrypoint copies onto a tmpfs for the cell's user (beta-kit).

engine=${TALLIS_ENGINE:-}
if [[ -z "$engine" ]]; then
  if command -v podman >/dev/null 2>&1; then engine=podman
  elif command -v docker >/dev/null 2>&1; then engine=docker
  else
    printf '%s\n' 'no container engine: install podman or docker, or set TALLIS_ENGINE' >&2
    exit 64
  fi
fi
case "$engine" in
  podman|docker) ;;
  *) printf 'TALLIS_ENGINE must be podman or docker, not %s\n' "$engine" >&2; exit 64 ;;
esac

container_exists() {
  if [[ "$engine" == podman ]]; then podman container exists "$1"
  else docker container inspect "$1" >/dev/null 2>&1; fi
}

volume_exists() {
  if [[ "$engine" == podman ]]; then podman volume exists "$1"
  else docker volume inspect "$1" >/dev/null 2>&1; fi
}

# What the cell reports as its image: the manifest digest under podman, the image ID under Docker (a
# local build has no registry digest there).
image_digest() {
  if [[ "$engine" == podman ]]; then podman image inspect "$1" --format '{{.Digest}}'
  else docker image inspect "$1" --format '{{.Id}}'; fi
}

# The cell image. Docker (BuildKit) reads cell/Containerfile.dockerignore, a copy of
# cell/containerignore (a test keeps the two the same).
build_image() {
  local tag=$1 cell_dir=$2 repo_root=$3 gbrain_ctx
  # ops-gbrain-binary-mirror: this host's verified copy of the pinned GBrain binary, when it has one (else a download).
  gbrain_ctx=$("$cell_dir/openclaw/gbrain-vendor.sh" dir "$engine" || true)
  if [[ "$engine" == podman ]]; then
    podman build --tag "$tag" --file "$cell_dir/Containerfile" ${gbrain_ctx:+--build-context "gbrain-vendor=$gbrain_ctx"} --ignorefile "$cell_dir/containerignore" "$repo_root"
  else
    DOCKER_BUILDKIT=1 docker build --tag "$tag" --file "$cell_dir/Containerfile" ${gbrain_ctx:+--build-context "gbrain-vendor=$gbrain_ctx"} "$repo_root"
  fi || return
  "$cell_dir/openclaw/gbrain-vendor.sh" refresh "$engine" "$tag" || true
}
