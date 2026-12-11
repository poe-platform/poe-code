import { describe, expect, it } from 'vitest';
import { FsError } from '../src/contracts/errors.js';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/index.js';
import { createMountFuseFileSystem } from '../src/fs/mount/index.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/index.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';
import { openFuseFile } from '../src/fs/fuse-runtime.js';

for (const overlay of ['none', 'upper', 'lower']) for (const composed of [false, true]) {
  describe(`cp hardlinks (overlay=${overlay}, composed=${composed})`, () => {
    async function fixture() {
      const lower = createMemoryFuseFileSystem();
      const upper = createMemoryFuseFileSystem();
      const root = createMemoryFuseFileSystem();
      const base = overlay !== 'none' ? createOverlayFuseFileSystem({ lower, upper }) : lower;
      const mounted = createMountFuseFileSystem([
        { path: '/', core: root, readOnly: false },
        { path: '/mnt', core: base, readOnly: false },
      ]);
      const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 1024 });
      const scoped = scopeFuseFileSystem(quota, () => {}, new AbortController().signal);
      const core = composed ? scoped : base;
      const cwd = composed ? '/mnt' : '/';
      const bridge = createNodeFsBridge(core, { cwd });
      const seed = createNodeFsBridge(overlay === 'upper' ? upper : lower);
      await seed.mkdir('/source');
      await seed.mkdir('/destination');
      await seed.writeFile('/source/file', 'new');
      await seed.writeFile('/destination/file', 'old');
      await seed.link('/destination/file', '/alias');
      const reader = await openFuseFile(core, `${cwd}/destination/file`, { flag: 'r' });
      return { core, bridge, reader, async close() {
        await reader.release();
        for (const fs of [scoped, quota, mounted, ...(overlay !== 'none' ? [base] : []), root, upper, lower]) await fs.destroy();
      } };
    }

    for (const recursive of [false, true]) for (const mode of [0, 1]) {
      it(`replaces the destination while preserving its aliases and handles (recursive=${recursive}, mode=${mode})`, async () => {
        const { core, bridge, reader, close } = await fixture();
        try {
          const before = await bridge.stat('alias');
          expect(before.nlink).toBe(2);
          await bridge.cp(recursive ? 'source' : 'source/file', recursive ? 'destination' : 'destination/file', { recursive, mode });
          expect(await bridge.readFile('destination/file', 'utf8')).toBe('new');
          expect(await bridge.readFile('alias', 'utf8')).toBe('old');
          expect(await core.read(reader.ino, reader.fh, 0n, 10)).toEqual(new TextEncoder().encode('old'));
          expect((await core.getattr(reader.ino, reader.fh)).nlink).toBe(1n);
          expect((await bridge.stat('alias')).nlink).toBe(1);
          expect((await bridge.stat('alias')).ino).toBe(before.ino);
          expect((await bridge.stat('destination/file')).nlink).toBe(1);
          expect((await bridge.stat('destination/file')).ino).not.toBe(before.ino);
        } finally { await close(); }
      });
    }

    for (const errorOnExist of [false, true]) {
      it(`preserves existing destinations with force:false (errorOnExist=${errorOnExist})`, async () => {
        const { core, bridge, reader, close } = await fixture();
        try {
          const copying = bridge.cp('source/file', 'destination/file', { force: false, errorOnExist });
          if (errorOnExist) await expect(copying).rejects.toMatchObject({ code: 'EEXIST' });
          else await copying;
          expect(await bridge.readFile('destination/file', 'utf8')).toBe('old');
          expect(await bridge.readFile('alias', 'utf8')).toBe('old');
          expect((await core.getattr(reader.ino, reader.fh)).nlink).toBe(2n);
        } finally { await close(); }
      });
    }

    for (const force of [false, true]) for (const target of ['source/file', 'source-alias']) {
      it(`rejects source identity before overwrite decisions (force=${force}, target=${target})`, async () => {
        const { bridge, close } = await fixture();
        try {
          await bridge.link('source/file', 'source-alias');
          await expect(bridge.cp('source/file', target, { force })).rejects.toMatchObject({ code: 'EINVAL' });
          expect(await bridge.readFile('source/file', 'utf8')).toBe('new');
          expect(await bridge.readFile('source-alias', 'utf8')).toBe('new');
          expect((await bridge.stat('source/file')).nlink).toBe(2);
        } finally { await close(); }
      });
    }

    it('keeps copyFile in-place identity behavior', async () => {
      const { core, bridge, reader, close } = await fixture();
      try {
        if (overlay === 'lower') {
          await expect(bridge.copyFile('source/file', 'destination/file')).rejects.toMatchObject({ code: 'ENOTSUP' });
          expect(await bridge.readFile('alias', 'utf8')).toBe('old');
          expect(await core.read(reader.ino, reader.fh, 0n, 10)).toEqual(new TextEncoder().encode('old'));
          expect((await core.getattr(reader.ino, reader.fh)).nlink).toBe(2n);
          return;
        }
        await bridge.copyFile('source/file', 'destination/file');
        expect(await bridge.readFile('alias', 'utf8')).toBe('new');
        expect(await core.read(reader.ino, reader.fh, 0n, 10)).toEqual(new TextEncoder().encode('new'));
        expect((await core.getattr(reader.ino, reader.fh)).nlink).toBe(2n);
      } finally { await close(); }
    });
  });
}

