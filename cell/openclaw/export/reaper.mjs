import { setTimeout as sleep } from 'node:timers/promises';
import { join } from 'node:path';
import { lstat, rmdir } from 'node:fs/promises';
import { NATIVE_PATHS, ARTIFACT_TTL_MS } from './journal.mjs';
import { emptyNativeTree } from './maintenance-files.mjs';

try {
  const [nonce, text] = process.argv.slice(2), expires = Number(text);
  if (process.getuid() !== 0 || process.argv.length !== 4 || !/^[a-f0-9]{32}$/.test(nonce ?? '') || !Number.isSafeInteger(expires) || expires > Date.now() + ARTIFACT_TTL_MS) throw new Error('Invalid expiry');
  const path = join(NATIVE_PATHS.artifacts, nonce);
  while (Date.now() < expires) {
    await lstat(path); // An earlier download/delete may already have removed it.
    await sleep(Math.min(1000, expires - Date.now()));
  }
  await emptyNativeTree(path); await rmdir(path);
} catch { /* A later maintenance operation or restart also reaps abandoned artifacts. */ }
