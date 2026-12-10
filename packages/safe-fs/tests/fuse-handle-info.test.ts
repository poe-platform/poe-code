import { removeFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const wrapper of ["memory", "scope", "mount", "devices", "readonly", "quota"] as const) {
    test(`${wrapper} observes the retained handle after its inode is unlinked`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/file", bytes("old"));
        const backing = memory;
        const core = wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : wrapper === "devices" ? createDeviceFuseFileSystem(backing)
                    : wrapper === "readonly" ? createReadOnlyFuseFileSystem(memory) : wrapper === "quota" ? createQuotaFuseFileSystem((memory), { maxBytes: 3 }) : backing;
        try {
            const entry = await core.lookup(core.root, bytes("file"));
            const fh = await core.open(entry.ino);
            await core.forget(entry.ino, 1);
            await removeFusePath(memory, "/file");
            assert.deepEqual(await core.fileInfo!(entry.ino, fh), { seekable: true, appendPosition: true });
            assert.equal(await core.probeRead!(entry.ino, fh), "ready");
            assert.equal(await core.seekEnd!(entry.ino, fh), 3n);
            assert.deepEqual(await core.read(entry.ino, fh, 0n, 3), bytes("old"));
            await core.release(entry.ino, fh);
            await assert.rejects(core.fileInfo!(entry.ino, fh), { code: "EBADF" });
            await assert.rejects(core.probeRead!(entry.ino, fh), { code: "EBADF" });
            await assert.rejects(core.seekEnd!(entry.ino, fh), { code: "EBADF" });
        }
        finally {
            await core.destroy();
            if (core !== backing)
                await backing.destroy();
        }
    });
}
test("device readiness does not consume bytes or grant access to write-only handles", async () => {
    const memory = createMemoryFuseFileSystem();
    const core = createDeviceFuseFileSystem(memory);
    try {
        for (const name of ["null", "zero", "random", "urandom"]) {
            const entry = await resolveFusePath(core, `/dev/${name}`);
            const fh = await core.open(entry.ino, { access: "write", special: "character" });
            assert.deepEqual(await core.fileInfo!(entry.ino, fh), { seekable: true, appendPosition: false });
            assert.equal(await core.probeRead!(entry.ino, fh), "ready");
            assert.equal(await core.seekEnd!(entry.ino, fh), 0n);
            await assert.rejects(core.read(entry.ino, fh, 0n, 1), { code: "EBADF" });
            await core.release(entry.ino, fh);
            await entry.forget();
        }
    }
    finally {
        await core.destroy();
        await memory.destroy();
    }
});
test("descriptor streams report their acquired handle semantics independently of file type", async () => {
    const memory = createMemoryFuseFileSystem();
    let readiness: "ready" | "blocked" | "unknown" = "blocked";
    let reads = 0;
    const source = { identity: {}, async getattr() { return { type: "file" as const, size: 42n }; },
        async access() { }, async open() {
            return {
                getattr: this.getattr,
                async fileInfo() { return { seekable: false }; },
                async probeRead() { return readiness; },
                async read() { reads++; return bytes("x"); }, async release() { },
            };
        },
    };
    const core = createDeviceFuseFileSystem(memory, { get: () => source, keys: () => [0] });
    try {
        const entry = await resolveFusePath(core, "/dev/fd/0");
        const fh = await core.open(entry.ino);
        assert.equal((await core.getattr(entry.ino, fh)).type, "file");
        assert.deepEqual(await core.fileInfo!(entry.ino, fh), { seekable: false });
        assert.equal(await core.probeRead!(entry.ino, fh), "blocked");
        readiness = "ready";
        assert.equal(await core.probeRead!(entry.ino, fh), "ready");
        assert.equal(reads, 0);
    }
    finally {
        await core.destroy();
        await memory.destroy();
    }
});
test("descriptor observation preserves missing provider support", async () => {
    const memory = createMemoryFuseFileSystem();
    const source = { identity: {}, async getattr() { return { type: "file" as const, size: 0n }; },
        async access() { }, async open() { return { getattr: this.getattr, async read() { throw new Error("must not consume"); }, async release() { } }; },
    };
    const core = createDeviceFuseFileSystem(memory, { get: () => source, keys: () => [0] });
    try {
        const entry = await resolveFusePath(core, "/dev/fd/0");
        const fh = await core.open(entry.ino);
        await assert.rejects(core.fileInfo!(entry.ino, fh), { code: "ENOTSUP" });
        await assert.rejects(core.seekEnd!(entry.ino, fh), { code: "ENOTSUP" });
        await assert.rejects(core.probeRead!(entry.ino, fh), { code: "ENOTSUP" });
    }
    finally {
        await core.destroy();
        await memory.destroy();
    }
});
for (const wrapper of ["scope", "mount", "devices"] as const) {
    test(`${wrapper} preserves missing backing readiness support`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/file", bytes("x"));
        const backing = memory;
        const source = { ...backing };
        delete source.probeRead;
        const core = wrapper === "scope" ? scopeFuseFileSystem(source, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: source, readOnly: false }])
                : createDeviceFuseFileSystem(source);
        try {
            const entry = await core.lookup(core.root, bytes("file"));
            const fh = await core.open(entry.ino);
            if (wrapper === "scope")
                assert.equal(core.probeRead, undefined);
            else
                await assert.rejects(core.probeRead!(entry.ino, fh), { code: "ENOTSUP" });
            assert.deepEqual(await core.read(entry.ino, fh, 0n, 1), bytes("x"));
        }
        finally {
            await core.destroy();
            await backing.destroy();
        }
    });
    for (const info of [{ seekable: 1 }, { seekable: false, wholeFile: 1 }]) test(`${wrapper} rejects malformed handle information ${JSON.stringify(info)} and readiness`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/file", bytes("x"));
        const backing = memory;
        const source = { ...backing, async fileInfo() { return info as never; },
            async probeRead() { return undefined as never; }, async seekEnd() { return -1n; } };
        const core = wrapper === "scope" ? scopeFuseFileSystem(source, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: source, readOnly: false }])
                : createDeviceFuseFileSystem(source);
        try {
            const entry = await core.lookup(core.root, bytes("file"));
            const fh = await core.open(entry.ino);
            await assert.rejects(core.fileInfo!(entry.ino, fh), { code: "EIO" });
            await assert.rejects(core.probeRead!(entry.ino, fh), { code: "EIO" });
            await assert.rejects(core.seekEnd!(entry.ino, fh), { code: "EIO" });
        }
        finally {
            await core.destroy();
            await backing.destroy();
        }
    });
    test(`${wrapper} drains an admitted probe on release and preserves local cancellation`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/file", bytes("x"));
        const backing = memory;
        let entered!: () => void, resume!: () => void;
        const ready = new Promise<void>(resolve => { entered = resolve; });
        const gate = new Promise<void>(resolve => { resume = resolve; });
        let probing = 0, releases = 0;
        const source = { ...backing, async probeRead() {
                if (++probing === 1) {
                    entered();
                    await gate;
                }
                return "ready" as const;
            }, async release(...args: Parameters<typeof backing.release>) { releases++; await backing.release(...args); } };
        const core = wrapper === "scope" ? scopeFuseFileSystem(source, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: source, readOnly: false }])
                : createDeviceFuseFileSystem(source);
        try {
            const entry = await core.lookup(core.root, bytes("file"));
            const first = await core.open(entry.ino), second = await core.open(entry.ino);
            const controller = new AbortController();
            const probe = core.probeRead!(entry.ino, first, { signal: controller.signal });
            await ready;
            controller.abort(false);
            const failed = assert.rejects(probe, error => error === false);
            const released = core.release(entry.ino, first);
            await Promise.resolve();
            assert.equal(releases, 0);
            assert.equal(await core.probeRead!(entry.ino, second), "ready");
            resume();
            await failed;
            await released;
            assert.equal(releases, 1);
            assert.deepEqual(await core.read(entry.ino, second, 0n, 1), bytes("x"));
        }
        finally {
            resume();
            await core.destroy();
            await backing.destroy();
        }
    });
}
