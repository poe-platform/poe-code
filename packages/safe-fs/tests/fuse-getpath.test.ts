import { mkdirFusePath, renameFusePath, rmdirFusePath } from '../src/fs/fuse-path-mutations.js';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { createMemoryFuseFileSystem } from '../src/fs/memory/index.js';
import { scopeFuseFileSystem } from '../src/fs/fuse-scoped.js';
import { createMountFuseFileSystem } from '../src/fs/mount/fuse.js';
import { createDeviceFuseFileSystem } from '../src/fs/devices/fuse.js';
import { resolveFusePath } from '../src/fs/fuse-runtime.js';
const bytes = (value: string) => new TextEncoder().encode(value);
for (const wrapper of ['memory', 'scope', 'mount', 'devices'] as const) {
    test(`${wrapper} observes retained directory spelling through ancestor rename and rejects deletion`, async () => {
        const memory = createMemoryFuseFileSystem();
        await mkdirFusePath(memory, '/parent/child', { recursive: true });
        const backing = memory;
        const core = wrapper === 'scope' ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === 'mount' ? createMountFuseFileSystem([{ path: '/', core: backing, readOnly: false }])
                : wrapper === 'devices' ? createDeviceFuseFileSystem(backing) : backing;
        try {
            const directory = await resolveFusePath(core, '/parent/child');
            const dh = await core.opendir(directory.ino);
            await directory.forget();
            assert.deepEqual((await core.getpath!(directory.ino)).bytes(), bytes('/parent/child'));
            await renameFusePath(memory, '/parent', '/moved');
            assert.deepEqual((await core.getpath!(directory.ino)).bytes(), bytes('/moved/child'));
            await rmdirFusePath(memory, '/moved/child');
            await assert.rejects(core.getpath!(directory.ino), { code: 'ENOENT' });
            await core.releasedir(directory.ino, dh);
            await assert.rejects(core.getpath!(directory.ino), { code: 'EBADF' });
        }
        finally {
            await core.destroy();
            if (core !== backing)
                await backing.destroy();
        }
    });
}
test('mount and device getpath preserve their own namespace and synthetic directories', async () => {
    const outer = createMemoryFuseFileSystem(), inner = createMemoryFuseFileSystem();
    await mkdirFusePath(inner, '/dir');
    const mount = createMountFuseFileSystem([{ path: '/', core: outer, readOnly: false }, { path: '/nested/mount', core: inner, readOnly: false }]);
    const core = createDeviceFuseFileSystem(mount, { get: () => undefined, keys: () => [] });
    try {
        for (const path of ['/', '/nested', '/nested/mount', '/nested/mount/dir', '/dev', '/dev/fd']) {
            const entry = await resolveFusePath(core, path);
            assert.deepEqual((await core.getpath!(entry.ino)).bytes(), bytes(path));
            await entry.forget();
        }
        const entry = await resolveFusePath(core, '/nested/mount/dir');
        await renameFusePath(inner, '/dir', '/renamed');
        assert.deepEqual((await core.getpath!(entry.ino)).bytes(), bytes('/nested/mount/renamed'));
    }
    finally {
        await core.destroy();
        await mount.destroy();
        await outer.destroy();
        await inner.destroy();
    }
});
