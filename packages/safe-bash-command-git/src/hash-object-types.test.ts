import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git engine hashes and stores an empty tree with its requested type', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const tree = await run(['hash-object', '--stdin', '-t', 'tree']);
    assert.equal(tree.exitCode, 0, tree.stderr);
    assert.equal(tree.stdout, '4b825dc642cb6eb9a060e54bf8d69288fbee4904\n');
    assert.equal((await run(['hash-object', '--stdin'])).stdout, 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391\n');
    assert.equal((await run(['init'])).exitCode, 0);
    const stored = await run(['hash-object', '-w', '-t', 'tree', '--stdin']);
    assert.equal(stored.exitCode, 0, stored.stderr);
    assert.equal(stored.stdout, tree.stdout);
    assert.equal((await run(['cat-file', '-t', stored.stdout.trim()])).stdout, 'tree\n');
    assert.notEqual((await run(['hash-object', '-w', '-t', 'commit', '--stdin'])).exitCode, 0);
  } finally {
    await fs.destroy();
  }
});
