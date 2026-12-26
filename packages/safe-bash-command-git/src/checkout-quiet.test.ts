import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const flag of ['-q', '--quiet']) {
  test(`checkout ${flag} suppresses success output while preserving branch and file effects`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      const ok = async (args: string[]) => {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
        return result;
      };
      const write = (text: string) => writeFuseFile(fs, '/repo/file', new TextEncoder().encode(text));
      await ok(['init', '-b', 'main']);
      await write('main\n');
      await ok(['add', 'file']);
      await ok(['commit', '-m', 'base']);
      // Recorded native Git 2.56.1 expectations for successful quiet checkout.
      const created = await ok(['checkout', flag, '-b', 'feature']);
      assert.equal(created.stdout, '');
      assert.equal(created.stderr, '');
      assert.equal((await ok(['branch', '--show-current'])).stdout, 'feature\n');
      await write('feature\n');
      await ok(['commit', '-am', 'feature']);
      const switched = await ok(['checkout', flag, 'main']);
      assert.equal(switched.stdout, '');
      assert.equal(switched.stderr, '');
      assert.equal((await ok(['branch', '--show-current'])).stdout, 'main\n');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'main\n');
      const failed = await run(['checkout', flag, '-b', 'main']);
      assert.equal(failed.exitCode, 128);
      assert.equal(failed.stdout, '');
      assert.equal(failed.stderr, "fatal: branch 'main' already exists\n");
    } finally {
      await fs.destroy();
    }
  });
}