it('rejects a destination revision changed before conditional unlink', async () => {
  const core = createMemoryFuseFileSystem();
  const seed = createNodeFsBridge(core);
  await seed.writeFile('/source', 'new');
  await seed.writeFile('/destination', 'old');
  await seed.link('/destination', '/alias');
  let removals = 0;
  const bridge = createNodeFsBridge({ ...core, async unlink(parent, name, options) {
    removals++;
    expect(options?.expected).toBeDefined();
    await seed.writeFile('/destination', 'concurrent');
    return core.unlink!(parent, name, options);
  } });
  try {
    await expect(bridge.cp('/source', '/destination')).rejects.toMatchObject({ code: 'EAGAIN' });
    expect(removals).toBe(1);
    expect(await seed.readFile('/destination', 'utf8')).toBe('concurrent');
    expect(await seed.readFile('/alias', 'utf8')).toBe('concurrent');
  } finally { await core.destroy(); }
});

it('does not retry an unsupported conditional unlink without its guard', async () => {
  const core = createMemoryFuseFileSystem();
  const seed = createNodeFsBridge(core);
  await seed.writeFile('/source', 'new');
  await seed.writeFile('/destination', 'old');
  let removals = 0;
  const bridge = createNodeFsBridge({ ...core, async unlink(_parent, _name, options) {
    removals++;
    expect(options?.expected).toBeDefined();
    throw new FsError('ENOTSUP');
  } });
  try {
    await expect(bridge.cp('/source', '/destination')).rejects.toMatchObject({ code: 'ENOTSUP' });
    expect(removals).toBe(1);
    expect(await seed.readFile('/destination', 'utf8')).toBe('old');
  } finally { await core.destroy(); }
});

it('uses the retained parent removal capability rather than the file revision', async () => {
  const core = createMemoryFuseFileSystem();
  const seed = createNodeFsBridge(core);
  await seed.writeFile('/source', 'new');
  await seed.writeFile('/destination', 'old');
  await seed.link('/destination', '/alias');
  const reader = await openFuseFile(core, '/destination', { flag: 'r' });
  let removals = 0;
  const bridge = createNodeFsBridge({ ...core,
    async getattr(ino, fh, options) {
      const attr = await core.getattr(ino, fh, options);
      return attr.type === 'directory' ? { ...attr, conditionalRemoval: false } : attr;
    },
    async unlink(parent, name, options) {
      removals++;
      if (options?.expected !== undefined) throw new FsError('ENOTSUP');
      return core.unlink!(parent, name, options);
    },
  });
  try {
    await bridge.cp('/source', '/destination');
    expect(removals).toBe(1);
    expect(await seed.readFile('/destination', 'utf8')).toBe('new');
    expect(await seed.readFile('/alias', 'utf8')).toBe('old');
    expect(await core.read(reader.ino, reader.fh, 0n, 10)).toEqual(new TextEncoder().encode('old'));
    expect((await core.getattr(reader.ino, reader.fh)).nlink).toBe(1n);
  } finally { await reader.release(); await core.destroy(); }
});

it('refuses to overwrite an entry created between removal and exclusive creation', async () => {
  const core = createMemoryFuseFileSystem();
  const seed = createNodeFsBridge(core);
  await seed.writeFile('/source', 'new');
  await seed.writeFile('/destination', 'old');
  await seed.link('/destination', '/alias');
  const bridge = createNodeFsBridge({ ...core, async unlink(parent, name, options) {
    await core.unlink!(parent, name, options);
    await seed.link('/source', '/destination');
  } });
  try {
    await expect(bridge.cp('/source', '/destination')).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await seed.readFile('/source', 'utf8')).toBe('new');
    expect(await seed.readFile('/destination', 'utf8')).toBe('new');
    expect(await seed.readFile('/alias', 'utf8')).toBe('old');
  } finally { await core.destroy(); }
});

it('creates in the retained destination parent when its pathname is replaced', async () => {
  const core = createMemoryFuseFileSystem();
  const seed = createNodeFsBridge(core);
  await seed.mkdir('/directory');
  await seed.writeFile('/source', 'new');
  await seed.writeFile('/directory/file', 'old');
  const bridge = createNodeFsBridge({ ...core, async unlink(parent, name, options) {
    await core.unlink!(parent, name, options);
    await seed.rename('/directory', '/retained');
    await seed.mkdir('/directory');
    await seed.writeFile('/directory/file', 'unrelated');
  } });
  try {
    await bridge.cp('/source', '/directory/file');
    expect(await seed.readFile('/retained/file', 'utf8')).toBe('new');
    expect(await seed.readFile('/directory/file', 'utf8')).toBe('unrelated');
  } finally { await core.destroy(); }
});

it('refuses replacement when distinct inode identity cannot be established', async () => {
  const core = createMemoryFuseFileSystem();
  const seed = createNodeFsBridge(core);
  await seed.writeFile('/source', 'new');
  await seed.writeFile('/destination', 'old');
  const bridge = createNodeFsBridge({ ...core, sameInode: async () => undefined });
  try {
    await expect(bridge.cp('/source', '/destination')).rejects.toMatchObject({ code: 'ENOTSUP' });
    expect(await seed.readFile('/destination', 'utf8')).toBe('old');
  } finally { await core.destroy(); }
});
