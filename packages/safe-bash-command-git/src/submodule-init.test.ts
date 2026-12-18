import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, statFusePath } from '@poe-code/safe-fs/core';
import { createGitCommand } from './index.js';
import { runner } from '../tests/support.js';

test('published Git initializes the recorded submodule URL without checkout or transport', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs, createGitCommand({ http: async () => {
      assert.fail('submodule init must not fetch');
    } }));
    assert.equal((await run(['init'])).exitCode, 0);
    const tree = await run(['mktree', `160000 commit ${'1'.repeat(40)}\tlib`]);
    assert.equal(tree.exitCode, 0, tree.stderr);
    const index = await run(['read-tree', tree.stdout.trim()]);
    assert.equal(index.exitCode, 0, index.stderr);
    await writeFuseFile(fs, '/repo/.gitmodules', new TextEncoder().encode(
      '[submodule "library"]\npath = lib\nurl = /vendor/lib\n'
    ));
    const initialized = await run(['submodule', 'init', 'lib']);
    assert.equal(initialized.exitCode, 0, initialized.stderr);
    const url = await run(['config', '--get', 'submodule.library.url']);
    assert.equal(url.exitCode, 0, url.stderr);
    assert.equal(url.stdout, '/vendor/lib\n');
    await assert.rejects(statFusePath(fs, '/repo/lib'), { code: 'ENOENT' });
  } finally {
    await fs.destroy();
  }
});
