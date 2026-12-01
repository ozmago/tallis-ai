import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, link, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { emptyNativeTree, inventoryArtifact } from './maintenance-files.mjs';

async function fixture(fn) {
  const root = await mkdtemp(join(tmpdir(), 'native-maintenance-files-'));
  await mkdir(join(root, 'native'));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true }); }
}
test('native wipe unlinks child links without reading or changing their outside destinations', () => fixture(async (root) => {
  await mkdir(join(root, 'outside')); await writeFile(join(root, 'outside/keep'), 'unchanged');
  await symlink(join(root, 'outside'), join(root, 'native/link'));
  await link(join(root, 'outside/keep'), join(root, 'native/hardlink'));
  await mkdir(join(root, 'native/nested')); await writeFile(join(root, 'native/nested/secret'), 'gone');
  await emptyNativeTree(join(root, 'native'));
  assert.deepEqual(await readdir(join(root, 'native')), []);
  assert.equal(await readFile(join(root, 'outside/keep'), 'utf8'), 'unchanged');
  await symlink(join(root, 'outside'), join(root, 'bad-root'));
  await assert.rejects(emptyNativeTree(join(root, 'bad-root')), /link/i);
}));

test('artifact inventory binds exact file content and refuses links and aggregate overflow', () => fixture(async (root) => {
  const path = join(root, 'native');
  await writeFile(join(path, 'answer.txt'), 'first');
  const first = await inventoryArtifact(path);
  await writeFile(join(path, 'answer.txt'), 'second');
  const second = await inventoryArtifact(path);
  assert.notEqual(first.sha256, second.sha256);
  assert.equal(second.bytes, 6);
  await assert.rejects(inventoryArtifact(path, { maxBytes: 5 }), /limit/);
  await symlink(join(path, 'answer.txt'), join(path, 'copy'));
  await assert.rejects(inventoryArtifact(path), /link|regular/);
}));
