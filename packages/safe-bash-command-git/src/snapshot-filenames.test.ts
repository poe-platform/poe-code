import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { createGitCommand } from './index.js';
import { runner } from '../tests/support.js';

for (const names of [['\uFEFFname'], ['name', '\uFEFFname', 'café', 'literal\\name']]) {
  for (const bounded of [false, true]) {
    test(`Git snapshots exact UTF-8 filenames (${names.length} files, bounded=${bounded})`, async (t) => {
      const fs = createMemoryFuseFileSystem();
      await mkdirFusePath(fs, '/repo/.git', { recursive: true });
      await writeFuseFile(fs, '/repo/.git/HEAD', new TextEncoder().encode('ref: refs/heads/main\n'));
      await writeFuseFile(fs, '/repo/.git/config', new TextEncoder().encode('[core]\nrepositoryformatversion = 0\n'));
      for (const [index, name] of names.entries()) {
        await writeFuseFile(fs, `/repo/${name}`, Uint8Array.of(index + 1));
      }
      // The in-memory filesystem exposes the same byte-valued names as FUSE.
      let entries: { path: string; kind: string; data: string }[] = [];
      t.mock.method(WebAssembly, 'Instance', function () {
        const buffer = new ArrayBuffer(65536);
        let outputLength = 0;
        return { exports: {
          memory: { buffer },
          git_alloc: () => 0,
          git_execute(ptr: number, length: number) {
            entries = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, ptr, length))).entries;
            const output = new TextEncoder().encode(JSON.stringify({
              exitCode: 0, stdout: '', stderr: '', entries: null,
            }));
            new Uint8Array(buffer, 0, output.length).set(output);
            outputLength = output.length;
            return 0;
          },
          git_output_len: () => outputLength,
          git_free() {},
        } };
      });
      const run = runner(fs, createGitCommand({
        wasmModule: {},
        ...(bounded ? { limits: { maxEntries: 16, maxBytes: 4096, maxDepth: 4 } } : {}),
      }));
      assert.deepEqual(await run(['status']), { exitCode: 0, stdout: '', stderr: '' });
      assert.deepEqual(
        entries.filter(entry => entry.kind === 'file' && !entry.path.startsWith('/repo/.git/'))
          .map(({ path, kind, data }) => ({ path, kind, data }))
          .sort((a, b) => a.path.localeCompare(b.path)),
        names.map((name, index) => ({ path: `/repo/${name}`, kind: 'file',
          data: (index + 1).toString(16).padStart(2, '0') }))
          .sort((a, b) => a.path.localeCompare(b.path)),
      );
    });
  }
}
