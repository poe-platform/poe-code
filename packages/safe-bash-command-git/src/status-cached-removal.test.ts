import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('cached removal reports staged deletion and retained file separately through WASM', async () => {
  for (const contents of ['base\n', 'edited\n']) {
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
      await ok(['init', '-b', 'main']);
      await writeFuseFile(fs, '/repo/alpha.txt', new TextEncoder().encode('base\n'));
      await writeFuseFile(fs, '/repo/keep.txt', new TextEncoder().encode('keep\n'));
      await ok(['add', '.']);
      await ok(['commit', '-m', 'initial']);
      await ok(['rm', '--cached', 'alpha.txt']);
      await writeFuseFile(fs, '/repo/alpha.txt', new TextEncoder().encode(contents));
      // Recorded Git 2.56.1 output, without running host Git.
      for (const option of ['--porcelain', '--porcelain=v1', '--short']) {
        assert.equal(await ok(['status', option]), 'D  alpha.txt\n?? alpha.txt\n');
        assert.equal(await ok(['status', option, '--untracked-files=no']), 'D  alpha.txt\n');
      }
      assert.equal(await ok(['ls-files']), 'keep.txt\n');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/alpha.txt')), contents);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/keep.txt')), 'keep\n');
    } finally {
      await fs.destroy();
    }
  }
});
