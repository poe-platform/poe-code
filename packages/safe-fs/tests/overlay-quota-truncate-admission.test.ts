import { expect, test, vi } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createMountFuseFileSystem } from '../src/fs/mount/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { statFusePath } from '../src/fs/fuse-runtime.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

test.each(['overlay', 'scope', 'quota'].flatMap(wrapper =>
  [
    { limits: { maxBytes: 7 }, code: 'ENOSPC', occupied: '' },
    { limits: { maxBytes: 9 }, code: 'ENOSPC', occupied: 'xx' },
    { limits: { maxFileBytes: 7 }, code: 'EFBIG', occupied: '' },
  ].flatMap(scenario => ['/f', '/a/b/f'].flatMap(path =>
    (path === '/f' ? ['/'] : ['/', '/a', '/a/b']).map(parent => ({ wrapper, ...scenario, path, parent }))))))(
  'quota upper $limits rejects truncate at $path before copying under $parent through $wrapper',
  async ({ wrapper, limits, code, occupied, path, parent }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const lower = createMemoryFuseFileSystem(), memory = createMemoryFuseFileSystem();
    const upper = createQuotaFuseFileSystem(memory, limits);
    const low = createNodeFsBridge(lower), high = createNodeFsBridge(upper);
    await low.mkdir('/a/b', { recursive: true });
    await low.writeFile(path, 'initial');
    await high.mkdir(parent, { recursive: true });
    if (occupied) await high.writeFile('/occupied', occupied);
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const fs = wrapper === 'scope' ? scopeFuseFileSystem(overlay, () => {}, new AbortController().signal)
      : wrapper === 'quota' ? createQuotaFuseFileSystem(overlay, { maxBytes: 100 }) : overlay;
    const bridge = createNodeFsBridge(fs);
    try {
      const paths = path === '/f' ? ['/', path] : ['/', '/a', '/a/b', path];
      const before = await Promise.all(paths.map(path => statFusePath(fs, path)));
      const upperBefore = await statFusePath(upper, parent);
      const entries = await high.readdir(parent);
      const publish = vi.spyOn(upper, 'publish'), mkdir = vi.spyOn(upper, 'mkdir');
      clock.mockReturnValue(2000);
      await expect(bridge.truncate(path, 8)).rejects.toMatchObject({ code });
      for (const [index, path] of paths.entries()) {
        const stat = before[index]!;
        expect(await statFusePath(fs, path)).toMatchObject({ size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs });
      }
      expect(await statFusePath(upper, parent)).toMatchObject({ mtimeNs: upperBefore.mtimeNs, ctimeNs: upperBefore.ctimeNs });
      expect(await high.readdir(parent)).toEqual(entries);
      expect(publish).not.toHaveBeenCalled();
      expect(mkdir).not.toHaveBeenCalled();
      expect(await low.readFile(path, 'utf8')).toBe('initial');
      await low.writeFile(path, 'updated');
      expect(await bridge.readFile(path, 'utf8')).toBe('updated');
      // Admit the exact quota boundary without retaining a failed reservation.
      await bridge.truncate(path, 7);
      expect(await bridge.readFile(path, 'utf8')).toBe('updated');
      if (occupied) expect(await high.readFile('/occupied', 'utf8')).toBe(occupied);
    } finally {
      clock.mockRestore();
      if (fs !== overlay) await fs.destroy();
      await overlay.destroy(); await upper.destroy(); await memory.destroy(); await lower.destroy();
    }
  });

test.each([0, 3, 8])('quota upper admits truncate to its exact %s byte limit', async size => {
  const lower = createMemoryFuseFileSystem(), memory = createMemoryFuseFileSystem();
  const upper = createQuotaFuseFileSystem(memory, { maxBytes: size, maxFileBytes: size });
  const low = createNodeFsBridge(lower);
  await low.mkdir('/a/b', { recursive: true });
  await low.writeFile('/a/b/f', 'initial');
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const bridge = createNodeFsBridge(overlay);
  try {
    await bridge.truncate('/a/b/f', size);
    expect(await bridge.readFile('/a/b/f')).toEqual(Buffer.concat([Buffer.from('initial').subarray(0, size), Buffer.alloc(Math.max(0, size - 7))]));
    expect(await low.readFile('/a/b/f', 'utf8')).toBe('initial');
  } finally {
    await overlay.destroy(); await upper.destroy(); await memory.destroy(); await lower.destroy();
  }
});


