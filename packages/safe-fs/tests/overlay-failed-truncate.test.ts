import { expect, test } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

const bytes = (value: string) => new TextEncoder().encode(value);

test.each(['overlay', 'scope', 'quota'])('failed truncate preserves lower observations through %s', async wrapper => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 32 });
  await writeFuseFile(lower, '/file', bytes('initial'));
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const fs = wrapper === 'scope' ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
    : wrapper === 'quota' ? createQuotaFuseFileSystem(overlay, { maxBytes: 4096 }) : overlay;
  try {
    const before = await statFusePath(fs, '/file');
    await expect(createNodeFsBridge(fs).truncate('/file', 1024)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readFuseDirectory(upper, '/')).toEqual([]);
    expect(await statFusePath(fs, '/file')).toMatchObject({ size: before.size, mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs });
    expect(await readFuseFile(fs, '/file')).toEqual(bytes('initial'));
    await writeFuseFile(lower, '/file', bytes('updated'));
    expect(await readFuseFile(fs, '/file')).toEqual(bytes('updated'));
    await createNodeFsBridge(fs).truncate('/file', 3);
    expect(await readFuseFile(fs, '/file')).toEqual(bytes('upd'));
    expect(await readFuseFile(lower, '/file')).toEqual(bytes('updated'));
  } finally {
    if (fs !== overlay) await fs.destroy();
    await overlay.destroy(); await upper.destroy(); await lower.destroy();
  }
});

test.each(['replace', 'modify'])('failed truncate preserves a concurrent upper %s', async change => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 32 });
  await writeFuseFile(lower, '/file', bytes('initial'));
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const setattr = upper.setattr!;
  upper.setattr = async (...args) => {
    if (args[1].size === 1024n) {
      if (change === 'replace') await upper.unlink!(upper.root, bytes('file'));
      await writeFuseFile(upper, '/file', bytes('concurrent'));
    }
    return setattr(...args);
  };
  try {
    await expect(createNodeFsBridge(overlay).truncate('/file', 1024)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readFuseFile(upper, '/file')).toEqual(bytes('concurrent'));
    expect(await readFuseFile(overlay, '/file')).toEqual(bytes('concurrent'));
    expect(await readFuseFile(lower, '/file')).toEqual(bytes('initial'));
  } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});
