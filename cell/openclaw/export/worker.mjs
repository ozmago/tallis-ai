import { join } from 'node:path';
import { NATIVE_PATHS, readBounded } from './journal.mjs';
import { projectNativeData } from './projection.mjs';
import { revokeNativeAuthorities } from './credentials.mjs';
import { failureReason } from './controller.mjs';

try {
  const [operation, nonce] = process.argv.slice(2);
  if (process.getuid() !== 10007 || process.getgid() !== 10007 || process.argv.length !== 4 || !/^[a-f0-9]{32}$/.test(nonce ?? '')) throw new Error('Invalid worker identity or request');
  const work = join(NATIVE_PATHS.work, nonce);
  if (operation === 'project') {
    const knownTokens = await readBounded(join(work, 'tokens.json'), { uid: 0, maxBytes: 131072 });
    const result = await projectNativeData({ sourceRoot: join(work, 'source'), outputRoot: join(work, 'output'), knownTokens });
    console.log(JSON.stringify({ completed: true, bytes: result.bytes, rows: result.rows }));
  } else if (operation === 'rotate') {
    console.log(JSON.stringify({ completed: true, ...await revokeNativeAuthorities({ nativeRoot: NATIVE_PATHS.source }) }));
  } else throw new Error('Invalid worker operation');
} catch (error) {
  // One line with names only (a table name is a name, a row value is not); the root helper passes it on.
  console.error(`Native data worker did not complete: ${failureReason(error)}`);
  process.exitCode = 1;
}
