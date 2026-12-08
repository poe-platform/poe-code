import assert from 'node:assert/strict';
import test from 'node:test';
import {MemoryFileSystem, readFuseFile, writeFuseFile} from '@poe-code/safe-fs/core';
import {acquireSqliteSources} from './sqlite-sources.js';

const signal = new AbortController().signal;
test('native SQLite source set retains bytes and guards absent recovery files', async () => {
  const fs = new MemoryFileSystem().fuse!;
  await writeFuseFile(fs, '/db', new Uint8Array([1,2,3]));
  const sources = await acquireSqliteSources(fs, '/db', signal);
  try {
    assert.equal(sources.database!.stat.size, 3n);
    assert.deepEqual(await sources.database!.file.read(1n, 2), new Uint8Array([2,3]));
    await writeFuseFile(fs, '/db-wal', new Uint8Array([4]));
    await assert.rejects(sources.database!.file.read(0n, 1), {code:'EAGAIN'});
  } finally { await sources.close(); }
  await assert.rejects(sources.database!.file.read(0n, 1), {code:'EBADF'});
});

test('native SQLite source guards cover aliases and final inode changes', async () => {
  const memory = new MemoryFileSystem(), fs = memory.fuse!;
  await memory.mkdir('/real'); await memory.writeFile('/real/db', new Uint8Array([1]));
  await memory.symlink('/real/db', '/alias');
  const sources = await acquireSqliteSources(fs, '/alias', signal, {followFinalSymlink:true});
  try {
    assert.equal(sources.path, '/real/db');
    await memory.rename('/real/db', '/retained');
    await memory.writeFile('/real/db', new Uint8Array([1]));
    await assert.rejects(sources.validate(), {code:'EAGAIN'});
    assert.deepEqual(await readFuseFile(fs, '/retained'), new Uint8Array([1]));
  } finally { await sources.close(); }
});

test('SQLite source acquisition refuses cores without atomic entry-set guards', async () => {
  const fs = {...new MemoryFileSystem().fuse!}; delete fs.checkEntries;
  await assert.rejects(acquireSqliteSources(fs, '/db', signal), {code:'ENOTSUP'});
});
