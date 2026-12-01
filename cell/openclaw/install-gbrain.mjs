// Image-build step (install.sh): the pinned GBrain binary. ops-gbrain-binary-mirror (2026-11-08): a local copy first, when
// the build passes one (podman/docker build --build-context gbrain-vendor=<dir>, bind-mounted only into install.sh's RUN, so
// it never enters an image layer); else the release download as before. The sha256 in gbrain.sha256 is the only trust:
// a local copy with another checksum fails the build (it is never skipped for the download).
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { writeFile, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const FILE = 'gbrain-linux-x64';
export const URL_PINNED = 'https://github.com/garrytan/gbrain/releases/download/v0.48.5.0/gbrain-linux-x64';
export const VENDOR_DIR = '/run/gbrain-vendor';

export function pinnedSha256(pinFile = new URL('./gbrain.sha256', import.meta.url)) {
  const line = readFileSync(pinFile, 'utf8').trim();
  const match = /^([a-f0-9]{64}) {2}gbrain-linux-x64$/.exec(line);
  if (!match) throw new Error('gbrain.sha256 is not one "<sha256>  gbrain-linux-x64" line');
  return match[1];
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Returns where the bytes came from: 'local' or 'download'.
export async function installGbrain({ target, expected, vendorDir = VENDOR_DIR, url = URL_PINNED, fetchImpl = fetch }) {
  if (!/^[a-f0-9]{64}$/.test(expected ?? '')) throw new Error('GBrain: no pinned checksum');
  const local = join(vendorDir, FILE);
  let bytes, source;
  if (existsSync(local)) {
    bytes = readFileSync(local);
    if (sha256(bytes) !== expected) throw new Error('GBrain local copy checksum mismatch');
    source = 'local';
  } else {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(120000) });
    if (!response.ok) throw new Error(`GBrain download returned ${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (sha256(bytes) !== expected) throw new Error('GBrain checksum mismatch');
    source = 'download';
  }
  await writeFile(target, bytes, { mode: 0o755 });
  await chmod(target, 0o755);
  return source;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.arch !== 'x64' || process.platform !== 'linux') throw new Error('Pinned GBrain binary requires Linux x64');
  const source = await installGbrain({ target: process.argv[2], expected: pinnedSha256() });
  console.log(`GBrain from the ${source === 'local' ? 'local copy' : 'release download'}, checksum verified`);
}
