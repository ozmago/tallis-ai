import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateSigningKey, loadSigningKey } from '../../packages/browser/src/request-signing.ts';
import { stageSigningKey } from '../signing-key.mjs';

test('stage signing key privately, preserving operator identity and refusing overwrites', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cell-signing-'));
  try {
    const source = join(dir, 'mounted.pem');
    const target = join(dir, 'runtime.pem');
    generateSigningKey(source);
    stageSigningKey(source, target);
    assert.equal(statSync(target).mode & 0o777, 0o600);
    assert.equal(loadSigningKey(source).keyid, loadSigningKey(target).keyid);
    assert.throws(() => stageSigningKey(source, target));
    assert.throws(() => stageSigningKey(source, join(process.cwd(), '.state', 'must-not-stage.pem')));
    const before = readFileSync(target, 'utf8');
    assert.throws(() => stageSigningKey(join(dir, 'missing.pem'), target));
    assert.equal(readFileSync(target, 'utf8'), before);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
