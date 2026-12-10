import { removeFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile, readFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} append receipts identify each write's end across concurrent handles`, async () => {
        const memory = createMemoryFuseFileSystem();
        await writeFuseFile(memory, "/file", bytes("old"));
        const backing = memory;
        const controller = new AbortController();
        const core = wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, controller.signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : wrapper === "devices" ? createDeviceFuseFileSystem(backing) : backing;
        try {
            const entry = await core.lookup(core.root, bytes("file"));
            const first = await core.open(entry.ino, { access: "readwrite" });
            const second = await core.open(entry.ino, { access: "readwrite" });
            await core.forget(entry.ino, 1);
            await removeFusePath(memory, "/file");
            const receipts = await Promise.all([
                core.append!(entry.ino, first, bytes("a")),
                core.append!(entry.ino, second, bytes("bb")),
                core.append!(entry.ino, first, bytes("ccc")),
            ]);
            assert.deepEqual(receipts, [
                { count: 1, position: 4n }, { count: 2, position: 6n }, { count: 3, position: 9n },
            ]);
            await core.setattr!(entry.ino, { size: 1n }, second);
            assert.deepEqual(receipts[0], { count: 1, position: 4n });
            assert.deepEqual(await core.append!(entry.ino, first, bytes("d")), { count: 1, position: 2n });
            assert.deepEqual(await core.read(entry.ino, second, 0n, 10), bytes("od"));
        }
        finally {
            await core.destroy();
            if (core !== backing)
                await backing.destroy();
        }
    });
}
test("scoped append preserves the settled receipt when cancellation arrives after mutation", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("old"));
    const backing = memory;
    const controller = new AbortController();
    const core = scopeFuseFileSystem({ ...backing, async append(...args) {
            const receipt = await backing.append!(...args);
            controller.abort("cancelled");
            return receipt;
        } }, () => { }, controller.signal);
    try {
        const entry = await core.lookup(core.root, bytes("file"));
        const fh = await core.open(entry.ino, { access: "write" });
        assert.deepEqual(await core.append!(entry.ino, fh, bytes("!")), { count: 1, position: 4n });
        assert.deepEqual(await readFuseFile(memory, "/file"), bytes("old!"));
    }
    finally {
        await core.destroy();
        await backing.destroy();
    }
});
test("unseekable device append returns settled progress without a fabricated position", async () => {
    const memory = createMemoryFuseFileSystem();
    const core = createDeviceFuseFileSystem(memory);
    try {
        const entry = await resolveFusePath(core, "/dev/null");
        const fh = await core.open(entry.ino, { access: "write", special: "character" });
        assert.deepEqual(await core.append!(entry.ino, fh, bytes("discard")), { count: 7 });
        await core.release(entry.ino, fh);
        await entry.forget();
    }
    finally {
        await core.destroy();
        await memory.destroy();
    }
});
test("descriptor device preserves each actual append receipt when another writer finishes first", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", bytes("old"));
    const backing = memory;
    const entry = await backing.lookup(backing.root, bytes("file"));
    const fh = await backing.open(entry.ino, { access: "write" });
    let first!: () => void, release!: () => void;
    const appended = new Promise<void>(resolve => { first = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    let calls = 0;
    const source = { identity: {},
        async getattr() { return entry.attr; }, async access() { },
        async open() {
            return {
                getattr: this.getattr,
                async read() { throw new Error("write only"); }, async release() { },
                async append(value: Uint8Array) {
                    const receipt = await backing.append!(entry.ino, fh, value);
                    if (++calls === 1) {
                        first();
                        await held;
                    }
                    return receipt;
                },
            };
        },
    };
    const core = createDeviceFuseFileSystem(backing, { get: () => source, keys: () => [3] });
    try {
        const descriptor = await resolveFusePath(core, "/dev/fd/3");
        const one = await core.open(descriptor.ino, { access: "write" });
        const two = await core.open(descriptor.ino, { access: "write" });
        const pending = core.append!(descriptor.ino, one, bytes("a"));
        await appended;
        assert.deepEqual(await core.append!(descriptor.ino, two, bytes("bb")), { count: 2, position: 6n });
        release();
        assert.deepEqual(await pending, { count: 1, position: 4n });
        await core.release(descriptor.ino, one);
        await core.release(descriptor.ino, two);
        await descriptor.forget();
    }
    finally {
        release();
        await core.destroy();
        await backing.release(entry.ino, fh);
        await backing.forget(entry.ino, 1);
        await backing.destroy();
    }
});
