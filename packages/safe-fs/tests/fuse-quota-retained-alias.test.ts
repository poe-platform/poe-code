import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { compareFuseInodes } from '../src/fs/fuse-identity.js';
import { linkFusePath, renameFusePath, setattrFusePath, symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { readFuseFile, statFusePath, writeFuseFile } from '../src/fs/fuse-runtime.js';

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

for (const identity of ['alias', 'unknown', 'independent'] as const) {
  test(`quota preserves orphan charges with ${identity} retained inodes`, async () => {
    const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ upper, lower });
    const backing = identity === 'unknown' ? { ...overlay } : overlay;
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
          if (identity !== 'alias') {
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
