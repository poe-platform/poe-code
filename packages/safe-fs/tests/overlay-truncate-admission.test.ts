import { expect, test, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { statFusePath } from '../src/fs/fuse-runtime.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

test.each(['overlay', 'scope', 'quota'].flatMap(wrapper =>
  [
    { type: 'file', limits: { maxFileBytes: 32 }, size: 1024, code: 'EFBIG' },
    { type: 'directory', limits: { maxFileBytes: 32 }, size: 1, code: 'EISDIR' },
    ...[1024, 4096, 65536].map(maxRetainedBytes => ({ type: 'file', limits: { maxRetainedBytes }, size: 1048576, code: 'ENOSPC' })),
    { type: 'file', limits: { maxBytes: 4096 }, size: 1048576, code: 'ENOSPC' },
  ].flatMap(scenario => ['/target', '/a/b/target'].flatMap(path =>
    (path === '/target' ? ['/'] : ['/', '/a', '/a/b']).map(parent => ({ wrapper, ...scenario, parent, path }))))))(
  '$code truncate ($limits) preserves parent metadata at $path through $wrapper with upper $parent', async ({ wrapper, type, limits, size, code, parent, path }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(limits);
    const low = createNodeFsBridge(lower), high = createNodeFsBridge(upper);
    await low.mkdir('/a/b', { recursive: true });
    if (type === 'file') await low.writeFile(path, 'initial');
    else await low.mkdir(path);
    await high.mkdir(parent, { recursive: true });
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const fs = wrapper === 'scope' ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
      : wrapper === 'quota' ? createQuotaFuseFileSystem(overlay, { maxBytes: 2097152 }) : overlay;
    const bridge = createNodeFsBridge(fs);
    try {
      const paths = path === '/target' ? ['/', path] : ['/', '/a', '/a/b', path];
      const before = [];
      for (const path of paths) before.push(await statFusePath(fs, path));
      const upperBefore = await statFusePath(upper, parent);
      const publish = vi.spyOn(upper, 'publish'), mkdir = vi.spyOn(upper, 'mkdir');
      clock.mockReturnValue(2000);
      await expect(bridge.truncate(path, size))
        .rejects.toMatchObject({ code });
      for (const [index, path] of paths.entries()) {
        const stat = before[index]!;
        expect(await statFusePath(fs, path)).toMatchObject({ size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs });
      }
      expect(await statFusePath(upper, parent)).toMatchObject({ mtimeNs: upperBefore.mtimeNs, ctimeNs: upperBefore.ctimeNs });
      expect(await high.readdir(parent)).toEqual([]);
      expect(publish).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
      if (type === 'file') {
        await low.writeFile(path, 'updated');
        expect(await bridge.readFile(path, 'utf8')).toBe('updated');
        await bridge.truncate(path, 3);
        expect(await bridge.readFile(path, 'utf8')).toBe('upd');
      }
    } finally {
      clock.mockRestore();
      if (fs !== overlay) await fs.destroy();
      await overlay.destroy(); await upper.destroy(); await lower.destroy();
    }
  });

test.each(['overlay', 'scope', 'quota'].flatMap(wrapper => [
  ...[9, 10, 12, 16].map(maxRetainedBytes => ({ limits: { maxRetainedBytes }, path: '/f', size: 8 })),
  { limits: { maxRetainedBytes: 20 }, path: '/f', size: 16 },
  ...[3, 5, 21, 23].map(maxMetadataUnits => ({ limits: { maxMetadataUnits }, path: '/a/b/c/d/e/f/g/h/i/j/file', size: 1 })),
  { limits: { maxRetainedBytes: 20 }, path: '/a/b/c/d/e/f/g/h/i/j/file', size: 1 },
].map(scenario => ({ wrapper, ...scenario }))))(
  'tight copy-up budget $limits preserves parents at $path through $wrapper', async ({ wrapper, limits, path, size }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem(limits);
    const low = createNodeFsBridge(lower), high = createNodeFsBridge(upper);
    await low.mkdir('/a/b/c/d/e/f/g/h/i/j', { recursive: true });
    await low.writeFile(path, 'initial');
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const fs = wrapper === 'scope' ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
      : wrapper === 'quota' ? createQuotaFuseFileSystem(overlay, { maxBytes: 2097152 }) : overlay;
    const bridge = createNodeFsBridge(fs);
    try {
      const before = await statFusePath(fs, '/');
      const upperBefore = await statFusePath(upper, '/');
      clock.mockReturnValue(2000);
      await expect(bridge.truncate(path, size)).rejects.toMatchObject({ code: 'ENOSPC' });
      expect(await statFusePath(fs, '/')).toMatchObject({ mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs });
      expect(await statFusePath(upper, '/')).toMatchObject({ mtimeNs: upperBefore.mtimeNs, ctimeNs: upperBefore.ctimeNs });
      expect(await high.readdir('/')).toEqual([]);
      await low.writeFile(path, 'updated');
      expect(await bridge.readFile(path, 'utf8')).toBe('updated');
      await low.rename('/a', '/moved');
      expect(await bridge.readdir('/')).toEqual(path === '/f' ? ['f', 'moved'] : ['moved']);
    } finally {
      clock.mockRestore();
      if (fs !== overlay) await fs.destroy();
      await overlay.destroy(); await upper.destroy(); await lower.destroy();
    }
  });

test.each([
  { path: '/f', size: 8, maxRetainedBytes: 17, maxMetadataUnits: 4 },
  { path: '/f', size: 1, maxRetainedBytes: 3, maxMetadataUnits: 4 },
  { path: '/f', size: 0, maxRetainedBytes: 2, maxMetadataUnits: 4 },
  { path: '/a/f', size: 8, maxRetainedBytes: 19, maxMetadataUnits: 6 },
  { path: '/😀/f', size: 8, maxRetainedBytes: 21, maxMetadataUnits: 6 },
].flatMap(scenario => ['memory', 'scope'].map(wrapper => ({ ...scenario, wrapper }))))(
  'copy-up fits exact storage and metadata budgets $0', async ({ path, size, maxRetainedBytes, maxMetadataUnits, wrapper }) => {
    const lower = createMemoryFuseFileSystem(), memory = createMemoryFuseFileSystem({ maxRetainedBytes, maxMetadataUnits });
    const upper = wrapper === 'scope' ? scopeFuseFileSystem(memory, () => {}, new AbortController().signal) : memory;
    const low = createNodeFsBridge(lower);
    await low.mkdir('/a'); await low.mkdir('/😀');
    await low.writeFile(path, 'initial');
    // Fragment the source to exercise the admitted publication chunk count.
    const read = lower.read;
    lower.read = (ino, fh, offset, length, options) => read(ino, fh, offset, Math.min(length, 1), options);
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const bridge = createNodeFsBridge(overlay);
    try {
      await bridge.truncate(path, size);
      expect(await bridge.readFile(path)).toEqual(Buffer.concat([Buffer.from('initial').subarray(0, size), Buffer.alloc(Math.max(0, size - 7))]));
      expect(await low.readFile(path, 'utf8')).toBe('initial');
    } finally {
      await overlay.destroy();
      if (upper !== memory) await upper.destroy();
      await memory.destroy(); await lower.destroy();
    }
  });

test.each([131077, 131078])('multi-chunk truncate accounts for publication peak with budget %s', async maxRetainedBytes => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxRetainedBytes });
  const low = createNodeFsBridge(lower);
  await low.mkdir('/a');
  await low.writeFile('/a/f', new Uint8Array(65538).fill(42));
  const read = lower.read;
  lower.read = (ino, fh, offset, length, options) => read(ino, fh, offset, Math.min(length, 4096), options);
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const bridge = createNodeFsBridge(overlay);
  try {
    const before = await statFusePath(upper, '/');
    clock.mockReturnValue(2000);
    if (maxRetainedBytes === 131077) {
      await expect(bridge.truncate('/a/f', 65537)).rejects.toMatchObject({ code: 'ENOSPC' });
      expect(await statFusePath(upper, '/')).toMatchObject({ mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs });
      expect(await createNodeFsBridge(upper).readdir('/')).toEqual([]);
    } else {
      await bridge.truncate('/a/f', 65537);
      expect(await bridge.readFile('/a/f')).toEqual(Buffer.alloc(65537, 42));
    }
    expect(await low.readFile('/a/f')).toEqual(Buffer.alloc(65538, 42));
  } finally {
    clock.mockRestore();
    await overlay.destroy(); await upper.destroy(); await lower.destroy();
  }
});
