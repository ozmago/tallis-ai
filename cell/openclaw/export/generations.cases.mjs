import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readWholeDataGeneration } from './generations.mjs';

test('restored whole-data generations are read without creating a log or following links', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-generation-'));
  try {
    assert.equal(readWholeDataGeneration(root), null);
    await mkdir(join(root, 'forget'));
    const a = { kind: 'delete-all', ref: 'a'.repeat(32), at: '2026-11-04T10:00:00.000Z' };
    const b = { kind: 'close', ref: 'b'.repeat(32), at: '2026-11-04T11:00:00.000Z' };
    await writeFile(join(root, 'forget/log.jsonl'), JSON.stringify(a) + '\n');
    await writeFile(join(root, 'forget/after-restore.jsonl'), JSON.stringify(b) + '\n');
    assert.deepEqual(readWholeDataGeneration(root), { generation: b.ref, at: b.at, close: true });
    await rm(join(root, 'forget/after-restore.jsonl'));
    await symlink(join(root, 'forget/log.jsonl'), join(root, 'forget/after-restore.jsonl'));
    assert.throws(() => readWholeDataGeneration(root), /link|loop/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});
