import { symlinkFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createS3Transport, type S3Transport } from "../src/fs/s3/transport.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
import { compareFuseInodes, registerFuseIdentity, resolveFuseIdentity } from "../src/runtime-core.js";
for (const wrap of ["mount", "device", "scope", "readonly", "quota", "overlay"] as const)
    test(`native ${wrap} compares retained aliases without confusing route authority`, async () => {
        const shared = createMemoryFuseFileSystem(), distinct = createMemoryFuseFileSystem();
        await writeFuseFile(shared, "/file", Uint8Array.of(1));
        await symlinkFusePath(shared, "file", "/link");
        await writeFuseFile(distinct, "/file", Uint8Array.of(1));
        const backing = shared, other = distinct;
        const host = createMountFuseFileSystem([{ path: "/", core: createMemoryFuseFileSystem(), readOnly: false }, { path: "/first", core: shared, readOnly: false }, { path: "/alias", core: shared, readOnly: false }, { path: "/other", core: distinct, readOnly: false }]);
        const mount = host;
        const fs = wrap === "mount" ? mount : wrap === "device" ? createDeviceFuseFileSystem(mount)
            : wrap === "readonly" ? createReadOnlyFuseFileSystem(host) : wrap === "quota" ? createQuotaFuseFileSystem((host), { maxBytes: 100 })
                : wrap === "overlay" ? createOverlayFuseFileSystem({ upper: host, lower: createMemoryFuseFileSystem() }) : scopeFuseFileSystem(mount, () => { }, new AbortController().signal);
        try {
            const first = await resolveFusePath(fs, "/first/link", { followFinal: false });
            const alias = await resolveFusePath(fs, "/alias/link", { followFinal: false });
            const separate = await resolveFusePath(fs, "/other/file");
            assert.notEqual(first.ino, alias.ino);
            assert.equal(await fs.sameInode!(first.ino, alias.ino), true);
            assert.equal(await fs.sameInode!(first.ino, separate.ino), false);
            for (const reason of [false, null, 0, ""])
                await assert.rejects(fs.sameInode!(first.ino, alias.ino, { signal: AbortSignal.abort(reason) }), error => Object.is(error, reason));
            await first.forget();
            await assert.rejects(fs.sameInode!(first.ino, alias.ino), { code: "EBADF" });
            await alias.forget();
            await separate.forget();
        }
        finally {
            await fs.destroy();
            if (fs !== mount)
                await mount.destroy();
            await backing.destroy();
            await other.destroy();
        }
    });
test("independent remote cores retain unknown identity without owned HEAD proof", async () => {
    const service = new MockS3Client({ buckets: ["bucket"] });
    const backing = createS3Transport(service, service.capabilities);
    const transport: S3Transport = {
        ...backing,
        async headObject(...args) { return { ...await backing.headObject(...args) }; },
    };
    const first = createS3FuseFileSystem({ bucket: "bucket", transport }), alias = createS3FuseFileSystem({ bucket: "bucket", transport });
    await writeFuseFile(first, "/file", Uint8Array.of(1));
    const fs = createMountFuseFileSystem([
        { path: "/", core: createMemoryFuseFileSystem(), readOnly: false },
        { path: "/first", core: first, readOnly: false },
        { path: "/alias", core: alias, readOnly: false },
    ]);
    try {
        const left = await resolveFusePath(fs, "/first/file"), right = await resolveFusePath(fs, "/alias/file");
        assert.equal(await fs.sameInode!(left.ino, right.ino), undefined);
        assert.equal(await fs.sameInode!(left.ino, left.ino), true);
        await left.forget();
        await right.forget();
    }
    finally {
        await fs.destroy();
        await first.destroy();
        await alias.destroy();
    }
});
test("mount comparison does not dispatch a method whose getter cancels the operation", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", Uint8Array.of(1));
    const backing = memory, controller = new AbortController();
    let dispatched = false;
    const view = new Proxy(backing, { get(target, key) {
            if (key === "sameInode") {
                controller.abort(false);
                return async () => { dispatched = true; return true; };
            }
            return Reflect.get(target, key, target);
        } });
    const fs = createMountFuseFileSystem([
        { path: "/", core: view, readOnly: false }, { path: "/alias", core: view, readOnly: false },
    ]);
    try {
        const first = await resolveFusePath(fs, "/file"), alias = await resolveFusePath(fs, "/alias/file");
        await assert.rejects(fs.sameInode!(first.ino, alias.ino, { signal: controller.signal }), error => error === false);
        assert.equal(dispatched, false);
        await first.forget();
        await alias.forget();
    }
    finally {
        await fs.destroy();
        await backing.destroy();
    }
});
test("scoped comparison reads the backend method once and honors getter cancellation", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", Uint8Array.of(1));
    const backing = memory, compare = backing.sameInode!, controller = new AbortController();
    let reads = 0, dispatched = 0, cancel = false;
    Object.defineProperty(backing, "sameInode", { configurable: true, get() {
            reads++;
            if (cancel)
                controller.abort(false);
            return async (...args: Parameters<typeof compare>) => { dispatched++; return compare(...args); };
        } });
    const fs = scopeFuseFileSystem(backing, () => { }, controller.signal);
    try {
        const entry = await resolveFusePath(fs, "/file");
        assert.equal(await fs.sameInode!(entry.ino, entry.ino), true);
        assert.equal(reads, 1);
        assert.equal(dispatched, 1);
        cancel = true;
        await assert.rejects(fs.sameInode!(entry.ino, entry.ino), error => error === false);
        assert.equal(reads, 2);
        assert.equal(dispatched, 1);
        await entry.forget();
    }
    finally {
        await fs.destroy();
        await backing.destroy();
    }
});
test("scoped comparison validates retained tokens without a backend comparator", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", Uint8Array.of(1));
    const backing = memory;
    delete backing.sameInode;
    const fs = scopeFuseFileSystem(backing, () => { }, new AbortController().signal);
    try {
        const entry = await resolveFusePath(fs, "/file");
        assert.equal(await fs.sameInode!(entry.ino, fs.root), undefined);
        assert.equal(await fs.sameInode!(entry.ino, entry.ino), true);
        await entry.forget();
        await assert.rejects(fs.sameInode!(entry.ino, entry.ino), { code: "EBADF" });
    }
    finally {
        await fs.destroy();
        await backing.destroy();
    }
});
test("cross-view comparison validates each inode in its owning scope", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", Uint8Array.of(1));
    await writeFuseFile(memory, "/other", Uint8Array.of(2));
    const backing = memory, controller = new AbortController();
    const first = scopeFuseFileSystem(backing, () => { }, controller.signal);
    const second = scopeFuseFileSystem(backing, () => { }, controller.signal);
    try {
        const left = await resolveFusePath(first, "/file"), right = await resolveFusePath(second, "/file");
        const other = await resolveFusePath(second, "/other");
        assert.equal(await compareFuseInodes(first, left.ino, second, right.ino, {}), true);
        assert.equal(await compareFuseInodes(first, left.ino, second, other.ino, {}), false);
        for (const reason of [false, null, 0, ""])
            await assert.rejects(compareFuseInodes(first, left.ino, second, right.ino, { signal: AbortSignal.abort(reason) }), error => Object.is(error, reason));
        await left.forget();
        await assert.rejects(compareFuseInodes(first, left.ino, second, right.ino, {}), { code: "EBADF" });
        await right.forget();
        await other.forget();
    }
    finally {
        await first.destroy();
        await second.destroy();
        await backing.destroy();
    }
});

