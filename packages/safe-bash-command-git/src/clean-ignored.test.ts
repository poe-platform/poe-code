import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MemoryFileSystem } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const [flag, invoiceRemains, cacheRemains] of [
  ['-fX', true, false],
  ['-f', false, true],
  ['-fx', false, false],
] as const) {
  test(`clean ${flag} selects the correct untracked files through WASM`, async () => {
    const fs = new MemoryFileSystem();
    await fs.mkdir('/repo');
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    await fs.writeFile('/repo/.gitignore', new TextEncoder().encode('*.cache\n'));
    assert.equal((await run(['add', '.gitignore'])).exitCode, 0);
    await fs.writeFile('/repo/invoice.txt', new TextEncoder().encode('pending\n'));
    await fs.writeFile('/repo/build.cache', new TextEncoder().encode('cached\n'));

    const result = await run(['clean', flag]);
    assert.equal(result.exitCode, 0, result.stderr);
    const remaining = await fs.readdir('/repo');
    assert.equal(remaining.some(entry => entry.name === 'invoice.txt'), invoiceRemains);
    assert.equal(remaining.some(entry => entry.name === 'build.cache'), cacheRemains);
    assert.ok(remaining.some(entry => entry.name === '.gitignore'));
  });
}

test('clean -fdX preserves ordinary children while removing ignored directories through WASM', async () => {
  const fs = new MemoryFileSystem();
  await fs.mkdir('/repo');
  const run = runner(fs);
  assert.equal((await run(['init'])).exitCode, 0);
  await fs.writeFile('/repo/.gitignore', new TextEncoder().encode('*.cache\nbuild/\n'));
  assert.equal((await run(['add', '.gitignore'])).exitCode, 0);
  for (const directory of ['mixed', 'build']) await fs.mkdir(`/repo/${directory}`);
  for (const path of ['mixed/invoice.txt', 'mixed/build.cache', 'build/data.txt']) {
    await fs.writeFile(`/repo/${path}`, new TextEncoder().encode('data\n'));
  }
  const result = await run(['clean', '-fdX']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(await fs.readdir('/repo/mixed'), [{ name: 'invoice.txt', type: 'file' }]);
  assert.ok(!(await fs.readdir('/repo')).some(entry => entry.name === 'build'));
});
