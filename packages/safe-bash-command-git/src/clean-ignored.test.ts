import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const [flag, invoiceRemains, cacheRemains] of [
  ['-fX', true, false],
  ['-f', false, true],
  ['-fx', false, false],
] as const) {
  test(`clean ${flag} selects the correct untracked files through WASM`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo');
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    await writeFuseFile(fs, '/repo/.gitignore', new TextEncoder().encode('*.cache\n'));
    assert.equal((await run(['add', '.gitignore'])).exitCode, 0);
    await writeFuseFile(fs, '/repo/invoice.txt', new TextEncoder().encode('pending\n'));
    await writeFuseFile(fs, '/repo/build.cache', new TextEncoder().encode('cached\n'));

    const result = await run(['clean', flag]);
    assert.equal(result.exitCode, 0, result.stderr);
    const remaining = await readFuseDirectory(fs, '/repo');
    assert.equal(remaining.some(entry => new TextDecoder().decode(entry.name) === 'invoice.txt'), invoiceRemains);
    assert.equal(remaining.some(entry => new TextDecoder().decode(entry.name) === 'build.cache'), cacheRemains);
    assert.ok(remaining.some(entry => new TextDecoder().decode(entry.name) === '.gitignore'));
  });
}

test('clean -fdX preserves ordinary children while removing ignored directories through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  const run = runner(fs);
  assert.equal((await run(['init'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/.gitignore', new TextEncoder().encode('*.cache\nbuild/\n'));
  assert.equal((await run(['add', '.gitignore'])).exitCode, 0);
  for (const directory of ['mixed', 'build']) await mkdirFusePath(fs, `/repo/${directory}`);
  for (const path of ['mixed/invoice.txt', 'mixed/build.cache', 'build/data.txt']) {
    await writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode('data\n'));
  }
  const result = await run(['clean', '-fdX']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual((await readFuseDirectory(fs, '/repo/mixed')).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: 'invoice.txt', type: 'file' }]);
  assert.ok(!(await readFuseDirectory(fs, '/repo')).some(entry => new TextDecoder().decode(entry.name) === 'build'));
});
