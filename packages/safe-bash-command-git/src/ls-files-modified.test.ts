import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, removeFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('ls-files --modified compares the worktree with the index through WASM', async () => {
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
    const write = (name: string, contents: string) =>
      writeFuseFile(fs, `/repo/${name}`, new TextEncoder().encode(contents));
    await ok(['init', '-b', 'main']);
    for (const name of ['staged.txt', 'restored.txt', 'unstaged.txt', 'deleted.txt']) {
      await write(name, 'base\n');
    }
    await ok(['add', '.']);
    await ok(['commit', '-m', 'initial']);
    await write('staged.txt', 'staged\n');
    await write('restored.txt', 'staged\n');
    await write('new.txt', 'new\n');
    await ok(['add', 'staged.txt', 'restored.txt', 'new.txt']);
    await write('unstaged.txt', 'changed\n');
    await write('restored.txt', 'base\n');
    await removeFusePath(fs, '/repo/deleted.txt');

    // Recorded Git 2.56.1 outputs; the selected published engine runs these queries.
    assert.equal(await ok(['ls-files', '-d']), 'deleted.txt\n');
    assert.equal(await ok(['diff', '--name-only']), 'deleted.txt\nrestored.txt\nunstaged.txt\n');
    assert.equal(await ok(['diff', '--cached', '--name-only']), 'new.txt\nrestored.txt\nstaged.txt\n');
    for (const option of ['-m', '--modified']) {
      assert.equal(await ok(['ls-files', option]), 'deleted.txt\nrestored.txt\nunstaged.txt\n');
      assert.equal(await ok(['ls-files', option, '-z']), 'deleted.txt\0restored.txt\0unstaged.txt\0');
      for (const name of ['deleted.txt', 'restored.txt', 'unstaged.txt', 'staged.txt', 'new.txt']) {
        const changed = ['deleted.txt', 'restored.txt', 'unstaged.txt'].includes(name);
        assert.equal(await ok(['ls-files', option, '--', name]), changed ? `${name}\n` : '');
        assert.equal(await ok(['ls-files', option, '-z', '--', name]), changed ? `${name}\0` : '');
      }
    }
  } finally {
    await fs.destroy();
  }
});
