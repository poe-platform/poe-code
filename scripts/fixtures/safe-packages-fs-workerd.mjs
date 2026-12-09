import assert from 'node:assert/strict';
import * as native from 'node:fs/promises';
import { openRealFuseFileSystem } from '@poe-platform/safe-fs/fs/real';
import {
  FsError, openFuseFile, readFuseFile, realpathFusePath, removeFusePath,
  resolveFusePath, setattrFusePath,
} from '@poe-platform/safe-fs/core';

export default { async fetch() {
  const directory = await native.mkdtemp('/tmp/safe-fs-workerd-');
  const filename = `${directory}/artifact.bin`;
  const original = `${directory}/retained.bin`;
  const bytes = Uint8Array.of(0, 1, 127, 128, 254, 255);
  const replacement = Uint8Array.of(9, 8, 7);
  const unsupported = error => error instanceof FsError && error.code === 'ENOTSUP';
  let fs, retained;
  try {
    await native.writeFile(filename, bytes);
    // Native producers write absolute Workerd VFS paths, including /tmp.
    fs = await openRealFuseFileSystem('/');
    const file = await resolveFusePath(fs, filename);
    try {
      assert.notEqual(file.attr.permissions, true);
      assert.notEqual(file.attr.atomicPublication, true);
      assert.notEqual(file.attr.conditionalRemoval, true);
      assert.notEqual(file.attr.treeCleanup, true);
      await assert.rejects(fs.open(file.ino, { access: 'write' }), unsupported);
    } finally { await file.forget(); }
    await assert.rejects(setattrFusePath(fs, filename, { mode: 0o700 }), unsupported);
    await assert.rejects(setattrFusePath(fs, filename, { atimeNs: 1n, mtimeNs: 2n }), unsupported);
    const parent = await resolveFusePath(fs, directory);
    try {
      if (fs.mkdir) await assert.rejects(fs.mkdir(parent.ino, new TextEncoder().encode('strict'), 0o700, { restoreMode: 0o700 }), unsupported);
    } finally { await parent.forget(); }
    await assert.rejects(native.stat(`${directory}/strict`), { code: 'ENOENT' });
    assert.deepEqual(new Uint8Array(await native.readFile(filename)), bytes);
    assert.equal(await realpathFusePath(fs, filename), filename);

    const link = `${directory}/link`;
    await native.symlink(filename, link);
    assert.ok((await native.lstat(link)).isSymbolicLink());
    await assert.rejects(openFuseFile(fs, link, { flag: 'r', noFollow: true }), { code: 'ELOOP' });

    retained = await openFuseFile(fs, filename, { flag: 'r' });
    const { ino, fh } = retained;
    const opened = await fs.getattr(ino, fh);
    assert.equal(opened.type, 'file');
    assert.equal(opened.size, BigInt(bytes.length));
    const produced = await native.stat(filename, { bigint: true });
    if (opened.dev !== undefined) assert.equal(opened.dev, produced.dev);
    if (opened.ino !== undefined) assert.equal(opened.ino, produced.ino);
    assert.equal(opened.changeVersion, undefined);
    assert.deepEqual(await fs.read(ino, fh, 0n, bytes.length + 1), bytes);
    assert.deepEqual(await fs.read(ino, fh, 2n, 3), bytes.slice(2, 5));
    assert.deepEqual(await fs.read(ino, fh, BigInt(bytes.length), 1), new Uint8Array());
    const reason = { canceled: true };
    await assert.rejects(fs.read(ino, fh, 0n, bytes.length, { signal: AbortSignal.abort(reason) }), error => error === reason);
    if (fs.seekEnd) {
      await assert.rejects(fs.seekEnd(ino, fh, { signal: AbortSignal.abort(reason) }), error => error === reason);
      await assert.rejects(fs.seekEnd(ino, fh), unsupported);
    }
    const owned = await fs.read(ino, fh, 0n, bytes.length);
    owned.fill(42);
    assert.deepEqual(await fs.read(ino, fh, 0n, bytes.length), bytes);

    await native.rename(filename, original);
    await native.writeFile(filename, replacement);
    const current = await resolveFusePath(fs, filename);
    try {
      assert.notEqual(current.ino, ino);
      assert.notEqual(await fs.sameInode?.(current.ino, ino), true);
      assert.equal(current.attr.changeVersion, undefined);
    } finally { await current.forget(); }
    assert.deepEqual(await readFuseFile(fs, filename), replacement);
    await removeFusePath(fs, original);
    await assert.rejects(native.stat(original), { code: 'ENOENT' });
    assert.deepEqual(await fs.read(ino, fh, 0n, bytes.length), bytes);
    assert.equal((await fs.getattr(ino, fh)).size, opened.size);
    await retained.release();
    await retained.release();
    await assert.rejects(fs.read(ino, fh, 0n, 1), { code: 'EBADF' });
    await assert.rejects(fs.getattr(ino, fh), { code: 'EBADF' });
    await removeFusePath(fs, filename);
    await assert.rejects(native.stat(filename), { code: 'ENOENT' });
  } finally {
    try { await retained?.release(); }
    finally {
      try { await fs?.destroy(); }
      finally { await native.rm(directory, { recursive: true, force: true }); }
    }
  }
  await assert.rejects(native.stat(directory), { code: 'ENOENT' });
  return Response.json({ ok: true });
} };
