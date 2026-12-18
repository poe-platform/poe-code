import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, readlinkFusePath, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { createGitCommand } from './index.js';
import { runner } from '../tests/support.js';

for (const changed of [false, true]) {
  test(`Git publishes exact UTF-8 targets for ${changed ? 'changed' : 'new'} symlinks`, async (t) => {
    const fs = createMemoryFuseFileSystem();
    const encoder = new TextEncoder();
    const targets = ['target', '\uFEFFtarget', 'café-日本'];
    await mkdirFusePath(fs, '/repo/.git', { recursive: true });
    await writeFuseFile(fs, '/repo/.git/HEAD', encoder.encode('ref: refs/heads/main\n'));
    await writeFuseFile(fs, '/repo/.git/config', encoder.encode('[core]\nrepositoryformatversion = 0\n'));
    for (const [index, target] of targets.entries()) {
      await writeFuseFile(fs, `/repo/${target}`, Uint8Array.of(index + 1));
      if (changed) await symlinkFusePath(fs, 'previous-target', `/repo/link-${index}`);
    }
    t.mock.method(WebAssembly, 'Instance', function () {
      const buffer = new ArrayBuffer(65536);
      let outputLength = 0;
      return { exports: {
        memory: { buffer },
        git_alloc: () => 0,
        git_execute(ptr: number, length: number) {
          const input = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, ptr, length)));
          const entries = input.entries.filter((entry: { path: string }) => !entry.path.startsWith('/repo/link-'));
          for (const [index, target] of targets.entries()) {
            entries.push({ path: `/repo/link-${index}`, kind: 'symlink', mode: 0o777,
              data: Array.from(encoder.encode(target), byte => byte.toString(16).padStart(2, '0')).join('') });
          }
          const output = encoder.encode(JSON.stringify({ exitCode: 0, stdout: '', stderr: '', entries }));
          new Uint8Array(buffer, 0, output.length).set(output);
          outputLength = output.length;
          return 0;
        },
        git_output_len: () => outputLength,
        git_free() {},
      } };
    });
    const run = runner(fs, createGitCommand({
      wasmModule: {}, limits: { maxEntries: 16, maxBytes: 4096, maxDepth: 4 },
    }));
    assert.deepEqual(await run(['checkout', 'topic']), { exitCode: 0, stdout: '', stderr: '' });
    for (const [index, target] of targets.entries()) {
      assert.deepEqual(encoder.encode(await readlinkFusePath(fs, `/repo/link-${index}`)), encoder.encode(target));
      assert.deepEqual(await readFuseFile(fs, `/repo/link-${index}`), Uint8Array.of(index + 1));
    }
  });
}
