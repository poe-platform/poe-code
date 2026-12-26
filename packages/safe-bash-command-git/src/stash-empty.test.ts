import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('empty stash push succeeds and preserves the index, existing stash, and untracked files', async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await mkdirFusePath(fs, '/repo', { recursive: true });
    const run = runner(fs);
    const ok = async (args: string[]) => {
      const result = await run(args);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, '');
      return result.stdout;
    };
    const write = (path: string, text: string) => writeFuseFile(fs, `/repo/${path}`, new TextEncoder().encode(text));
    await ok(['init', '-b', 'main']);
    await write('file', 'base\n');
    await ok(['add', 'file']);
    await ok(['commit', '-m', 'base']);
    const index = await readFuseFile(fs, '/repo/.git/index');
    for (const args of [['stash', 'push'], ['stash', 'push', '-q'], ['stash', 'push', '--quiet']]) {
      // Recorded native Git 2.56.1: exit 0, empty stderr, notice only outside quiet mode.
      assert.equal(await ok(args), args.length === 2 ? 'No local changes to save\n' : '');
    }
    assert.equal(await ok(['stash', 'list']), '');
    assert.deepEqual(await readFuseFile(fs, '/repo/.git/index'), index);
    await write('file', 'saved\n');
    await ok(['stash', 'push', '-q']);
    const stash = await ok(['stash', 'list', '--format=%H']);
    await write('untracked', 'keep\n');
    assert.equal(await ok(['stash', 'push', '--quiet']), '');
    assert.equal(await ok(['stash', 'push']), 'No local changes to save\n');
    assert.equal(await ok(['stash', 'list', '--format=%H']), stash);
    assert.equal(await ok(['show', 'refs/stash:file']), 'saved\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'base\n');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/untracked')), 'keep\n');
    assert.equal(await ok(['stash', 'push', '-q', '-u']), '');
    assert.equal(await ok(['show', 'refs/stash:untracked']), 'keep\n');
  } finally {
    await fs.destroy();
  }
});
