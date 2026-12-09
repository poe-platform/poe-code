import { mkdirFusePath, renameFusePath, rmdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile, readFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
const bytes = (text: string) => new TextEncoder().encode(text);
for (const wrapper of ["memory", "scope", "mount", "devices", "readonly", "quota", "overlay"] as const) {
    test(`${wrapper} retains a readonly directory descriptor for native SEEK_END`, async () => {
        const memory = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
        await mkdirFusePath(memory, "/directory");
        const backing = memory;
        const core = wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : wrapper === "devices" ? createDeviceFuseFileSystem(backing)
                    : wrapper === "readonly" ? createReadOnlyFuseFileSystem(memory) : wrapper === "quota" ? createQuotaFuseFileSystem((memory), { maxBytes: 1024 })
                        : wrapper === "overlay" ? createOverlayFuseFileSystem({ lower: memory, upper }) : backing;
        try {
            const entry = await core.lookup(core.root, bytes("directory"));
            const fh = await core.open(entry.ino, { access: "read" });
            await core.forget(entry.ino, 1);
            await renameFusePath(memory, "/directory", "/old");
            await rmdirFusePath(memory, "/old");
            await writeFuseFile(memory, "/directory", bytes("replacement"));
            assert.equal((await core.getattr(entry.ino, fh)).type, "directory");
            assert.deepEqual(await core.fileInfo!(entry.ino, fh), { seekable: false, appendPosition: false });
            assert.equal(await core.seekEnd!(entry.ino, fh), (1n << 63n) - 1n);
            await assert.rejects(core.read(entry.ino, fh, 0n, 1), { code: "EISDIR" });
            await assert.rejects(core.write!(entry.ino, fh, 0n, bytes("x")), { code: wrapper === "readonly" ? "EROFS" : "EBADF" });
            const controller = new AbortController();
            controller.abort(false);
            await assert.rejects(core.seekEnd!(entry.ino, fh, { signal: controller.signal }), error => error === false);
            await core.release(entry.ino, fh);
            await assert.rejects(core.seekEnd!(entry.ino, fh), { code: "EBADF" });
            assert.deepEqual(await readFuseFile(memory, "/directory"), bytes("replacement"));
        }
        finally {
            await core.destroy();
            await backing.destroy();
            await upper.destroy();
        }
    });
}
for (const access of ["write", "readwrite"] as const) {
    test(`memory refuses ${access} directory descriptors`, async () => {
        const memory = createMemoryFuseFileSystem();
        await mkdirFusePath(memory, "/directory");
        const core = memory;
        try {
            const entry = await core.lookup(core.root, bytes("directory"));
            await assert.rejects(core.open(entry.ino, { access }), { code: "EISDIR" });
        }
        finally {
            await core.destroy();
        }
    });
}
for (const offset of [0n, 9218868437227405312n, undefined]) {
    test(`overlay preserves backing directory SEEK_END ${String(offset)}`, async () => {
        const memory = createMemoryFuseFileSystem();
        const upper = createMemoryFuseFileSystem();
        await mkdirFusePath(memory, "/directory");
        const backing = memory;
        if (offset === undefined)
            delete backing.seekEnd;
        else
            backing.seekEnd = async () => offset;
        const core = createOverlayFuseFileSystem({ lower: memory, upper });
        try {
            const entry = await core.lookup(core.root, bytes("directory"));
            const fh = await core.open(entry.ino);
            if (offset === undefined)
                await assert.rejects(core.seekEnd!(entry.ino, fh), { code: "ENOTSUP" });
            else
                assert.equal(await core.seekEnd!(entry.ino, fh), offset);
        }
        finally {
            await core.destroy();
            await backing.destroy();
            await upper.destroy();
        }
    });
}
