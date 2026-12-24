import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, createMountFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { createGitCommand } from './index.js';
import { runner } from '../tests/support.js';

for (const mode of [0o444, 0o555, 0o600, 0o710]) {
  test(`hash-object preserves a read-only mounted input with mode ${mode.toString(8)}`, async () => {
    const backing = createMemoryFuseFileSystem();
    await mkdirFusePath(backing, '/repo');
    const bytes = new TextEncoder().encode('alpha\nbeta\ngamma\n');
    await writeFuseFile(backing, '/repo/a.txt', bytes, { mode });
    const original = await statFusePath(backing, '/repo/a.txt');
    const fs = createMountFuseFileSystem([{ path: '/', core: backing, readOnly: true }]);
    try {
      const result = await runner(fs)(['hash-object', 'a.txt']);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, '85c30401ce288f253613cb07ee32e62128089caa\n');
      assert.equal(result.stderr, '');
      const after = await statFusePath(backing, '/repo/a.txt');
      assert.deepEqual({ ...after, atimeNs: original.atimeNs }, original);
      assert.deepEqual(await readFuseFile(backing, '/repo/a.txt'), bytes);

      const missing = await runner(fs)(['hash-object', 'missing']);
      assert.equal(missing.exitCode, 128);
      assert.equal(missing.stdout, '');
      const limited = await runner(fs, createGitCommand({ limits: { maxBytes: 8 } }))(['hash-object', 'a.txt']);
      assert.equal(limited.exitCode, 128);
      assert.match(limited.stderr, /limit/);
      const write = await runner(fs)(['init']);
      assert.equal(write.exitCode, 128);
      assert.match(write.stderr, /EROFS/);
      await assert.rejects(statFusePath(backing, '/repo/.git'));
    } finally {
      await fs.destroy();
      await backing.destroy();
    }
  });
}
