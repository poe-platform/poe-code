import assert from 'node:assert/strict';
import * as host from '@poe-platform/safe-fs/fs/real';
import {
  FsError, createMemoryFuseFileSystem, mkdirFusePath, openFuseFile, readFuseFile,
  removeFusePath, renameFusePath, resolveFusePath, writeFuseFile,
} from '@poe-platform/safe-fs/core';

export default { async fetch() {
  assert.equal(Object.hasOwn(host, 'RealFileSystem'), false);
  // Workerd cannot open a child relative to a retained native directory handle.
  await assert.rejects(host.openRealFuseFileSystem('/'), error => error instanceof FsError && error.code === 'ENOTSUP');

  const fs = createMemoryFuseFileSystem();
  const bytes = Uint8Array.of(0, 1, 127, 128, 254, 255);
  const replacement = Uint8Array.of(9, 8, 7);
  const name = new TextEncoder().encode('artifact.bin');
  let parent, retained;
  try {
    await mkdirFusePath(fs, '/source');
    await writeFuseFile(fs, '/source/artifact.bin', bytes);
    parent = await resolveFusePath(fs, '/source');
    retained = await openFuseFile(fs, '/source/artifact.bin', { flag: 'r' });
    const { ino, fh } = retained;
    assert.equal((await fs.getattr(ino, fh)).size, BigInt(bytes.length));
    assert.deepEqual(await fs.read(ino, fh, 2n, 3), bytes.slice(2, 5));
    assert.deepEqual(await fs.read(ino, fh, BigInt(bytes.length), 1), new Uint8Array());
    const reason = { canceled: true };
    await assert.rejects(fs.read(ino, fh, 0n, 1, { signal: AbortSignal.abort(reason) }), error => error === reason);

    await renameFusePath(fs, '/source', '/renamed');
    await mkdirFusePath(fs, '/source');
    await writeFuseFile(fs, '/source/artifact.bin', replacement);
    assert.deepEqual(await readFuseFile(fs, '/source/artifact.bin'), replacement);
    const original = await fs.lookup(parent.ino, name);
    try { assert.equal(await fs.sameInode(original.ino, ino), true); }
    finally { await fs.forget(original.ino, 1); }

    await removeFusePath(fs, '/renamed/artifact.bin');
    assert.deepEqual(await fs.read(ino, fh, 0n, bytes.length), bytes);
    await retained.release();
    await assert.rejects(fs.read(ino, fh, 0n, 1), { code: 'EBADF' });
  } finally {
    try { await retained?.release(); }
    finally {
      try { await parent?.forget(); }
      finally { await fs.destroy(); }
    }
  }
  return Response.json({ ok: true });
} };
