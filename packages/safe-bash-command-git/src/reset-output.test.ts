import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const quiet of [undefined, '-q', '--quiet']) {
  test(`hard reset reports its destination unless quiet (${quiet ?? 'default'})`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await mkdirFusePath(fs, '/repo', { recursive: true });
      const run = runner(fs);
      await writeFuseFile(fs, '/repo/file', new TextEncoder().encode('initial\n'));
      for (const args of [['init', '-b', 'main'], ['add', 'file'], ['commit', '-m', 'initial']]) {
        const result = await run(args);
        assert.equal(result.exitCode, 0, result.stderr);
      }
      const head = (await run(['rev-parse', 'HEAD'])).stdout.trim();
      await writeFuseFile(fs, '/repo/file', new TextEncoder().encode('staged\n'));
      assert.equal((await run(['add', 'file'])).exitCode, 0);
      await writeFuseFile(fs, '/repo/file', new TextEncoder().encode('unstaged\n'));
      const result = await run(['reset', '--hard', ...(quiet ? [quiet] : []), 'HEAD']);
      assert.equal(result.exitCode, 0, result.stderr);
      // Recorded Git 2.56.1 output, substituting this in-memory commit's ID.
      assert.equal(result.stdout, quiet ? '' : `HEAD is now at ${head.slice(0, 7)} initial\n`);
      assert.equal(result.stderr, '');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'initial\n');
      assert.equal((await run(['status', '--porcelain'])).stdout, '');
      assert.equal((await run(['rev-parse', 'HEAD'])).stdout.trim(), head);
    } finally {
      await fs.destroy();
    }
  });
}
