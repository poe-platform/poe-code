import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createOverlayFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('Git publishes repository changes through an overlay without mutating its lower layer', async () => {
  const lower = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, '/repo');
  const original = new TextEncoder().encode('original\n');
  await writeFuseFile(lower, '/repo/tracked', original);
  const upper = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const run = runner(fs);
  for (const args of [['init', '-b', 'main'], ['add', '.'], ['commit', '-m', 'initial']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  await writeFuseFile(fs, '/repo/tracked', new TextEncoder().encode('changed\n'));
  const diff = await run(['diff']);
  assert.equal(diff.exitCode, 0, diff.stderr);
  assert.ok(diff.stdout.includes('-original\n+changed\n'), diff.stdout);
  const reset = await run(['reset', '--hard']);
  assert.equal(reset.exitCode, 0, reset.stderr);
  assert.deepEqual(await readFuseFile(fs, '/repo/tracked'), original);
  const removed = await run(['rm', 'tracked']);
  assert.equal(removed.exitCode, 0, removed.stderr);
  await assert.rejects(statFusePath(fs, '/repo/tracked'));
  const status = await run(['status', '--porcelain']);
  assert.equal(status.exitCode, 0, status.stderr);
  assert.ok(status.stdout.includes('D  tracked'), status.stdout);
  const log = await run(['log', '-1', '--format=%s']);
  assert.equal(log.exitCode, 0, log.stderr);
  assert.equal(log.stdout.trim(), 'initial');
  assert.deepEqual(await readFuseFile(lower, '/repo/tracked'), original);
  await assert.rejects(statFusePath(lower, '/repo/.git'));
  assert.equal((await statFusePath(upper, '/repo/.git')).type, 'directory');
});
