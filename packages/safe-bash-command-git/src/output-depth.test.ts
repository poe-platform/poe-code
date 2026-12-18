import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { createGitCommand } from './index.js';
import { runner } from '../tests/support.js';

for (const maxDepth of [1, 2, Infinity]) {
  test(`output directory depth is checked before publication (maxDepth=${maxDepth})`, async (t) => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, '/repo');
    await writeFuseFile(fs, '/repo/keep', Uint8Array.of(1));
    const mutations = ['mkdir', 'rmdir', 'unlink', 'create', 'write', 'setattr', 'symlink'] as const;
    const callbacks = mutations.map(name => t.mock.method(fs, name));
    t.mock.method(WebAssembly, 'Instance', function () {
      const buffer = new ArrayBuffer(65536);
      let outputLength = 0;
      return { exports: {
        memory: { buffer },
        git_alloc: () => 0,
        git_execute() {
          const output = new TextEncoder().encode(JSON.stringify({
            exitCode: 0, stdout: '', stderr: '', entries: [
              { path: '/repo', kind: 'directory', mode: 0o755, data: '' },
              { path: '/repo/deep', kind: 'directory', mode: 0o755, data: '' },
              // Files inside the boundary directory do not add traversal depth.
              { path: '/repo/deep/file', kind: 'file', mode: 0o644, data: '02' },
            ],
          }));
          new Uint8Array(buffer, 0, output.length).set(output);
          outputLength = output.length;
          return 0;
        },
        git_output_len: () => outputLength,
        git_free() {},
      } };
    });
    const result = await runner(fs, createGitCommand({ wasmModule: {}, limits: { maxDepth } }))(['init']);
    if (maxDepth === 1) {
      assert.equal(result.exitCode, 128, result.stderr);
      assert.equal(result.stderr, 'fatal: Git output filesystem depth limit exceeded\n');
      for (const callback of callbacks) assert.equal(callback.mock.callCount(), 0);
      assert.deepEqual(await readFuseFile(fs, '/repo/keep'), Uint8Array.of(1));
      await assert.rejects(statFusePath(fs, '/repo/deep'));
    } else {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.deepEqual(await readFuseFile(fs, '/repo/deep/file'), Uint8Array.of(2));
      if (maxDepth === 2) await assert.rejects(statFusePath(fs, '/repo/keep'));
    }
  });
}

test('real Git init rejects output beyond the depth budget without publishing', async (t) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo');
  const mkdir = t.mock.method(fs, 'mkdir');
  const result = await runner(fs, createGitCommand({ limits: { maxDepth: 1 } }))(['init']);
  assert.equal(result.exitCode, 128, result.stderr);
  assert.equal(result.stderr, 'fatal: Git output filesystem depth limit exceeded\n');
  assert.equal(mkdir.mock.callCount(), 0);
  await assert.rejects(statFusePath(fs, '/repo/.git'));
  const unbounded = await runner(fs)(['init']);
  assert.equal(unbounded.exitCode, 0, unbounded.stderr);
  assert.equal((await statFusePath(fs, '/repo/.git')).type, 'directory');
});
