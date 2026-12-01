import { pathToFileURL } from 'node:url';

// The fixed helpers' entry point. The controller lives in controller.mjs: lifecycle.mjs imports it, and an import of
// this file from there would deadlock this file's top-level await (a module cycle never settles).
import { failureReason } from './controller.mjs';
export { executeNativeMaintenance } from './controller.mjs';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length < 3 || process.argv.length > 4 || (process.argv[3] !== undefined && process.argv[3] !== 'locked')) throw new Error('Invalid fixed helper arguments');
    const { lockedMain } = await import('./lifecycle.mjs');
    await lockedMain(process.argv[2], process.argv[3] === 'locked');
  } catch (error) {
    // Always says why, on one line with names only; the outer run stays quiet when its locked run already said it.
    if (!error?.reported) console.error(`Native data maintenance did not complete: ${failureReason(error)}`);
    process.exitCode = 1;
  }
}
