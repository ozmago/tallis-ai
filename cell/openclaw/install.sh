#!/bin/sh
# Image-build step only. Contains no runtime secrets and creates no customer state.
set -eu
umask 022
source_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
target=/opt/tallis-openclaw
mkdir -p "$target/bin"
cp "$source_dir/package.json" "$source_dir/package-lock.json" "$target/"
npm ci --prefix "$target" --omit=dev --no-audit --no-fund
npm ci --prefix "$source_dir/export" --omit=dev --no-audit --no-fund
node "$source_dir/install-gbrain.mjs" "$target/bin/gbrain"
chmod 0755 "$source_dir/start.sh" "$source_dir/gbrain.sh" "$source_dir/bootstrap.mjs"
"$target/node_modules/.bin/openclaw" --version
"$target/bin/gbrain" --version
