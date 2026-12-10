import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import { readSqliteFile, writeSqliteFile } from './file-io.js';

test('SQLite native I/O preserves offsets beyond the JavaScript integer range', async () => {
  const fs = createMemoryFuseFileSystem();
  const created = await fs.create!(fs.root, new TextEncoder().encode('db'), { flag: 'wx', access: 'readwrite' });
  const start = 9007199254740997n, reads: bigint[] = [], writes: bigint[] = [];
  const native = { ...fs,
    async read(_ino: unknown, _fh: unknown, offset: bigint, size: number) { reads.push(offset); return new Uint8Array(Math.min(2, size)).fill(7); },
    async write(_ino: unknown, _fh: unknown, offset: bigint, bytes: Uint8Array) { writes.push(offset); bytes.fill(0); return Math.min(2, bytes.length); },
  };
  const file = { fs: native, ino: created.ino, fh: created.fh }, signal = new AbortController().signal;
  const output = new Uint8Array(5), source = new Uint8Array(5).fill(9);
  assert.equal(await readSqliteFile(file, output, start, signal), true);
  await writeSqliteFile(file, source, start, signal);
  assert.deepEqual(reads, [start, start + 2n, start + 4n]);
  assert.deepEqual(writes, reads);
  assert.deepEqual(output, new Uint8Array(5).fill(7));
  assert.deepEqual(source, new Uint8Array(5).fill(9));
  await fs.destroy();
});