test("trusted host adapters prove cross-view identity through native mounts", async () => {
    const memory = createMemoryFuseFileSystem(), independent = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", Uint8Array.of(1));
    await writeFuseFile(independent, "/file", Uint8Array.of(1));
    const domain = {}, first = { ...memory }, second = { ...memory };
    for (const view of [first, second]) registerFuseIdentity(view, async (ino, options) => {
        await memory.getattr(ino, undefined, options);
        return { domain, node: ino, isolated: true };
    });
    const fs = createMountFuseFileSystem([
        { path: "/", core: first, readOnly: false },
        { path: "/alias", core: second, readOnly: false },
        { path: "/independent", core: independent, readOnly: false },
    ]);
    try {
        const left = await resolveFusePath(fs, "/file"), right = await resolveFusePath(fs, "/alias/file"), other = await resolveFusePath(fs, "/independent/file");
        assert.equal(await compareFuseInodes(fs, left.ino, fs, right.ino, {}), true);
        assert.equal(await compareFuseInodes(fs, left.ino, fs, other.ino, {}), false);
        await left.forget();
        await assert.rejects(compareFuseInodes(fs, left.ino, fs, right.ino, {}), { code: "EBADF" });
        await right.forget(); await other.forget();
    } finally { await fs.destroy(); await memory.destroy(); await independent.destroy(); }
});


test("trusted wrappers forward retained storage identity through the runtime entrypoint", async () => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", Uint8Array.of(1));
    await writeFuseFile(memory, "/other", Uint8Array.of(2));
    const controller = new AbortController();
    const scoped = scopeFuseFileSystem(memory, () => {}, controller.signal);
    const wrapped = { ...scoped };
    registerFuseIdentity(wrapped, (ino, options) => resolveFuseIdentity(scoped, ino, options));
    const first = await resolveFusePath(wrapped, "/file");
    const alias = await resolveFusePath(memory, "/file");
    const other = await resolveFusePath(memory, "/other");
    try {
        assert.equal(await compareFuseInodes(wrapped, first.ino, memory, alias.ino, {}), true);
        assert.equal(await compareFuseInodes(wrapped, first.ino, memory, other.ino, {}), false);
        await first.forget();
        await assert.rejects(compareFuseInodes(wrapped, first.ino, memory, alias.ino, {}), { code: "EBADF" });
        const retained = await resolveFusePath(wrapped, "/file");
        controller.abort(false);
        await assert.rejects(compareFuseInodes(wrapped, retained.ino, memory, alias.ino, {}), reason => reason === false);
        await retained.forget();
    } finally {
        await alias.forget();
        await other.forget();
        await scoped.destroy();
        await memory.destroy();
    }
});
