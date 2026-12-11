import { expect, test } from 'vitest';
import { FsError } from '../src/contracts/errors.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from '../src/fs/fuse-runtime.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

const bytes = (value: string) => new TextEncoder().encode(value);

test.each(['overlay', 'scope', 'quota'].flatMap(wrapper => ['/file', '/a/b/file'].map(path => ({ wrapper, path }))))('failed truncate preserves lower observations through $wrapper at $path', async ({ wrapper, path }) => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 32 });
  await createNodeFsBridge(lower).mkdir('/a/b', { recursive: true });
  await writeFuseFile(lower, path, bytes('initial'));
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const fs = wrapper === 'scope' ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
    : wrapper === 'quota' ? createQuotaFuseFileSystem(overlay, { maxBytes: 4096 }) : overlay;
  try {
    const before = await statFusePath(fs, path);
    await expect(createNodeFsBridge(fs).truncate(path, 1024)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readFuseDirectory(upper, '/')).toEqual([]);
    expect(await statFusePath(fs, path)).toMatchObject({ size: before.size, mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs });
    expect(await readFuseFile(fs, path)).toEqual(bytes('initial'));
    await writeFuseFile(lower, path, bytes('updated'));
    expect(await readFuseFile(fs, path)).toEqual(bytes('updated'));
    await createNodeFsBridge(lower).rename('/a', '/moved');
    expect(await createNodeFsBridge(fs).readdir('/')).toEqual(path === '/file' ? ['file', 'moved'] : ['moved']);
    const currentPath = path === '/file' ? path : '/moved/b/file';
    await createNodeFsBridge(fs).truncate(currentPath, 3);
    expect(await readFuseFile(fs, currentPath)).toEqual(bytes('upd'));
    expect(await readFuseFile(lower, currentPath)).toEqual(bytes('updated'));
  } finally {
    if (fs !== overlay) await fs.destroy();
    await overlay.destroy(); await upper.destroy(); await lower.destroy();
  }
});

test.each(['replace', 'modify'].flatMap(change => ['/file', '/a/b/file'].map(path => ({ change, path }))))('failed truncate preserves a concurrent upper $change at $path', async ({ change, path }) => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 1024 });
  await createNodeFsBridge(lower).mkdir('/a/b', { recursive: true });
  await writeFuseFile(lower, path, bytes('initial'));
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const setattr = upper.setattr!;
  upper.setattr = async (...args) => {
    if (args[1].size === 1024n) {
      if (change === 'replace') await createNodeFsBridge(upper).unlink(path);
      await writeFuseFile(upper, path, bytes('concurrent'));
      throw new FsError('EFBIG');
    }
    return setattr(...args);
  };
  try {
    await expect(createNodeFsBridge(overlay).truncate(path, 1024)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readFuseFile(upper, path)).toEqual(bytes('concurrent'));
    expect(await readFuseFile(overlay, path)).toEqual(bytes('concurrent'));
    expect(await readFuseFile(lower, path)).toEqual(bytes('initial'));
  } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});

test.each(['/a', '/a/b'])('failed truncate preserves a pre-existing upper directory %s', async path => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 32 });
  await createNodeFsBridge(lower).mkdir('/a/b', { recursive: true });
  await writeFuseFile(lower, '/a/b/file', bytes('initial'));
  await createNodeFsBridge(upper).mkdir(path, { recursive: true });
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  try {
    const before = await statFusePath(upper, path);
    await expect(createNodeFsBridge(overlay).truncate('/a/b/file', 1024)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readFuseDirectory(upper, path)).toEqual([]);
    expect((await statFusePath(upper, path)).ino).toBe(before.ino);
    expect(await readFuseFile(overlay, '/a/b/file')).toEqual(bytes('initial'));
  } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});

test.each(['/a/sibling', '/a/b/sibling'])('failed truncate preserves a concurrent upper child %s', async path => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 1024 });
  await createNodeFsBridge(lower).mkdir('/a/b', { recursive: true });
  await writeFuseFile(lower, '/a/b/file', bytes('initial'));
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const setattr = upper.setattr!;
  upper.setattr = async (...args) => {
    if (args[1].size === 1024n) {
      await writeFuseFile(upper, path, bytes('concurrent'));
      throw new FsError('EFBIG');
    }
    return setattr(...args);
  };
  try {
    await expect(createNodeFsBridge(overlay).truncate('/a/b/file', 1024)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readFuseFile(upper, path)).toEqual(bytes('concurrent'));
    expect(await readFuseFile(overlay, path)).toEqual(bytes('concurrent'));
    expect(await readFuseFile(overlay, '/a/b/file')).toEqual(bytes('initial'));
    await expect(statFusePath(upper, '/a/b/file')).rejects.toMatchObject({ code: 'ENOENT' });
    if (path === '/a/sibling') expect(await createNodeFsBridge(upper).readdir('/a')).toEqual(['sibling']);
  } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});

test('failed truncate preserves a directory replaced during ancestor cleanup', async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 1024 });
  await createNodeFsBridge(lower).mkdir('/a/b', { recursive: true });
  await writeFuseFile(lower, '/a/b/file', bytes('initial'));
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const setattr = upper.setattr!;
  upper.setattr = async (...args) => {
    if (args[1].size === 1024n) throw new FsError('EFBIG');
    return setattr(...args);
  };
  const rmdir = upper.rmdir!;
  let replaced = false;
  upper.rmdir = async (parent, name, options) => {
    if (!replaced && new TextDecoder().decode(name) === 'b') {
      replaced = true;
      await rmdir(parent, name);
      const replacement = await upper.mkdir!(parent, name, 0o700);
      await upper.forget(replacement.ino, 1);
    }
    return rmdir(parent, name, options);
  };
  try {
    await expect(createNodeFsBridge(overlay).truncate('/a/b/file', 1024)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(replaced).toBe(true);
    expect((await statFusePath(upper, '/a/b')).mode! & 0o777).toBe(0o700);
    expect(await readFuseDirectory(upper, '/a/b')).toEqual([]);
  } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});

test('failed truncate removes ancestors when copying the file itself exceeds the limit', async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 32 });
  await createNodeFsBridge(lower).mkdir('/a/b', { recursive: true });
  const original = new Uint8Array(64);
  await writeFuseFile(lower, '/a/b/file', original);
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  try {
    await expect(createNodeFsBridge(overlay).truncate('/a/b/file', 1024)).rejects.toMatchObject({ code: 'EFBIG' });
    expect(await readFuseDirectory(upper, '/')).toEqual([]);
    expect(await readFuseFile(overlay, '/a/b/file')).toEqual(original);
  } finally { await overlay.destroy(); await upper.destroy(); await lower.destroy(); }
});
