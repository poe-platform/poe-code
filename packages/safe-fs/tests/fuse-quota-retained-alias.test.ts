import assert from 'node:assert/strict';
import { test } from 'vitest';
import type { FuseInode } from '../src/contracts/fuse.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { compareFuseInodes } from '../src/fs/fuse-identity.js';
import { linkFusePath, renameFusePath, setattrFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { openFuseFile, readFuseFile, statFusePath, writeFuseFile } from '../src/fs/fuse-runtime.js';

const bytes = (value: string) => new TextEncoder().encode(value);

for (const type of ['file', 'symlink'] as const) {
  for (const renameBacking of [false, true]) {
    test(`quota charges a retained ${type} alias once after ${renameBacking ? 'backing' : 'view'} rename`, async () => {
      const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
      const overlay = createOverlayFuseFileSystem({ upper, lower });
      const quota = createQuotaFuseFileSystem(overlay, { maxBytes: 2 });
      try {
        if (type === 'file') await writeFuseFile(upper, '/a', bytes('x'));
        else await symlinkFusePath(upper, 'x', '/a');
        const old = await quota.lookup(quota.root, bytes('a'));
        try {
          await renameFusePath(renameBacking ? upper : quota, '/a', '/b');
          const current = await quota.lookup(quota.root, bytes('b'));
          try {
            if (renameBacking) assert.notEqual(old.ino, current.ino);
            assert.equal(await compareFuseInodes(quota, old.ino, quota, current.ino, {}), true);
            assert.equal(current.attr.size, 1n);
            assert.equal(current.attr.nlink, 1n);
          } finally { await quota.forget(current.ino, 1); }
          await linkFusePath(quota, '/b', '/c');
          await assert.rejects(linkFusePath(quota, '/b', '/overflow'), { code: 'ENOSPC' });
          await assert.rejects(statFusePath(upper, '/overflow', { followFinal: false }), { code: 'ENOENT' });
          for (const name of ['b', 'c']) {
            const entry = await quota.lookup(quota.root, bytes(name));
            try {
              assert.equal(entry.attr.nlink, 2n);
              assert.equal(entry.attr.size, 1n);
              assert.deepEqual(type === 'file' ? await readFuseFile(quota, '/' + name)
                : await quota.readlink!(entry.ino), bytes('x'));
            } finally { await quota.forget(entry.ino, 1); }
          }
        } finally { await quota.forget(old.ino, 1); }
      } finally { await quota.destroy(); await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
    });
  }
}

test('quota resizes a renamed inode without charging its retained handle again', async () => {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  const quota = createQuotaFuseFileSystem(overlay, { maxBytes: 2 });
  try {
    await writeFuseFile(upper, '/a', bytes('x'));
    const old = await quota.lookup(quota.root, bytes('a'));
    const fh = await quota.open(old.ino);
    await quota.forget(old.ino, 1);
    try {
      await renameFusePath(upper, '/a', '/b');
      await setattrFusePath(quota, '/b', { size: 2n });
      await assert.rejects(setattrFusePath(quota, '/b', { size: 3n }), { code: 'ENOSPC' });
      assert.equal((await quota.getattr(old.ino)).size, 2n);
    } finally { await quota.release(old.ino, fh); }
  } finally { await quota.destroy(); await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});

for (const identity of ['alias', 'comparator', 'unknown', 'independent'] as const) {
  test(`quota preserves orphan charges with ${identity} retained inodes`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    const backing = identity === 'unknown' || identity === 'comparator' ? { ...overlay } : overlay;
    if (identity === 'unknown') delete backing.sameInode;
    const quota = createQuotaFuseFileSystem(backing, { maxBytes: 2 });
    try {
      await writeFuseFile(upper, '/a', bytes('x'));
      const old = await quota.lookup(quota.root, bytes('a'));
      try {
        await renameFusePath(upper, '/a', '/b');
        if (identity === 'independent') await writeFuseFile(upper, '/a', bytes('x'));
        const current = await quota.lookup(quota.root, bytes(identity === 'independent' ? 'a' : 'b'));
        try {
          await upper.unlink!(upper.root, bytes('b'));
          if (identity === 'independent') await upper.unlink!(upper.root, bytes('a'));
          if (identity === 'unknown' || identity === 'independent') {
            await assert.rejects(symlinkFusePath(quota, 'y', '/new'), { code: 'ENOSPC' });
          } else {
            await symlinkFusePath(quota, 'y', '/new');
          }
          await assert.rejects(symlinkFusePath(quota, 'z', '/overflow'), { code: 'ENOSPC' });
          await assert.rejects(statFusePath(upper, '/overflow', { followFinal: false }), { code: 'ENOENT' });
        } finally { await quota.forget(current.ino, 1); }
      } finally { await quota.forget(old.ino, 1); }
    } finally { await quota.destroy(); await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
  });
}

for (const splitBacking of [false, true]) for (const count of [32, 128]) {
  test(`quota admits a write with ${count} independent retained orphans across ${splitBacking ? 'two stores' : 'one store'} in linear census visits`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    // A lower file selects the generic census without decorating the adapter.
    await writeFuseFile(lower, '/lower', Uint8Array.of(9));
    await writeFuseFile(upper, '/target', Uint8Array.of(1));
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    const quota = createQuotaFuseFileSystem(overlay, { maxBytes: count + 2 });
    const held: FuseInode[] = [];
    let target: Awaited<ReturnType<typeof openFuseFile>> | undefined;
    try {
      for (let index = 0; index < count; index++) {
        const name = bytes('f' + index);
        const store = splitBacking && index % 2 ? lower : upper;
        await writeFuseFile(store, '/f' + index, Uint8Array.of(index));
        held.push((await quota.lookup(quota.root, name)).ino);
        await store.unlink!(store.root, name);
      }
      target = await openFuseFile(quota, '/target', { flag: 'r', access: 'readwrite' });
      const iterate = Map.prototype[Symbol.iterator], targetIno = target.ino;
      let visits = 0, comparisons = 0;
      const compare = overlay.sameInode;
      Object.defineProperty(overlay, 'sameInode', { configurable: true, get() { comparisons++; return compare; } });
      Map.prototype[Symbol.iterator] = function () {
        const iterator = iterate.call(this), matching = typeof this.get(targetIno) === 'bigint';
        const next = iterator.next.bind(iterator);
        iterator.next = () => {
          const entry = next();
          if (matching && !entry.done) visits++;
          return entry;
        };
        return iterator;
      };
      try { await quota.write!(target.ino, target.fh, 0n, Uint8Array.of(2)); }
      finally {
        Map.prototype[Symbol.iterator] = iterate;
        Object.defineProperty(overlay, 'sameInode', { configurable: true, writable: true, value: compare });
      }
      assert.ok(visits <= 16 * (count + 2), `${visits} census visits for ${count} independent orphans`);
      assert.ok(comparisons <= 16 * (count + 2), `${comparisons} comparisons for ${count} independent orphans`);
      assert.deepEqual(await quota.read(target.ino, target.fh, 0n, 2), Uint8Array.of(2));
      for (const [index, ino] of held.entries()) {
        const fh = await quota.open(ino);
        try { assert.deepEqual(await quota.read(ino, fh, 0n, 1), Uint8Array.of(index)); }
        finally { await quota.release(ino, fh); }
      }
      await assert.rejects(quota.write!(target.ino, target.fh, 1n, Uint8Array.of(3)), { code: 'ENOSPC' });
      await quota.forget(held.pop()!, 1);
      await quota.write!(target.ino, target.fh, 1n, Uint8Array.of(3));
      assert.deepEqual(await quota.read(target.ino, target.fh, 0n, 2), Uint8Array.of(2, 3));
    } finally {
      await target?.release();
      for (const ino of held) await quota.forget(ino, 1);
      await quota.destroy(); await overlay.destroy(); await upper.destroy(); await lower.destroy();
    }
  });
}

test('quota optimized census preserves scope charges for hardlinks and independent retained orphans', async () => {
  const charges = async (generic: boolean) => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    await writeFuseFile(upper, '/target', bytes('x'));
    await linkFusePath(upper, '/target', '/alias');
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    if (generic) { const readdir = overlay.readdir; overlay.readdir = (...args) => readdir(...args); }
    let calls = 0;
    const scope = scopeFuseFileSystem(overlay, () => { calls++; }, new AbortController().signal);
    const quota = createQuotaFuseFileSystem(scope, { maxBytes: 5 });
    const held: FuseInode[] = [];
    let target: Awaited<ReturnType<typeof openFuseFile>> | undefined;
    try {
      for (let index = 0; index < 3; index++) {
        const name = bytes('f' + index);
        await writeFuseFile(upper, '/f' + index, bytes('y'));
        held.push((await quota.lookup(quota.root, name)).ino);
        await upper.unlink!(upper.root, name);
      }
      target = await openFuseFile(quota, '/target', { flag: 'r', access: 'readwrite' });
      calls = 0;
      await quota.write!(target.ino, target.fh, 0n, bytes('z'));
      return calls;
    } finally {
      await target?.release();
      for (const ino of held) await quota.forget(ino, 1);
      await quota.destroy(); await scope.destroy(); await overlay.destroy(); await upper.destroy(); await lower.destroy();
    }
  };
  assert.equal(await charges(false), await charges(true));
});
