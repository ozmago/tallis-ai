#!/usr/bin/env node
import { mkdir, lstat, readFile, writeFile, readdir, chmod, rename, rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { resolve, isAbsolute, join, dirname, parse } from 'node:path';
import { nativeConfig } from './native-model.mjs';

const root = process.argv[2] || process.env.TALLIS_OPENCLAW_ROOT || '/data/openclaw';
const configPath = process.argv[3] || join(root, 'openclaw.json');
// Decision 104: this cell's model and thinking default, checked and passed by cell/server/openclaw-start.mjs (empty: unset).
// The same trusted startup passes the person's named time zone for OpenClaw's built-in temporal context.
const choice = { model: process.env.TALLIS_NATIVE_MODEL || undefined, thinking: process.env.TALLIS_NATIVE_THINKING || undefined,
  timeZone: process.env.TALLIS_NATIVE_TIME_ZONE };
const templates = new URL('./workspace/', import.meta.url);
// Workspace files are seeded once and then belong to the agent and the person. A file still exactly as an earlier image
// shipped it (its SHA256 is listed here) is refreshed to this image's text; a file anyone changed is kept. Add the old
// text's SHA256 here whenever a template changes, or existing cells keep the old instructions.
const SHIPPED = {
  'AGENTS.md': ['850fd49d5bb0f8cfe852d1eb393bdb1fc461120cc30a0fae13a2f1f98c6b24e0', // 4c6a446e9, before the F10 line
    '55081c57fccf16690a7c86e779337008a4677a9fe2de1e57294d921e0542ec6c', // 228483157 (F10), before the open-page line (b5)
    '4b66a84a8a14b3a9454d7955c6a0cfbb0f8a7b0fc736e753d687e825a66744ed', // 144b250d9 (open page), before the sign-in ask lines
    '459d62a8d5cd4998532d6c4d2ae0beb44de6c2a28a32119676de6b738ca51a7f', // 94c850e97 (signin-ask-b3), before Let Tallis continue
    '36e8aeb7a362fc28308ffc39fd0cca16b29a93fd09af5a2885c139d85e15caf2'], // 9866d9db5 (signin-ask-b5, pushed, never merged), before "or tell me here"
};
const sha256 = data => createHash('sha256').update(data).digest('hex');

async function noSymlinks(path) {
  for (let part = resolve(path); ; part = dirname(part)) {
    try {
      if ((await lstat(part)).isSymbolicLink()) throw new Error(`Refusing symlink in private state: ${part}`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (part === parse(part).root) break;
  }
}

async function privateDirectory(path) {
  await noSymlinks(path);
  await mkdir(path, { recursive: true, mode: 0o700 });
  await chmod(path, 0o700);
}

async function seed(path, content, shipped = []) {
  await noSymlinks(path);
  try {
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    if (!(await lstat(path)).isFile()) throw new Error(`Not a regular state file: ${path}`);
    if (!shipped.includes(sha256(await readFile(path)))) return;
    const temporary = `${path}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
  }
}

try {
  if (!isAbsolute(root) || resolve(root) === parse(root).root) throw new Error('Private state root must be an absolute non-root directory');
  if (!isAbsolute(configPath)) throw new Error('Managed config path must be absolute');
  for (const path of [root, join(root, 'workspace'), join(root, 'gbrain')]) await privateDirectory(path);
  await privateDirectory(dirname(configPath));
  await noSymlinks(configPath);
  const temporaryConfig = `${configPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryConfig, nativeConfig(await readFile(new URL('./openclaw.json', import.meta.url)), choice), { flag: 'wx', mode: 0o600 });
    await rename(temporaryConfig, configPath);
  } finally { await rm(temporaryConfig, { force: true }); }
  for (const name of await readdir(templates)) await seed(join(root, 'workspace', name), await readFile(new URL(name, templates)), SHIPPED[name]);
  await seed(join(root, 'workspace', 'MEMORY.md'), '');
  console.log(JSON.stringify({ root, config: configPath, workspace: join(root, 'workspace'), memory: join(root, 'gbrain') }));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
