# Install Tallis on your own server

Use a dedicated x86-64 Ubuntu 24.04 host or VM with administrative Bash access and outbound internet. The tested VM had 4 GiB of RAM and 30 GiB of disk. The native agent can run commands inside its cell. The host administrator can read the stored state and credentials. Model calls are billed to your OpenRouter account.

Start with a clean copy of the source on the server. If you received the release archive, compare its SHA-256 with the digest supplied by the maintainer, extract it, and open the `tallis-self-host` directory. If you have a Git checkout, use its root directory. Run the host-side commands below in the same administrative Bash session.

## Install the host tools

On a fresh Ubuntu host, run these commands in an administrative Bash shell. They install the same tool versions used in the rehearsal.

```bash
apt-get update
apt-get install -y --no-install-recommends podman ca-certificates curl xz-utils uidmap nftables
(
  set -eu
  tool_dir=$(mktemp -d)
  cd "$tool_dir"
  release=https://nodejs.org/dist/v22.23.2
  archive=node-v22.23.2-linux-x64.tar.xz
  curl -fsSLO "$release/$archive"
  curl -fsSLO "$release/SHASUMS256.txt"
  awk -v name="$archive" '$2 == name' SHASUMS256.txt > node.sha256
  test -s node.sha256
  sha256sum -c node.sha256
  tar -xJf "$archive" -C /usr/local --strip-components=1
)
npm install --global pnpm@11.13.1
```

## Build the chat

In the source directory, verify the included manifest and run the offline contributor tests. Then build the chat. The build downloads pinned JavaScript dependencies.

```bash
sha256sum --quiet -c FILES.sha256
npm test
pnpm --filter @tallis/chat... install --frozen-lockfile
env -u TALLIS_STATS_WEBSITE pnpm --filter @tallis/chat build
```

## Start your cell

Use a dedicated API key from your own OpenRouter account. Model charges go to that account. The configuration accepts `openai/gpt-5.6-sol` and `openai/gpt-6.1-sol`. Choose the model on the server before starting. A new cell needs one model key to use chat. Website accounts are a separate sign-in inside the browser when a task needs them.

In the same administrative Bash shell on the fresh host, enter your key at the hidden prompt. This initializes the private key file. If a key file already exists, the command stops before writing it.

```bash
(
  set -euC
  set +x
  umask 077
  install -d -m 0700 ~/.config/openrouter
  read -rsp 'OpenRouter API key: ' byok_key
  printf '\n'
  printf '%s\n' "$byok_key" > ~/.config/openrouter/key
)
```

Set the state directory outside the source directory. The first launch builds the cell image and generates its local credentials. Set the image format in the same shell as the launch. Podman 4.9’s default OCI format discards the image health check.

```bash
export BUILDAH_FORMAT=docker
export TALLIS_ENGINE=podman
export TALLIS_STATE_DIR=/var/lib/tallis-self-host
export TALLIS_RECORD_SESSIONS=0
export TALLIS_ASSISTANT_RUNTIME=openclaw
export TALLIS_NATIVE_MODEL=openai/gpt-6.1-sol
bash cell/run-local.sh my-cell 7276 7277 --own-key --self-host
```

After startup, run `podman healthcheck run tallis-cell-my-cell` and check its exit status. Once the service is ready it returns zero.

The cell remembers self-host mode across launcher starts. The launcher uses the model key you supplied. Host search and inbox credentials require separate, explicit opt-ins for each start. You can leave both off. If the saved isolation settings are missing or inconsistent, the launcher refuses to start the cell. Restore the cell’s last known-good configuration from your backup and keep its isolation marker in place. If the first start was interrupted before you made a backup, stop and ask your operator to investigate.

The chat can appear before the native assistant is ready on first boot. Run the following command before handing out a login code. If it prints “Still starting”, wait a few seconds and repeat it. It checks the native gateway and mints a code only once the check passes.

```bash
if podman exec tallis-cell-my-cell node -e 'fetch("http://127.0.0.1:18789/healthz", {redirect: "error", signal: AbortSignal.timeout(3000)}).then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))'; then
  bash cell/login-code.sh my-cell
else
  printf '%s\n' 'Still starting'
fi
```

On a fresh single-user host, `--own-key` means the operator key you just supplied. The last command writes a one-time login code to a private file and prints its path. Read that file in your private terminal. Use a fresh code for each login.

## Open the chat

On the device where you will use the chat, forward local port 7276 to the server's loopback port 7276 through SSH. An SSH client on a phone can make the same local forward. The rehearsal used a phone-sized Chromium session over this tunnel.

```bash
ssh -N -L 127.0.0.1:7276:127.0.0.1:7276 your-user@your-server
```

Visit `http://127.0.0.1:7276/?code`, enter the one-time code and tap **Log in**. For a first model call, ask Tallis to open a public page you choose and quote its heading with the link. Compare the heading with the page and check the served model and charge in your provider account.

To check persistence, restart the cell on the server, generate another login code and reopen the same task.

```bash
podman restart tallis-cell-my-cell
```

Repeat the readiness check above to mint a fresh login code. Reopen the same conversation and check that the earlier result is present.

## Troubleshooting and support

If OpenRouter rejects the key, replace the operator's private key file, retaining mode 0600. Run `bash cell/stop-local.sh my-cell` without additional flags, repeat the same launch command in the same shell, then send a new message. The ordinary stop preserves the cell's stored work. In this setup the in-app contact form saves feedback locally. Use email to reach a maintainer. The optional Tallis statistics collector has no website ID in the build above. Session recording is off. The “Send problem reports” setting records reports locally for the host operator. Share cards, help and privacy links refer to Tallis’s hosted service. The self-host operator controls the server and its data.

For setup help or a contribution, email ops@tallis.works with the archive digest, the first step where you got stuck and the message shown. Send security reports privately to the same address. Keep credentials and login codes out of the report.

To try a task of your own or contribute a change, return to the [project README](README.md).
