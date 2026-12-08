import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createMemoryFileSystem } from '../src/fs/memory/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { toByteSource } from '../src/contracts/io.js';

const bytes = (value: string) => new TextEncoder().encode(value);

test('native quota reserves concurrent opens before acquiring backing handles', async () => {
  const backing = createMemoryFileSystem().fuse!;
  await writeFuseFile(backing, '/file', bytes('1234'));
  const core = createQuotaFuseFileSystem(backing, { maxOpenFiles: 1 });
  const entry = await core.lookup(core.root, bytes('file'));
  try {
    const results = await Promise.allSettled([core.open(entry.ino), core.open(entry.ino)]);
    assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal((results.find(result => result.status === 'rejected') as PromiseRejectedResult).reason.code, 'EMFILE');
    await assert.rejects(core.create!(core.root, bytes('new'), { flag: 'wx' }), { code: 'EMFILE' });
    await assert.rejects(core.createAnonymous!(core.root, 0o600), { code: 'EMFILE' });
    await assert.rejects(backing.lookup(backing.root, bytes('new')), { code: 'ENOENT' });
    for (const result of results) if (result.status === 'fulfilled') await core.release(entry.ino, result.value);
    const fh = await core.open(entry.ino);
    await core.release(entry.ino, fh);
  } finally { await core.destroy(); }
});

test('native quota frees admission after failed open and failed release', async () => {
  const backing = createMemoryFileSystem().fuse!;
  await writeFuseFile(backing, '/file', bytes('1234'));
  const core = createQuotaFuseFileSystem(backing, { maxOpenFiles: 1 });
  const entry = await core.lookup(core.root, bytes('file'));
  const open = backing.open, release = backing.release;
  try {
    backing.open = async () => { throw new Error('open failure'); };
    await assert.rejects(core.open(entry.ino), /open failure/);
    backing.open = open;
    const fh = await core.open(entry.ino);
    backing.release = async (...args) => { await release(...args); throw new Error('release failure'); };
    await assert.rejects(core.release(entry.ino, fh), /release failure/);
    backing.release = release;
    await core.release(entry.ino, await core.open(entry.ino));
  } finally { await core.destroy(); }
});

test('native quota enforces per-file bytes on open, write, append, truncate and publication', async () => {
  const backing = createMemoryFileSystem().fuse!;
  await writeFuseFile(backing, '/large', bytes('12345'));
  const core = createQuotaFuseFileSystem(backing, { maxFileBytes: 4 });
  try {
    const large = await core.lookup(core.root, bytes('large'));
    await assert.rejects(core.open(large.ino), { code: 'EFBIG' });
    const file = await core.create!(core.root, bytes('file'), { flag: 'wx' });
    await core.write!(file.ino, file.fh, 0n, bytes('1234'));
    await assert.rejects(core.write!(file.ino, file.fh, 4n, bytes('!')), { code: 'EFBIG' });
    await assert.rejects(core.append!(file.ino, file.fh, bytes('!')), { code: 'EFBIG' });
    await assert.rejects(core.setattr!(file.ino, { size: 5n }, file.fh), { code: 'EFBIG' });
    await assert.rejects(core.publish!(core.root, bytes('published'), toByteSource('12345'), { expected: null }), { code: 'EFBIG' });
    assert.deepEqual(await readFuseFile(core, '/file'), bytes('1234'));
  } finally { await core.destroy(); }
});
