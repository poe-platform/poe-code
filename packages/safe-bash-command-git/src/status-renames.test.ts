import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('porcelain reports exact staged renames and subsequent worktree edits', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo');
    const run = runner(fs);
    await writeFuseFile(fs, '/repo/alpha.txt', new TextEncoder().encode('base\n'));
    for (const args of [['init', '-b', 'main'], ['add', '.'], ['commit', '-m', 'base'], ['mv', 'alpha.txt', 'renamed.txt']]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    // Recorded native Git porcelain-v1 output; tests use only the virtual filesystem.
    let result = await run(['status', '--porcelain']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'R  alpha.txt -> renamed.txt\n');
    assert.equal(result.stderr, '');

    await writeFuseFile(fs, '/repo/renamed.txt', new TextEncoder().encode('unrelated\n'));
    result = await run(['status', '--porcelain']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'RM alpha.txt -> renamed.txt\n');
    assert.equal(result.stderr, '');

    result = await run(['add', 'renamed.txt']);
    assert.equal(result.exitCode, 0, result.stderr);
    result = await run(['status', '--porcelain']);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, 'D  alpha.txt\nA  renamed.txt\n');
    assert.equal(result.stderr, '');
  } finally {
    await fs.destroy();
  }
});
