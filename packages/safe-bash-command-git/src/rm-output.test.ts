import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const quiet of [undefined, '-q', '--quiet']) {
  test(`rm reports removal unless quiet (${quiet ?? 'default'})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      await writeFuseFile(fs, '/repo/alpha.txt', new TextEncoder().encode('alpha\n'));
      for (const args of [['init', '-b', 'main'], ['add', 'alpha.txt'], ['commit', '-m', 'base']]) {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
      }
      const result = await run(['rm', ...(quiet ? [quiet] : []), 'alpha.txt']);
      assert.equal(result.exitCode, 0, result.stderr);
      // Recorded native Git output, without invoking a host Git process.
      assert.equal(result.stdout, quiet ? '' : "rm 'alpha.txt'\n");
      assert.equal(result.stderr, '');
      assert.equal((await run(['ls-files'])).stdout, '');
      assert.equal((await run(['status', '--porcelain'])).stdout, 'D  alpha.txt\n');
    } finally {
      await fs.destroy();
    }
  });
}
