import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git removes a clean linked worktree and preserves a dirty one', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    for (const args of [['init', '-b', 'main'], ['config', 'user.name', 'Test'], ['config', 'user.email', 'test@example.invalid']]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    await writeFuseFile(fs, '/repo/file', new TextEncoder().encode('base\n'));
    for (const args of [['add', '.'], ['commit', '-m', 'base'], ['worktree', 'add', '/wt']]) {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
    }
    await writeFuseFile(fs, '/wt/file', new TextEncoder().encode('dirty\n'));
    const refused = await run(['worktree', 'remove', '/wt']);
    assert.notEqual(refused.exitCode, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/wt/file')), 'dirty\n');
    assert.equal((await statFusePath(fs, '/repo/.git/worktrees/wt')).type, 'directory');
    await writeFuseFile(fs, '/wt/file', new TextEncoder().encode('base\n'));
    const removed = await run(['worktree', 'remove', '/wt']);
    assert.equal(removed.exitCode, 0, removed.stderr);
    await assert.rejects(statFusePath(fs, '/wt'), { code: 'ENOENT' });
    await assert.rejects(statFusePath(fs, '/repo/.git/worktrees/wt'), { code: 'ENOENT' });
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'base\n');
    const listed = await run(['worktree', 'list']);
    assert.equal(listed.exitCode, 0, listed.stderr);
    assert.ok(!listed.stdout.includes('/wt'), listed.stdout);
  } finally {
    await fs.destroy();
  }
});
