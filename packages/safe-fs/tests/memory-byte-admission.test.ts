import { expect, test } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

test('memory byte admission checks prospective files and existing file growth without allocating', async () => {
  const fs = createMemoryFuseFileSystem({ maxFileBytes: 32 });
  try {
    const before = await fs.getattr(fs.root);
    await expect(fs.access(fs.root, 2, { appendBytes: 33n })).rejects.toMatchObject({ code: 'EFBIG' });
    await expect(fs.access(fs.root, 2, { appendBytes: BigInt(Number.MAX_SAFE_INTEGER) + 1n })).rejects.toMatchObject({ code: 'EFBIG' });
    await expect(fs.access(fs.root, 2, { appendBytes: 2n ** 64n })).rejects.toMatchObject({ code: 'EINVAL' });
    await expect(fs.access(fs.root, 2, { appendBytes: -1n })).rejects.toMatchObject({ code: 'EINVAL' });
    await fs.access(fs.root, 2, { appendBytes: 32n });
    expect(await fs.getattr(fs.root)).toEqual(before);
    const bridge = createNodeFsBridge(fs);
    expect(await bridge.readdir('/')).toEqual([]);
    await bridge.writeFile('/f', '1234567');
    const file = await fs.lookup(fs.root, new TextEncoder().encode('f'));
    try {
      await expect(fs.access(file.ino, 2, { appendBytes: 26n })).rejects.toMatchObject({ code: 'EFBIG' });
      await fs.access(file.ino, 2, { appendBytes: 25n });
      await fs.access(file.ino, 4, { appendBytes: 33n });
      expect(await fs.getattr(file.ino)).toEqual(file.attr);
    } finally { await fs.forget(file.ino, 1); }
  } finally { await fs.destroy(); }
});

test.each([{ maxRetainedBytes: 4096 }, { maxBytes: 4096 }])('memory byte admission checks live capacity for $0', async limits => {
  const fs = createMemoryFuseFileSystem(limits);
  const bridge = createNodeFsBridge(fs);
  try {
    const before = await fs.getattr(fs.root);
    await expect(fs.access(fs.root, 2, { appendBytes: 4097n })).rejects.toMatchObject({ code: 'ENOSPC' });
    await fs.access(fs.root, 2, { appendBytes: 4096n });
    expect(await fs.getattr(fs.root)).toEqual(before);
    expect(await bridge.readdir('/')).toEqual([]);
    await bridge.writeFile('/f', new Uint8Array(2048));
    const file = await fs.lookup(fs.root, new TextEncoder().encode('f'));
    try {
      await expect(fs.access(fs.root, 2, { appendBytes: 2049n })).rejects.toMatchObject({ code: 'ENOSPC' });
      await expect(fs.access(file.ino, 2, { appendBytes: 4096n })).rejects.toMatchObject({ code: 'ENOSPC' });
      await fs.access(file.ino, 2, { appendBytes: 0n });
      await fs.access(file.ino, 4, { appendBytes: 4096n });
      expect(await fs.getattr(file.ino)).toEqual(file.attr);
    } finally { await fs.forget(file.ino, 1); }
    await bridge.unlink('/f');
    await fs.access(fs.root, 2, { appendBytes: 4096n });
  } finally { await fs.destroy(); }
});

test('memory byte admission reuses unshared capacity but accounts for a retained snapshot', async () => {
  const fs = createMemoryFuseFileSystem({ maxRetainedBytes: 66 });
  const bridge = createNodeFsBridge(fs);
  try {
    // A small write reserves 64 bytes of capacity plus the two-byte name.
    await bridge.writeFile('/f', 'x');
    const file = await fs.lookup(fs.root, new TextEncoder().encode('f'));
    try {
      await fs.access(file.ino, 2, { appendBytes: 63n });
      await expect(fs.access(file.ino, 2, { appendBytes: 64n })).rejects.toMatchObject({ code: 'ENOSPC' });
      const snapshot = await fs.openSnapshot!(file.ino);
      try {
        await expect(fs.access(file.ino, 2, { appendBytes: 1n })).rejects.toMatchObject({ code: 'ENOSPC' });
        await fs.access(file.ino, 2, { appendBytes: 0n });
      } finally { await fs.release(file.ino, snapshot); }
      await fs.access(file.ino, 2, { appendBytes: 63n });
    } finally { await fs.forget(file.ino, 1); }
  } finally { await fs.destroy(); }
});
