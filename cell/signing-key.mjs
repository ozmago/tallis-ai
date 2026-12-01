// Optional operator key mount, independent of tenant secrets. No network calls or key diagnostics.
import { closeSync, constants, openSync, writeFileSync, mkdirSync, chownSync, chmodSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { loadSigningKey, assertSigningKeyPath } from '../packages/browser/src/request-signing.ts';

export function stageSigningKey(source, destination) {
  assertSigningKeyPath(destination);
  const key = loadSigningKey(source);
  const fd = openSync(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeFileSync(fd, key.privateKey.export({ type: 'pkcs8', format: 'pem' })); }
  finally { closeSync(fd); }
}

export function prepareSigningKeys(env = process.env, log = console.log) {
  // Fixed runtime folders only: never a tenant's data directory. Clear stale keys even when disabled.
  const slots = [['tallis', '/dev/shm/tallis-signature-server'], ['tallis-agent', '/dev/shm/tallis-signature-agent']];
  for (const [, dir] of slots) rmSync(dir, { recursive: true, force: true });
  if (!env.TALLIS_SIGNATURE_AGENT) { log('request signing: disabled; browsing unsigned'); return; }
  try {
    const source = env.TALLIS_SIGNATURE_KEY_MOUNT || '/run/secrets/request_signing_key';
    for (const [user, dir] of slots) {
      mkdirSync(dir, { mode: 0o700 });
      chmodSync(dir, 0o700);
      stageSigningKey(source, `${dir}/key.pem`);
      const uid = Number(execFileSync('id', ['-u', user], { encoding: 'utf8' }).trim());
      const gid = Number(execFileSync('id', ['-g', user], { encoding: 'utf8' }).trim());
      chownSync(`${dir}/key.pem`, uid, gid);
      chownSync(dir, uid, gid);
    }
    log('request signing: operator key staged');
  } catch {
    for (const [, dir] of slots) rmSync(dir, { recursive: true, force: true });
    log('request signing: disabled (missing or invalid key/config); browsing unsigned');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) prepareSigningKeys();
