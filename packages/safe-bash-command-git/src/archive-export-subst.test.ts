import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

function entries(bytes: Uint8Array, format: string): Map<string, Uint8Array> {
  const result = new Map<string, Uint8Array>();
  const text = new TextDecoder();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  if (format === 'zip') {
    while (view.getUint32(offset, true) === 0x04034b50) {
      assert.equal(view.getUint16(offset + 8, true), 0, 'stored ZIP entry');
      const size = view.getUint32(offset + 18, true);
      const nameLength = view.getUint16(offset + 26, true);
      const extraLength = view.getUint16(offset + 28, true);
      const name = text.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
      offset += 30 + nameLength + extraLength;
      if (!name.endsWith('/')) result.set(name, bytes.slice(offset, offset + size));
      offset += size;
    }
  } else {
    while (bytes[offset]) {
      const name = text.decode(bytes.subarray(offset, offset + 100)).split('\0')[0]!;
      const size = Number.parseInt(text.decode(bytes.subarray(offset + 124, offset + 136)), 8);
      if (bytes[offset + 156] === 0x30) {
        result.set(name, bytes.slice(offset + 512, offset + 512 + size));
      }
      offset += 512 + Math.ceil(size / 512) * 512;
    }
  }
  return result;
}

test('archive substitutes committed formats through WASM and preserves unmarked bytes', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo', { recursive: true });
  const run = runner(fs);
  const encode = (value: string) => new TextEncoder().encode(value);
  const content = new Uint8Array([0, 255, ...encode('revision=$Format:%H|%s$\n')]);
  assert.equal((await run(['init', '-b', 'main'])).exitCode, 0);
  await writeFuseFile(fs, '/repo/.gitattributes', encode('info.txt export-subst\n'));
  await writeFuseFile(fs, '/repo/info.txt', content);
  await writeFuseFile(fs, '/repo/plain.txt', content);
  for (const args of [['add', '.'], ['commit', '-m', 'release'], ['tag', '-a', 'release', '-m', 'release']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  const oid = (await run(['rev-parse', 'HEAD'])).stdout.trim();
  const expanded = new Uint8Array([0, 255, ...encode(`revision=${oid}|release\n`)]);
  await writeFuseFile(fs, '/repo/.gitattributes', encode('plain.txt export-subst\n'));
  await writeFuseFile(fs, '/repo/info.txt', encode('dirty\n'));
  assert.equal((await run(['add', '.'])).exitCode, 0);

  for (const format of ['tar', 'zip']) {
    for (const revision of ['HEAD', 'release', 'HEAD^{tree}']) {
      const result = await run(['archive', '--format', format, '--prefix=release/', '-o', '/archive', revision, 'info.txt', 'plain.txt']);
      assert.equal(result.exitCode, 0, result.stderr);
      const files = entries(await readFuseFile(fs, '/archive'), format);
      assert.equal(files.size, 2);
      assert.deepEqual(files.get('release/info.txt'), revision === 'HEAD^{tree}' ? content : expanded);
      assert.deepEqual(files.get('release/plain.txt'), content);
    }
  }
});
