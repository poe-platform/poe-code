import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('archive commit metadata survives WASM, prefixes, path selection, and tags', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/dir', { recursive: true });
  const run = runner(fs);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/dir/report', new TextEncoder().encode('approved\n'));
  for (const args of [['add', '.'], ['commit', '-m', 'release'], ['tag', '-a', 'release', '-m', 'release']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const head = (await run(['rev-parse', 'HEAD'])).stdout.trim();
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  // Recorded Git behavior: tar's global PAX comment and ZIP's archive comment
  // contain the full commit ID; resolving a tree explicitly omits both.
  for (const revision of ['HEAD', 'release', 'HEAD:dir', 'HEAD^{tree}']) {
    const isCommit = revision === 'HEAD' || revision === 'release';
    for (const format of ['tar', 'zip']) {
      for (const paths of [[], [isCommit ? 'dir/report' : 'report']]) {
        if (revision === 'HEAD^{tree}' && paths.length) continue;
        const result = await run(['archive', '--prefix=release/', '-o', `release.${format}`, revision, ...paths]);
        assert.equal(result.exitCode, 0, result.stderr);
        const bytes = await readFuseFile(fs, `/repo/release.${format}`);
        if (format === 'tar') {
          if (isCommit) {
            assert.equal(text(bytes.subarray(0, 17)), 'pax_global_header');
            assert.equal(bytes[156], 'g'.charCodeAt(0));
            assert.equal(text(bytes.subarray(512, 564)), `52 comment=${head}\n`);
          } else {
            assert.equal(text(bytes.subarray(0, 8)), 'release/');
            assert.equal(bytes[156], '5'.charCodeAt(0));
          }
        } else {
          const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
          const commentLength = isCommit ? 40 : 0;
          const end = bytes.length - 22 - commentLength;
          assert.equal(view.getUint32(end, true), 0x06054b50);
          assert.equal(view.getUint16(end + 20, true), commentLength);
          assert.equal(text(bytes.subarray(end + 22)), isCommit ? head : '');
        }
      }
    }
  }
});
