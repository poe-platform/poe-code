import assert from 'node:assert/strict';
import { test } from 'node:test';
import { crc32 } from 'node:zlib';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, symlinkFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import { runner } from '../tests/support.js';

test('archive ZIP keeps committed symlink types and relative targets through WASM', async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/links', { recursive: true });
  const run = runner(fs);
  const target = '../雪.txt';
  await writeFuseFile(fs, '/repo/雪.txt', new TextEncoder().encode('approved\n'));
  await symlinkFusePath(fs, target, '/repo/links/report');
  for (const args of [['init', '-b', 'main'], ['add', '.'], ['commit', '-m', 'release']]) {
    const result = await run(args);
    assert.equal(result.exitCode, 0, result.stderr);
  }
  assert.match((await run(['ls-tree', '-r', 'HEAD'])).stdout, /120000 blob [a-f0-9]+\tlinks\/report/);

  for (const format of [[], ['--format=zip']]) {
    const result = await run(['archive', ...format, '--prefix=release/', '-o', 'release.zip', 'HEAD', 'links/report']);
    assert.equal(result.exitCode, 0, result.stderr);
    const bytes = Buffer.from(await readFuseFile(fs, '/repo/release.zip'));
    const end = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    assert.ok(end >= 0);
    assert.equal(bytes.readUInt16LE(end + 10), 3);
    let directory = bytes.readUInt32LE(end + 16);
    for (const name of ['release/', 'release/links/']) {
      assert.equal((bytes.readUInt32LE(directory + 38) >>> 16) & 0o170000, 0o040000);
      const nameLength = bytes.readUInt16LE(directory + 28);
      assert.equal(bytes.subarray(directory + 46, directory + 46 + nameLength).toString(), name);
      directory += 46 + nameLength + bytes.readUInt16LE(directory + 30) + bytes.readUInt16LE(directory + 32);
    }
    assert.equal(bytes.readUInt32LE(directory), 0x02014b50);
    assert.equal((bytes.readUInt32LE(directory + 38) >>> 16) & 0o170000, 0o120000);
    assert.equal(bytes.readUInt32LE(directory + 16), crc32(Buffer.from(target)));
    const nameLength = bytes.readUInt16LE(directory + 28);
    assert.equal(bytes.subarray(directory + 46, directory + 46 + nameLength).toString(), 'release/links/report');
    const local = bytes.readUInt32LE(directory + 42);
    assert.equal(bytes.readUInt16LE(local + 8), 0, 'stored target bytes');
    const data = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    assert.deepEqual(bytes.subarray(data, data + bytes.readUInt32LE(directory + 24)), Buffer.from(target));
  }
});
