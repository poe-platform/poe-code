import { expect, it } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { createOverlayFuseFileSystem } from '../src/fs/overlay/fuse.js';
import { createMountFuseFileSystem } from '../src/fs/mount/fuse.js';
import { createQuotaFuseFileSystem } from '../src/fs/quota/fuse.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { createNodeFsBridge } from '../src/node/filesystem.js';

for (const overlay of [false, true]) for (const composed of [false, true]) {
  for (const [sourceMode, targetMode] of [[0o755, 0o644], [0o640, 0o600], [0o600, 0o755]]) {
    it(`copies mode ${sourceMode} over ${targetMode}, preserving hardlinks (overlay=${overlay}, composed=${composed})`, async () => {
      const lower = createMemoryFuseFileSystem();
      const upper = createMemoryFuseFileSystem();
      const core = overlay ? createOverlayFuseFileSystem({ lower, upper }) : lower;
      const mounted = createMountFuseFileSystem([{ path: '/', core, readOnly: false }]);
      const quota = createQuotaFuseFileSystem(mounted, { maxBytes: 4096 });
      const scoped = scopeFuseFileSystem(quota, () => {}, new AbortController().signal, { creationMask: 0o077 });
      const fs = createNodeFsBridge(composed ? scoped : core);
      try {
        await fs.writeFile('/source', 'exact source bytes\n');
        await fs.chmod('/source', sourceMode!);
        await fs.writeFile('/target', 'old destination with longer contents');
        await fs.chmod('/target', targetMode!);
        await fs.link('/target', '/alias');
        const before = await fs.stat('/target');

        await fs.copyFile('/source', '/target');

        for (const path of ['/target', '/alias']) {
          expect(await fs.readFile(path, 'utf8')).toBe('exact source bytes\n');
          const after = await fs.stat(path);
          expect(after.ino).toBe(before.ino);
          expect(after.dev).toBe(before.dev);
          expect(after.nlink).toBe(2);
          expect(after.mode & 0o7777).toBe(sourceMode);
        }
        await fs.copyFile('/source', '/new');
        expect(await fs.readFile('/new', 'utf8')).toBe('exact source bytes\n');
        expect((await fs.stat('/new')).mode & 0o7777).toBe(sourceMode);
      } finally {
        await scoped.destroy();
        await quota.destroy();
        await mounted.destroy();
        await core.destroy();
        await upper.destroy();
        await lower.destroy();
      }
    });
  }
}
