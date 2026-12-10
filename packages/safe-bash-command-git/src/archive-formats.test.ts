import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('archive writes ZIP files for an explicit format or output extension through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/report', new TextEncoder().encode('approved\n'));
  await writeFuseFile(fs, '/repo/forecast', new TextEncoder().encode('draft\n'));
  assert.equal((await run(['add', '-A'])).exitCode, 0);
  assert.equal((await run(['commit', '-m', 'release'])).exitCode, 0);

  for (const args of [
    ['--format=zip', '-o', 'release.zip'],
    ['--format', 'zip', '--output=release.zip'],
    ['--output', 'release.zip'],
  ]) {
    const result = await run(['archive', ...args, 'HEAD']);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = await readFuseFile(fs, '/repo/release.zip');
    assert.deepEqual(bytes.subarray(0, 4), new Uint8Array([80, 75, 3, 4]));
    assert.deepEqual(bytes.subarray(-22, -18), new Uint8Array([80, 75, 5, 6]));
  }

  const result = await run(['archive', '--format=tar', '-o', 'release.zip', 'HEAD']);
  assert.equal(result.exitCode, 0, result.stderr);
  const bytes = await readFuseFile(fs, '/repo/release.zip');
  assert.equal(new TextDecoder().decode(bytes.subarray(257, 262)), 'ustar');
});
