import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

for (const flag of ['-q', '--quiet']) {
  test(`stash push ${flag} is silent and preserves the saved edit`, async () => {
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
      const write = (text: string) => writeFuseFile(fs, '/repo/file', new TextEncoder().encode(text));
      await ok(['init', '-b', 'main']);
      await write('base\n');
      await ok(['add', 'file']);
      await ok(['commit', '-m', 'base']);
      await write('saved\n');
      // Recorded native Git 2.56.1: successful quiet push emits no output.
      assert.equal(await ok(['stash', 'push', flag, '-m', 'save']), '');
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'base\n');
      assert.equal(await ok(['status', '--porcelain']), '');
      assert.equal(await ok(['show', 'refs/stash:file']), 'saved\n');
      assert.equal(await ok(['stash', 'list', '--format=%H']), await ok(['rev-parse', 'refs/stash']));
      await ok(['stash', 'pop']);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/repo/file')), 'saved\n');
    } finally {
      await fs.destroy();
    }
  });
}
