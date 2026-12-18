import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('published Git preserves a ref when update or deletion has a stale expected value', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      return result.stdout.trim();
    };
    await ok(['init']);
    await ok(['config', 'user.name', 'Test']);
    await ok(['config', 'user.email', 'test@example.invalid']);
    await ok(['commit', '--allow-empty', '-m', 'a']);
    const old = await ok(['rev-parse', 'HEAD']);
    await ok(['commit', '--allow-empty', '-m', 'b']);
    const next = await ok(['rev-parse', 'HEAD']);
    await ok(['update-ref', 'refs/heads/topic', old]);
    for (const args of [
      ['update-ref', 'refs/heads/topic', next, next],
      ['update-ref', '-d', 'refs/heads/topic', next]
    ]) {
      const result = await run(args);
      assert.equal(result.exitCode, 128, JSON.stringify(result));
      assert.equal(await ok(['rev-parse', 'refs/heads/topic']), old);
    }
    await ok(['update-ref', 'refs/heads/topic', next, old]);
    assert.equal(await ok(['rev-parse', 'refs/heads/topic']), next);
  } finally {
    await fs.destroy();
  }
});
