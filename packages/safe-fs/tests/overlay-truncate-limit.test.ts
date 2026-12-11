import assert from 'node:assert/strict';
import { expect, test, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { openFuseFile, readFuseDirectory, readFuseFile, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

for (const wrapper of ['overlay', 'scope', 'quota']) {
  test.each([0, 16, 32, 65553])(`truncate copies only the requested prefix through ${wrapper} at size %i`, async size => {
    const limit = Math.max(32, size);
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: limit });
    const original = Uint8Array.from({ length: limit * 2 }, (_, index) => index);
    await writeFuseFile(lower, '/file', original);
    const overlay = createOverlayFuseFileSystem({ lower, upper, maxBufferBytes: limit });
    const fs = wrapper === 'scope' ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
      : wrapper === 'quota' ? createQuotaFuseFileSystem(overlay, { maxBytes: limit }) : overlay;
    const retained = await openFuseFile(fs, '/file', { flag: 'r', access: 'read' });
    try {
      const read = vi.spyOn(lower, 'read');
      await createNodeFsBridge(fs).truncate('/file', size);
      expect(read.mock.calls.reduce((total, [, , , length]) => total + length, 0)).toBe(size);
      read.mockRestore();
      assert.deepEqual(await readFuseFile(fs, '/file'), original.subarray(0, size));
      assert.deepEqual(await readFuseFile(upper, '/file'), original.subarray(0, size));
      assert.deepEqual(await fs.read(retained.ino, retained.fh, 0n, original.length), original);
      await createNodeFsBridge(fs).truncate('/file', limit);
      const regrown = new Uint8Array(limit);
      regrown.set(original.subarray(0, size));
      assert.deepEqual(await readFuseFile(fs, '/file'), regrown);
      assert.deepEqual(await readFuseFile(lower, '/file'), original);
    } finally {
      await retained.release();
      if (fs !== overlay) await fs.destroy();
      await overlay.destroy(); await upper.destroy(); await lower.destroy();
    }
  });
}

test('failed shrink removes the shortened upper copy and preserves lower readers', async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 32 });
  const original = Uint8Array.from({ length: 64 }, (_, index) => index);
  await writeFuseFile(lower, '/file', original);
  const fs = createOverlayFuseFileSystem({ lower, upper });
  const retained = await openFuseFile(fs, '/file', { flag: 'r', access: 'read' });
  const failure = new Error('resize failed');
  const setattr = vi.spyOn(upper, 'setattr').mockRejectedValueOnce(failure);
  try {
    await expect(createNodeFsBridge(fs).truncate('/file', 16)).rejects.toBe(failure);
    expect(await readFuseDirectory(upper, '/')).toEqual([]);
    expect(await readFuseFile(fs, '/file')).toEqual(original);
    expect(await fs.read(retained.ino, retained.fh, 0n, original.length)).toEqual(original);
    await createNodeFsBridge(fs).truncate('/file', 16);
    expect(await readFuseFile(fs, '/file')).toEqual(original.subarray(0, 16));
    expect(await readFuseFile(lower, '/file')).toEqual(original);
  } finally {
    setattr.mockRestore();
    await retained.release();
    await fs.destroy(); await upper.destroy(); await lower.destroy();
  }
});
