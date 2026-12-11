import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

for (const overlay of [false, true]) for (const composed of [false, true]) {
  for (const nested of [false, true]) for (const mode of [0o755, 0o555]) {
    it(`copies directory mode ${mode.toString(8)} (overlay=${overlay}, composed=${composed}, nested=${nested})`, async () => {
      const lower = createMemoryFuseFileSystem();
      const upper = createMemoryFuseFileSystem();
      const core = overlay ? createOverlayFuseFileSystem({ lower, upper }) : lower;
      const quota = createQuotaFuseFileSystem(core, { maxBytes: 4096 });
      const scoped = scopeFuseFileSystem(quota, () => {}, new AbortController().signal, { creationMask: 0o077 });
      const fs = createNodeFsBridge(composed ? scoped : core);
      const seed = createNodeFsBridge(lower);
      const directory = nested ? '/source/nested' : '/source';
      try {
        await seed.mkdir(directory, { recursive: true });
        await seed.chmod('/source', 0o755);
        await seed.writeFile(`${directory}/file`, 'payload');
        await seed.chmod(`${directory}/file`, 0o444);
        await seed.chmod(directory, mode);

        await fs.cp('/source', '/parent/destination', { recursive: true });

        for (const root of ['/source', '/parent/destination']) {
          const copied = nested ? `${root}/nested` : root;
          expect(await fs.readFile(`${copied}/file`, 'utf8')).toBe('payload');
          expect((await fs.stat(`${copied}/file`)).mode & 0o7777).toBe(0o444);
          expect((await fs.stat(copied)).mode & 0o7777).toBe(mode);
          expect((await fs.stat(root)).mode & 0o7777).toBe(nested ? 0o755 : mode);
        }

        await fs.mkdir('/existing', { mode: 0o700 });
        await fs.cp('/source', '/existing', { recursive: true });
        expect((await fs.stat('/existing')).mode & 0o7777).toBe(0o700);
        expect(await fs.readFile(nested ? '/existing/nested/file' : '/existing/file', 'utf8')).toBe('payload');

        await fs.mkdir('/readonly');
        await fs.chmod('/readonly', 0o555);
        await expect(fs.cp('/source', '/readonly', { recursive: true })).rejects.toMatchObject({ code: 'EACCES' });
        expect((await fs.stat('/readonly')).mode & 0o7777).toBe(0o555);
        expect(await fs.readdir('/readonly')).toEqual([]);
      } finally {
        for (const view of [scoped, quota, ...(overlay ? [core] : []), upper, lower]) await view.destroy();
      }
    });
  }
}
