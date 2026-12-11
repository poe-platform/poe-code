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
