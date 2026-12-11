import { readFuseDirectory } from "../src/fs/fuse-runtime.js";
import { statFusePath } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { mkdirFusePath, removeFusePath, renameFusePath, linkFusePath, symlinkFusePath, setattrFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, writeFuseFile, readlinkFusePath } from "../src/fs/fuse-runtime.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { FsError } from "../src/contracts/errors.js";
const bytes = (value: string) => new TextEncoder().encode(value);
const code = (expected: string) => (error: unknown) => (error as {
    code?: string;
}).code === expected;
test("direct FUSE path mutations preserve symlink and retained inode semantics", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    await mkdirFusePath(fs, "/a/b/c", { recursive: true });
    await writeFuseFile(fs, "/a/b/c/file", bytes("original"));
    await symlinkFusePath(fs, bytes("b/c"), "/a/link");
    await renameFusePath(fs, "/a/link/file", "/a/moved");
    await linkFusePath(fs, "/a/moved", "/a/alias");
    await setattrFusePath(fs, "/a/alias", { size: 3n });
    assert.deepEqual(await readFuseFile(fs, "/a/moved"), bytes("ori"));
    assert.equal(await readlinkFusePath(fs, "/a/link"), "b/c");
    await removeFusePath(fs, "/a/link", { recursive: true });
    assert.equal((await statFusePath(memory, "/a/b/c")).type, "directory");
    await removeFusePath(fs, "/a", { recursive: true });
    await assert.rejects(statFusePath(memory, "/a"), code("ENOENT"));
    await fs.destroy();
});
test("rename to a missing trailing-slash destination requires a directory source", async () => {
    const fs = createMemoryFuseFileSystem();
    try {
        await writeFuseFile(fs, "/file", bytes("unchanged"));
        await mkdirFusePath(fs, "/directory");
        await symlinkFusePath(fs, "/directory", "/link");
        for (const source of ["/file", "/link"]) {
            for (const destination of ["/missing/", "/missing//"]) {
                await assert.rejects(renameFusePath(fs, source, destination), {
                    code: "ENOTDIR", syscall: "rename", path: source, dest: destination
                });
            }
        }
        await assert.rejects(renameFusePath(fs, "/file", "/absent/missing/"), code("ENOENT"));
        assert.deepEqual(await readFuseFile(fs, "/file"), bytes("unchanged"));
        assert.equal(await readlinkFusePath(fs, "/link"), "/directory");
        await assert.rejects(statFusePath(fs, "/missing"), code("ENOENT"));
        await renameFusePath(fs, "/directory", "/missing/");
        assert.equal((await statFusePath(fs, "/missing")).type, "directory");
    } finally { await fs.destroy(); }
});
test("recursive mkdir returns the first created byte path and reports existing trees without a creation", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const first = await mkdirFusePath(fs, "/a/b/c", { recursive: true });
    assert.deepEqual(first?.bytes(), bytes("/a"));
    assert.equal(await mkdirFusePath(fs, "/a/b/c", { recursive: true }), undefined);
    const next = await mkdirFusePath(fs, "/a/b/d/e", { recursive: true });
    assert.deepEqual(next?.bytes(), bytes("/a/b/d"));
    assert.equal(await mkdirFusePath(fs, "/plain"), undefined);
    await fs.destroy();
});
test("mkdir preserves omitted modes through a scope and masks each recursive directory", async () => {
    const memory = createMemoryFuseFileSystem();
    const scoped = scopeFuseFileSystem(memory, () => {}, new AbortController().signal, { creationMask: 0o077 });
    try {
        await mkdirFusePath(scoped, "/default/nested", { recursive: true });
        for (const path of ["/default", "/default/nested"])
            assert.equal((await statFusePath(memory, path)).mode! & 0o777, 0o700);
        for (const mode of [0o755, 0o777]) {
            await mkdirFusePath(scoped, `/explicit-${mode}/nested`, { mode, recursive: true });
            for (const path of [`/explicit-${mode}`, `/explicit-${mode}/nested`])
                assert.equal((await statFusePath(memory, path)).mode! & 0o777, mode);
        }
        await mkdirFusePath(memory, "/unscoped");
        assert.equal((await statFusePath(memory, "/unscoped")).mode! & 0o777, 0o777);
    } finally { await scoped.destroy(); await memory.destroy(); }
});
test("recursive removal restarts directory pages after mutations and never calls trash", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    await mkdirFusePath(fs, "/tree/sub", { recursive: true });
    for (let i = 0; i < 140; i++)
        await writeFuseFile(fs, `/tree/sub/${i}`, bytes("x"));
    await removeFusePath(fs, "/tree", { recursive: true });
    await assert.rejects(statFusePath(memory, "/tree"), code("ENOENT"));
    await fs.destroy();
});
test("ordinary removal does not require conditional deletion support", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory;
    await mkdirFusePath(memory, "/tree/sub", { recursive: true });
    await writeFuseFile(memory, "/tree/sub/file", bytes("data"));
    await writeFuseFile(memory, "/file", bytes("data"));
    const fs = new Proxy(backing, { get(target, property) {
            if (property === "unlink" || property === "rmdir")
                return async (...args: Parameters<NonNullable<typeof target.unlink>>) => {
                    if (args[2]?.expected !== undefined)
                        throw new FsError("ENOTSUP");
                    return target[property]!(...args);
                };
            const value: unknown = Reflect.get(target, property);
            return typeof value === "function" ? value.bind(target) : value;
        } });
    try {
        const retained = await backing.lookup(backing.root, bytes("file"));
        try {
            await assert.rejects(removeFusePath(fs, "/file", { expected: retained.attr.revision! }), code("ENOTSUP"));
            assert.deepEqual(await readFuseFile(memory, "/file"), bytes("data"));
        }
        finally {
            await backing.forget(retained.ino, 1);
        }
        await removeFusePath(fs, "/file");
        await removeFusePath(fs, "/tree", { recursive: true });
        assert.deepEqual(await readFuseDirectory(memory, "/"), []);
    }
    finally {
        await backing.destroy();
    }
});
test("recursive mkdir traverses symlinks before dotdot and creates missing prefixes", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    await mkdirFusePath(fs, "/new/child/../peer", { recursive: true });
    assert.equal((await statFusePath(memory, "/new/child")).type, "directory");
    assert.equal((await statFusePath(memory, "/new/peer")).type, "directory");
    await mkdirFusePath(fs, "/other/nested", { recursive: true });
    await symlinkFusePath(fs, "/other/nested", "/new/link");
    await mkdirFusePath(fs, "/new/link/../sibling", { recursive: true });
    assert.equal((await statFusePath(memory, "/other/sibling")).type, "directory");
    await assert.rejects(statFusePath(memory, "/new/sibling"), code("ENOENT"));
    await fs.destroy();
});
test("recursive mkdir preserves earlier prefixes when a later operand fails", async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/a");
    await writeFuseFile(fs, "/a/file", bytes("original"));
    await symlinkFusePath(fs, "loop", "/a/loop");
    for (const [name, failure] of [["file", "ENOTDIR"], ["loop", "ELOOP"]] as const) {
        const prefix = "/a/new-" + name;
        await assert.rejects(mkdirFusePath(fs, prefix + "/../" + name + "/created", { recursive: true }), code(failure));
        assert.equal((await statFusePath(fs, prefix)).type, "directory");
    }
    await fs.destroy();
});
test("mutation paths count the final name in configured path bounds", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory;
    const fs = scopeFuseFileSystem(backing, () => { }, new AbortController().signal, { maxPathComponents: 1 });
    await mkdirFusePath(fs, "/a");
    await assert.rejects(mkdirFusePath(fs, "/a/b"), code("ENAMETOOLONG"));
    await assert.rejects(statFusePath(memory, "/a/b"), code("ENOENT"));
    await fs.destroy();
    await backing.destroy();
});
test("conditional removal rejects replaced entries and stale revisions", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    await writeFuseFile(fs, "/file", bytes("original"));
    const first = await fs.lookup(fs.root, bytes("file"));
    await renameFusePath(fs, "/file", "/moved");
    await writeFuseFile(fs, "/file", bytes("replacement"));
    await assert.rejects(fs.unlink!(fs.root, bytes("file"), { expected: first.attr.revision! }), code("EAGAIN"));
    assert.deepEqual(await readFuseFile(fs, "/file"), bytes("replacement"));
    const current = await fs.lookup(fs.root, bytes("file"));
    await fs.unlink!(fs.root, bytes("file"), { expected: current.attr.revision! });
    await fs.forget(current.ino, 1);
    await fs.forget(first.ino, 1);
    await fs.destroy();
});
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} guarded unlink returns the atomic surviving hardlink receipt`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const fs = wrapper === "memory" ? backing : wrapper === "scope"
            ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : createDeviceFuseFileSystem(backing);
        await writeFuseFile(fs, "/file", bytes("bytes"));
        await linkFusePath(fs, "/file", "/alias");
        const before = await fs.lookup(fs.root, bytes("file"));
        const receipt = await fs.unlink!(fs.root, bytes("file"), { expected: before.attr.revision!, returnReceipt: true });
        assert.equal(receipt?.parent.revision, (await fs.getattr(fs.root)).revision);
        assert.equal(receipt?.entry.nlink, 1n);
        assert.equal(receipt?.entry.size, 5n);
        assert.notEqual(receipt?.entry.revision, before.attr.revision);
        await fs.unlink!(fs.root, bytes("alias"), { expected: receipt!.entry.revision! });
        await fs.forget(before.ino, 1);
        await fs.destroy();
        if (fs !== backing)
            await backing.destroy();
    });
}
test("force removal preserves cancellation and root confinement", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    await mkdirFusePath(fs, "/sandbox");
    await writeFuseFile(fs, "/outside", bytes("safe"));
    const sandbox = await fs.lookup(fs.root, bytes("sandbox"));
    await assert.rejects(removeFusePath(fs, "/../outside", { root: sandbox.ino, force: true }), code("EACCES"));
    assert.deepEqual(await readFuseFile(fs, "/outside"), bytes("safe"));
    const reason = Object.assign(new Error("cancel"), { code: "ENOENT" });
    await assert.rejects(removeFusePath(fs, "/missing", { force: true, signal: AbortSignal.abort(reason) }), error => error === reason);
    await assert.rejects(removeFusePath(fs, "/", { recursive: true }), code("EBUSY"));
    await fs.forget(sandbox.ino, 1);
    await fs.destroy();
});
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} atomic tree removal guards replacements without partial effects`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const fs = wrapper === "memory" ? backing : wrapper === "scope"
            ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : createDeviceFuseFileSystem(backing);
        await mkdirFusePath(fs, "/tree/sub", { recursive: true });
        await writeFuseFile(fs, "/tree/sub/file", bytes("data"));
        const first = await fs.lookup(fs.root, bytes("tree"));
        await renameFusePath(fs, "/tree", "/moved");
        await mkdirFusePath(fs, "/tree/sub", { recursive: true });
        await writeFuseFile(fs, "/tree/sub/file", bytes("replacement"));
        await assert.rejects(fs.removeTree!(fs.root, bytes("tree"), { expected: first.attr.revision! }), code("EAGAIN"));
        assert.deepEqual(await readFuseFile(fs, "/tree/sub/file"), bytes("replacement"));
        const current = await fs.lookup(fs.root, bytes("tree"));
        await fs.removeTree!(fs.root, bytes("tree"), { expected: current.attr.revision! });
        await assert.rejects(statFusePath(memory, "/tree"), code("ENOENT"));
        assert.deepEqual(await readFuseFile(fs, "/moved/sub/file"), bytes("data"));
        await fs.forget(first.ino, 1);
        await fs.forget(current.ino, 1);
        await fs.destroy();
        if (fs !== backing)
            await backing.destroy();
    });
}
