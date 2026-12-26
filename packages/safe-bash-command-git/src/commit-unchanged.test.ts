import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

// Recorded Git 2.56.1 results: even -q reports a clean worktree on stdout.
for (const args of [
  ['commit', '-m', 'second'],
  ['commit', '-qm', 'second'],
  ['commit', '-qam', 'second'],
  ['commit', '-q', '--only', '-m', 'second', '--', 'a'],
]) {
  test(`unchanged ${args.join(' ')} preserves HEAD, index and file bytes`, async () => {
    const fs = createMemoryFuseFileSystem();
    const run = runner(fs);
    assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
    const contents = new TextEncoder().encode('initial\n');
    await writeFuseFile(fs, '/repo/a', contents);
    assert.equal((await run(['add', 'a'])).exitCode, 0);
    assert.equal((await run(['commit', '-qm', 'initial'])).exitCode, 0);
    const head = await run(['rev-parse', 'HEAD']);
    const index = await readFuseFile(fs, '/repo/.git/index');

    const result = await run(args);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, 'On branch main\nnothing to commit, working tree clean\n');
    assert.equal(result.stderr, '');
    assert.deepEqual(await run(['rev-parse', 'HEAD']), head);
    assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
    assert.deepEqual(await readFuseFile(fs, '/repo/a'), contents);
    assert.equal((await run(['log', '-1', '--format=%s'])).stdout, 'initial\n');
  });
}
