import { expect, test, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { statFusePath } from '../src/fs/fuse-runtime.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

test.each(['overlay', 'scope', 'quota'].flatMap(wrapper =>
  ['file', 'directory'].flatMap(type => ['/target', '/a/b/target'].flatMap(path =>
    (path === '/target' ? ['/'] : ['/', '/a', '/a/b']).map(parent => ({ wrapper, type, parent, path }))))))(
  'rejected $type truncate preserves parent metadata at $path through $wrapper with upper $parent', async ({ wrapper, type, parent, path }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem({ maxFileBytes: 32 });
    const low = createNodeFsBridge(lower), high = createNodeFsBridge(upper);
    await low.mkdir('/a/b', { recursive: true });
    if (type === 'file') await low.writeFile(path, 'initial');
    else await low.mkdir(path);
    await high.mkdir(parent, { recursive: true });
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const fs = wrapper === 'scope' ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
      : wrapper === 'quota' ? createQuotaFuseFileSystem(overlay, { maxBytes: 4096 }) : overlay;
    const bridge = createNodeFsBridge(fs);
    try {
      const paths = path === '/target' ? ['/', path] : ['/', '/a', '/a/b', path];
      const before = [];
      for (const path of paths) before.push(await statFusePath(fs, path));
      const upperBefore = await statFusePath(upper, parent);
      const publish = vi.spyOn(upper, 'publish'), mkdir = vi.spyOn(upper, 'mkdir');
      clock.mockReturnValue(2000);
      await expect(bridge.truncate(path, type === 'file' ? 1024 : 1))
        .rejects.toMatchObject({ code: type === 'file' ? 'EFBIG' : 'EISDIR' });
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