test.each(['memory', 'quota', 'scope', 'mount', 'nested-quota', 'outer-quota'].flatMap(wrapper =>
  [1, 2, 4].flatMap(depth => Array.from({ length: depth + 3 }, (_, extra) => ({
    wrapper, depth, maxMetadataUnits: 2 * depth + 4 + extra,
  })))))(
  'truncate with $wrapper upper at depth $depth and metadata budget $maxMetadataUnits has no refusal effects',
  async ({ wrapper, depth, maxMetadataUnits }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const lower = createMemoryFuseFileSystem();
    const memory = createMemoryFuseFileSystem({ maxMetadataUnits });
    const quota = createQuotaFuseFileSystem(memory, wrapper === 'nested-quota' ? { maxFileBytes: 100 } : { maxBytes: 1048576 });
    const upper = wrapper === 'memory' ? memory
      : wrapper === 'nested-quota' ? createQuotaFuseFileSystem(quota, { maxBytes: 1048576 })
      : wrapper === 'scope' ? scopeFuseFileSystem(quota, () => {}, new AbortController().signal)
      : wrapper === 'mount' ? createMountFuseFileSystem([{ path: '/', core: quota, readOnly: false }]) : quota;
    const low = createNodeFsBridge(lower);
    const directory = '/d'.repeat(depth), path = directory + '/f';
    await low.mkdir(directory, { recursive: true });
    await low.writeFile(path, 'initial');
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    const fs = wrapper === 'outer-quota' ? createQuotaFuseFileSystem(overlay, { maxBytes: 1048576 }) : overlay;
    const bridge = createNodeFsBridge(fs);
    try {
      const before = await statFusePath(fs, '/');
      const fileBefore = await statFusePath(fs, path);
      clock.mockReturnValue(2000);
      let failure: unknown;
      try { await bridge.truncate(path, 1); } catch (error) { failure = error; }
      if (failure) {
        expect(failure).toMatchObject({ code: 'ENOSPC' });
        expect(await createNodeFsBridge(memory).readdir('/')).toEqual([]);
        expect(await statFusePath(fs, '/')).toMatchObject({ mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs });
        expect(await statFusePath(fs, path)).toMatchObject({ size: fileBefore.size, mtimeNs: fileBefore.mtimeNs, ctimeNs: fileBefore.ctimeNs });
        await low.writeFile(path, 'updated');
        expect(await bridge.readFile(path, 'utf8')).toBe('updated');
        await low.rename('/d', '/moved');
        expect(await bridge.readdir('/')).toEqual(['moved']);
      } else {
        expect(await bridge.readFile(path, 'utf8')).toBe('i');
        expect(await low.readFile(path, 'utf8')).toBe('initial');
      }
      // Enough metadata must continue to admit successful copy-up, including
      // the direct memory control at the original six-unit boundary.
      if (wrapper === 'memory' || maxMetadataUnits >= 3 * depth + 4) expect(failure).toBeUndefined();
    } finally {
      clock.mockRestore();
      if (fs !== overlay) await fs.destroy();
      await overlay.destroy();
      if (upper !== memory && upper !== quota) await upper.destroy();
      await quota.destroy(); await memory.destroy(); await lower.destroy();
    }
  });


test.each([
  { path: '/a/b/f', existing: '/a', budget: 10 },
  { path: '/f', existing: '/a/b/c', budget: 13 },
].flatMap(scenario => [false, true].flatMap(fileLimitOnly => [0, -1].map(offset => ({
  ...scenario, fileLimitOnly, budget: scenario.budget - (fileLimitOnly ? 2 : 0),
  maxMetadataUnits: scenario.budget - (fileLimitOnly ? 2 : 0) + offset,
})))))(
  'quota copy-up admits existing ancestry $existing at budget $maxMetadataUnits (file limit only: $fileLimitOnly)',
  async ({ path, existing, budget, maxMetadataUnits, fileLimitOnly }) => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1000);
    const lower = createMemoryFuseFileSystem(), memory = createMemoryFuseFileSystem({ maxMetadataUnits });
    const upper = createQuotaFuseFileSystem(memory, fileLimitOnly ? { maxFileBytes: 100 } : { maxBytes: 100 });
    const low = createNodeFsBridge(lower), high = createNodeFsBridge(memory);
    await low.mkdir('/a/b', { recursive: true });
    await low.writeFile(path, 'initial');
    await high.mkdir(existing, { recursive: true });
    const overlay = createOverlayFuseFileSystem({ lower, upper }), bridge = createNodeFsBridge(overlay);
    try {
      const before = await statFusePath(memory, existing), rootBefore = await statFusePath(memory, '/');
      clock.mockReturnValue(2000);
      if (maxMetadataUnits === budget) {
        await bridge.truncate(path, 1);
        expect(await bridge.readFile(path, 'utf8')).toBe('i');
      } else {
        await expect(bridge.truncate(path, 1)).rejects.toMatchObject({ code: 'ENOSPC' });
        expect(await high.readdir('/')).toEqual(['a']);
        expect(await high.readdir(existing)).toEqual([]);
        expect(await statFusePath(memory, existing)).toMatchObject({ mtimeNs: before.mtimeNs, ctimeNs: before.ctimeNs });
        expect(await statFusePath(memory, '/')).toMatchObject({ mtimeNs: rootBefore.mtimeNs, ctimeNs: rootBefore.ctimeNs });
        await low.writeFile(path, 'updated');
        expect(await bridge.readFile(path, 'utf8')).toBe('updated');
      }
    } finally {
      clock.mockRestore();
      await overlay.destroy(); await upper.destroy(); await memory.destroy(); await lower.destroy();
    }
  });
