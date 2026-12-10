import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { linkFusePath } from "../src/fs/fuse-path-mutations.js";
import { toByteSource } from "../src/contracts/io.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const code = (expected: string) => (error: unknown) => (error as {
    code?: string;
}).code === expected;
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} atomic publication preserves requested hardlink identity and metadata`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const fs = wrapper === "memory" ? backing : wrapper === "scope"
            ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : createDeviceFuseFileSystem(backing);
        await writeFuseFile(fs, "/file", bytes("before"));
        await linkFusePath(fs, "/file", "/alias");
        const original = await fs.lookup(fs.root, bytes("file"));
        const fh = await fs.open(original.ino);
        const published = await fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), {
            expected: original.attr.revision!, preserveIdentity: true, mode: 0o640, atimeNs: 123456789n, mtimeNs: 987654321n,
        });
        assert.equal(published.ino, original.ino);
        assert.equal(published.attr.atimeNs, 123456789n);
        assert.equal(published.attr.mtimeNs, 987654321n);
        assert.equal(published.attr.mode! & 0o777, 0o640);
        assert.deepEqual(await fs.read(original.ino, fh, 0n, 20), bytes("after"));
        assert.deepEqual(await readFuseFile(fs, "/alias"), bytes("after"));
        await fs.release(original.ino, fh);
        await fs.forget(original.ino, 1);
        await fs.forget(published.ino, 1);
        await fs.destroy();
        if (fs !== backing)
            await backing.destroy();
    });
    test(`${wrapper} symlink publication compares the final entry and retains replaced handles`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const fs = wrapper === "memory" ? backing : wrapper === "scope"
            ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : createDeviceFuseFileSystem(backing);
        await writeFuseFile(fs, "/file", bytes("before"));
        const original = await fs.lookup(fs.root, bytes("file"));
        const fh = await fs.open(original.ino);
        const published = await fs.publishSymlink!(fs.root, bytes("file"), bytes("target"), { expected: original.attr.revision!, mtimeNs: 123456789n });
        assert.equal(published.attr.type, "symlink");
        assert.equal(published.attr.mtimeNs, 123456789n);
        assert.deepEqual(await fs.readlink(published.ino), bytes("target"));
        assert.deepEqual(await fs.read(original.ino, fh, 0n, 20), bytes("before"));
        await assert.rejects(fs.publishSymlink!(fs.root, bytes("file"), bytes("wrong"), { expected: original.attr.revision! }), code("EAGAIN"));
        assert.deepEqual(await fs.readlink(published.ino), bytes("target"));
        await fs.release(original.ino, fh);
        await fs.forget(original.ino, 1);
        await fs.forget(published.ino, 1);
        await fs.destroy();
        if (fs !== backing)
            await backing.destroy();
    });
}
test("invalid publication metadata refuses producer acquisition and preserves bytes", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    await writeFuseFile(fs, "/file", bytes("before"));
    const original = await fs.lookup(fs.root, bytes("file"));
    let acquired = false;
    const source = { [Symbol.asyncIterator]() { acquired = true; return (async function* () { yield bytes("wrong"); })(); } };
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source, { expected: original.attr.revision!, mtimeNs: 1 as unknown as bigint }), code("EINVAL"));
    assert.equal(acquired, false);
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("before"));
    await fs.forget(original.ino, 1);
    await fs.destroy();
});
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    for (const alias of [false, true])
        test(`${wrapper} publication snapshots backup independently of retained handles: alias=${alias}`, async () => {
            const backing = createMemoryFuseFileSystem();
            const fs = wrapper === "memory" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
                : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]) : createDeviceFuseFileSystem(backing);
            await writeFuseFile(fs, "/file", bytes("before"));
            if (alias)
                await linkFusePath(fs, "/file", "/alias");
            const original = await fs.lookup(fs.root, bytes("file"));
            const fh = await fs.open(original.ino, { access: "readwrite" });
            const published = await fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), {
                expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null },
            });
            const backup = await fs.lookup(fs.root, bytes("backup"));
            assert.notEqual(backup.ino, original.ino);
            assert.equal(backup.attr.nlink, 1n);
            assert.equal((await fs.getattr(original.ino, fh)).nlink, alias ? 1n : 0n);
            assert.notEqual(published.ino, original.ino);
            assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("before"));
            await fs.write!(original.ino, fh, 0n, bytes("mutate"));
            assert.deepEqual(await fs.read(original.ino, fh, 0n, 20), bytes("mutate"));
            assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("before"));
            if (alias)
                assert.deepEqual(await readFuseFile(fs, "/alias"), bytes("mutate"));
            assert.deepEqual(await readFuseFile(fs, "/file"), bytes("after"));
            await fs.release(original.ino, fh);
            await fs.forget(original.ino, 1);
            await fs.forget(backup.ino, 1);
            await fs.forget(published.ino, 1);
            await fs.destroy();
            if (fs !== backing)
                await backing.destroy();
        });
}
test("stale backup refuses the entire publication after producer mutation", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", bytes("before"));
    const original = await fs.lookup(fs.root, bytes("file"));
    const source = (async function* () { await writeFuseFile(fs, "/backup", bytes("racer")); yield bytes("after"); })();
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source, {
        expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null },
    }), { code: "EEXIST" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("before"));
    assert.deepEqual(await readFuseFile(fs, "/backup"), bytes("racer"));
    await fs.forget(original.ino, 1);
    await fs.destroy();
});
test("backup publication snapshots symlink identity and metadata without dereferencing", async () => {
    const fs = createMemoryFuseFileSystem();
    const original = await fs.symlink!(fs.root, bytes("file"), bytes("missing"));
    const published = await fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), {
        expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null },
    });
    const backup = await fs.lookup(fs.root, bytes("backup"));
    assert.notEqual(backup.ino, original.ino);
    assert.equal(backup.attr.type, "symlink");
    assert.equal(backup.attr.mode, original.attr.mode);
    assert.equal(backup.attr.mtimeNs, original.attr.mtimeNs);
    assert.deepEqual(await fs.readlink(backup.ino), bytes("missing"));
    assert.deepEqual(await fs.readlink(original.ino), bytes("missing"));
    assert.equal((await fs.getattr(original.ino)).nlink, 0n);
    await fs.forget(original.ino, 1);
    await fs.forget(backup.ino, 1);
    await fs.forget(published.ino, 1);
    await fs.destroy();
});
test("source mutation while producing replacement refuses both publications", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", bytes("before"));
    const original = await fs.lookup(fs.root, bytes("file"));
    const fh = await fs.open(original.ino, { access: "readwrite" });
    const source = (async function* () { await fs.write!(original.ino, fh, 0n, bytes("racing")); yield bytes("after"); })();
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source, {
        expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null },
    }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("racing"));
    await assert.rejects(fs.lookup(fs.root, bytes("backup")), { code: "ENOENT" });
    await fs.release(original.ino, fh);
    await fs.forget(original.ino, 1);
    await fs.destroy();
});
test("backup allocation failure preserves names and releases unpublished snapshot storage", async () => {
    const fs = createMemoryFuseFileSystem({ maxBytes: 16 });
    await writeFuseFile(fs, "/file", bytes("before"));
    const original = await fs.lookup(fs.root, bytes("file"));
    await assert.rejects(fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), {
        expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("backup"), expected: null },
    }), { code: "ENOSPC" });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("before"));
    await assert.rejects(fs.lookup(fs.root, bytes("backup")), { code: "ENOENT" });
    const published = await fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), { expected: original.attr.revision! });
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("after"));
    await fs.forget(original.ino, 1);
    await fs.forget(published.ino, 1);
    await fs.destroy();
});

for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    for (const operation of ["publish", "publishSymlink", "link"] as const) {
        for (const symlink of [false, true]) test(`${wrapper} ${operation} displaces the original ${symlink ? "symlink" : "file"} inode into its backup`, async () => {
            const backing = createMemoryFuseFileSystem();
            const fs = wrapper === "memory" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => {}, new AbortController().signal)
                : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]) : createDeviceFuseFileSystem(backing);
            if (symlink) {
                const entry = await fs.symlink!(fs.root, bytes("file"), bytes("missing"));
                await fs.forget(entry.ino, 1);
            } else await writeFuseFile(fs, "/file", bytes("before"));
            await linkFusePath(fs, "/file", "/alias");
            await writeFuseFile(fs, "/source", bytes("after"));
            const original = await fs.lookup(fs.root, bytes("file"));
            const source = await fs.lookup(fs.root, bytes("source"));
            const options = { expected: original.attr.revision!, backup: { parent: fs.root, name: bytes("saved"), expected: null, rename: true } };
            const published = operation === "publish" ? await fs.publish!(fs.root, bytes("file"), toByteSource(bytes("after")), options)
                : operation === "publishSymlink" ? await fs.publishSymlink!(fs.root, bytes("file"), bytes("source"), options)
                    : await fs.link!(source.ino, fs.root, bytes("file"), options);
            const saved = await fs.lookup(fs.root, bytes("saved"));
            assert.equal(await fs.sameInode!(original.ino, saved.ino), true);
            assert.equal(saved.attr.nlink, 2n);
            if (symlink) assert.deepEqual(await fs.readlink(saved.ino), bytes("missing"));
            else {
                await writeFuseFile(fs, "/alias", bytes("changed"));
                assert.deepEqual(await readFuseFile(fs, "/saved"), bytes("changed"));
            }
            assert.deepEqual(await readFuseFile(fs, "/file"), bytes("after"));
            for (const entry of [saved, published, source, original]) await fs.forget(entry.ino, 1);
            await fs.destroy();
            if (fs !== backing) await backing.destroy();
        });
    }
}
test("displacement rejects contradictory mode or stale guards before acquiring content", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/file", bytes("before"));
    const original = await fs.lookup(fs.root, bytes("file"));
    const backup = { parent: fs.root, name: bytes("saved"), expected: null, rename: true };
    let acquired = 0;
    const source = { [Symbol.asyncIterator]() { acquired++; return toByteSource(bytes("after"))[Symbol.asyncIterator](); } };
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source, { expected: original.attr.revision!, preserveIdentity: true, backup }), code("EINVAL"));
    await writeFuseFile(fs, "/file", bytes("changed"));
    await assert.rejects(fs.publish!(fs.root, bytes("file"), source, { expected: original.attr.revision!, backup }), code("EAGAIN"));
    assert.equal(acquired, 0);
    await assert.rejects(fs.lookup(fs.root, bytes("saved")), code("ENOENT"));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("changed"));
    await fs.forget(original.ino, 1); await fs.destroy();
});

test("displacement keeps both directory pins until a stream commits", async () => {
    const fs = createMemoryFuseFileSystem();
    const parent = await fs.mkdir!(fs.root, bytes("target"), 0o700);
    const backupParent = await fs.mkdir!(fs.root, bytes("backups"), 0o700);
    await writeFuseFile(fs, "/target/file", bytes("before"));
    const original = await fs.lookup(parent.ino, bytes("file"));
    const source = (async function* () {
        await fs.forget(parent.ino, 1); await fs.forget(backupParent.ino, 1);
        yield bytes("after");
    })();
    const published = await fs.publish!(parent.ino, bytes("file"), source, { expected: original.attr.revision!,
        backup: { parent: backupParent.ino, name: bytes("saved"), expected: null, rename: true } });
    assert.deepEqual(await readFuseFile(fs, "/backups/saved"), bytes("before"));
    assert.deepEqual(await readFuseFile(fs, "/target/file"), bytes("after"));
    for (const entry of [published, original]) await fs.forget(entry.ino, 1);
    await fs.destroy();
});
