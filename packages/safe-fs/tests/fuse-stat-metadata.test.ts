import { setattrFusePath } from '../src/fs/fuse-path-mutations.js';
import { linkFusePath, removeFusePath, mkdirFusePath, rmdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} preserves native bigint metadata and birthtime on the retained inode`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/file", bytes("old"));
        await linkFusePath(memory, "/file", "/alias");
        const backing = memory;
        const core = wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : wrapper === "devices" ? createDeviceFuseFileSystem(backing) : backing;
        try {
            const entry = await core.lookup(core.root, bytes("file"));
            const alias = await core.lookup(core.root, bytes("alias"));
            const fh = await core.open(entry.ino);
            const attr = await core.getattr(entry.ino, fh);
            assert.equal(typeof attr.ino, "bigint");
            assert.equal(attr.ino, alias.attr.ino);
            assert.equal(attr.dev, 0n);
            assert.equal(typeof attr.identityDomain, "object");
            assert.equal(attr.identityDomain, alias.attr.identityDomain);
            assert.equal(attr.permissions, true);
            assert.equal(attr.filesystemType, "memory");
            assert.equal(attr.ioBlockSize, 65536n);
            assert.equal(attr.preferredIoBlockSize, 4096n);
            assert.equal(attr.uid, 0);
            assert.equal(attr.gid, 0);
            assert.equal(attr.nlink, 2n);
            assert.equal(typeof attr.birthtimeNs, "bigint");
            assert.equal(attr.birthtimeNs, attr.atimeNs);
            await removeFusePath(memory, "/file");
            await removeFusePath(memory, "/alias");
            await writeFuseFile(memory, "/file", bytes("replacement"));
            const retained = await core.getattr(entry.ino, fh);
            assert.equal(retained.ino, attr.ino);
            assert.equal(retained.birthtimeNs, attr.birthtimeNs);
            assert.equal(retained.nlink, 0n);
        }
        finally {
            await core.destroy();
            if (core !== backing)
                await backing.destroy();
        }
    });
}
test("native memory directory metadata counts live child directories", async () => {
    const memory = createMemoryFuseFileSystem();
    const core = memory;
    try {
        assert.equal((await core.getattr(core.root)).nlink, 2n);
        await mkdirFusePath(memory, "/child");
        await writeFuseFile(memory, "/file", bytes("x"));
        assert.equal((await core.getattr(core.root)).nlink, 3n);
        await rmdirFusePath(memory, "/child");
        assert.equal((await core.getattr(core.root)).nlink, 2n);
    }
    finally {
        await core.destroy();
    }
});
test("independent memory stores have distinct display identity domains", async () => {
    const first = createMemoryFuseFileSystem();
    const second = createMemoryFuseFileSystem();
    try {
        assert.notEqual((await first.getattr(first.root)).identityDomain, (await second.getattr(second.root)).identityDomain);
    }
    finally {
        await first.destroy();
        await second.destroy();
    }
});
test("native memory timestamps retain exact nanoseconds beyond millisecond precision", async () => {
    const memory = createMemoryFuseFileSystem();
    const core = memory;
    try {
        const file = await core.create!(core.root, bytes("file"), { flag: "wx" });
        await setattrFusePath(memory, "/file", { atimeNs: 123456789n, mtimeNs: -456789123n });
        const original = await core.getattr(file.ino, file.fh);
        assert.equal(original.atimeNs, 123456789n);
        assert.equal(original.mtimeNs, -456789123n);
        const changed = await core.setattr!(file.ino, { atimeNs: -123456789n, mtimeNs: 456789123n }, file.fh);
        assert.equal(changed.atimeNs, -123456789n);
        assert.equal(changed.mtimeNs, 456789123n);
        await core.setattr!(file.ino, { mtimeNs: 1700000000000000001n }, file.fh);
        const precise = await core.getattr(file.ino, file.fh);
        assert.equal(precise.mode, changed.mode);
        assert.equal(precise.mtimeNs, 1700000000000000001n);
        await assert.rejects(core.setattr!(file.ino, { mode: 0, mtimeNs: 1 as unknown as bigint }, file.fh), { code: "EINVAL" });
        assert.equal((await core.getattr(file.ino, file.fh)).mode, precise.mode);
    }
    finally {
        await core.destroy();
    }
});
