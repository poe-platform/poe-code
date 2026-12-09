import { statFusePath } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { renameFusePath, mkdirFusePath } from "../src/fs/fuse-path-mutations.js";
import { writeFuseFile, readFuseFile } from "../src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} acquired tree cleanup survives invocation cancellation and borrowed view retirement`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory, controller = new AbortController();
        const fs = wrapper === "memory" ? backing : wrapper === "scope"
            ? scopeFuseFileSystem(backing, () => { }, controller.signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : createDeviceFuseFileSystem(backing);
        const directory = await fs.mkdir!(fs.root, bytes("owned"), 0o700);
        const cleanup = await fs.prepareTreeCleanup!(fs.root, bytes("owned"), directory.ino, { signal: controller.signal });
        await writeFuseFile(fs, "/owned/file", bytes("contents"));
        await fs.forget(directory.ino, 1);
        controller.abort(new Error("invocation ended"));
        if (fs !== backing)
            await fs.destroy();
        await Promise.all([cleanup.remove(), cleanup.remove(), cleanup.close()]);
        await assert.rejects(statFusePath(memory, "/owned"), { code: "ENOENT" });
        await backing.destroy();
    });
}
test("tree cleanup refuses replacement and closes retained authority after refusal", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const directory = await fs.mkdir!(fs.root, bytes("owned"), 0o700);
    const cleanup = await fs.prepareTreeCleanup!(fs.root, bytes("owned"), directory.ino);
    await renameFusePath(fs, "/owned", "/moved");
    await mkdirFusePath(fs, "/owned");
    await writeFuseFile(fs, "/owned/file", bytes("replacement"));
    await assert.rejects(cleanup.remove(), { code: "EAGAIN" });
    await assert.rejects(cleanup.close(), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/owned/file"), bytes("replacement"));
    await fs.forget(directory.ino, 1);
    await fs.destroy();
});
test("closing tree cleanup preserves persistent data and revokes removal authority", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const directory = await fs.mkdir!(fs.root, bytes("owned"), 0o700);
    const cleanup = await fs.prepareTreeCleanup!(fs.root, bytes("owned"), directory.ino);
    await cleanup.close();
    await assert.rejects(cleanup.remove(), { code: "EBADF" });
    assert.equal((await statFusePath(memory, "/owned")).type, "directory");
    await fs.forget(directory.ino, 1);
    await fs.destroy();
});
test("cleanup identity is checked through fresh views and refuses a different backing store", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory;
    const original = createDeviceFuseFileSystem(backing);
    const directory = await original.mkdir!(original.root, bytes("owned"), 0o700);
    const cleanup = await original.prepareTreeCleanup!(original.root, bytes("owned"), directory.ino);
    await original.forget(directory.ino, 1);
    await original.destroy();
    const next = createDeviceFuseFileSystem(backing);
    const current = await next.lookup(next.root, bytes("owned"));
    await next.checkTreeCleanup!(cleanup, current.ino);
    const foreign = createMemoryFuseFileSystem();
    const other = await foreign.mkdir!(foreign.root, bytes("owned"), 0o700);
    await assert.rejects(foreign.checkTreeCleanup!(cleanup, other.ino), { code: "EAGAIN" });
    const retiring = cleanup.close();
    await assert.rejects(next.checkTreeCleanup!(cleanup, current.ino), { code: "EAGAIN" });
    await retiring;
    await next.forget(current.ino, 1);
    await next.destroy();
    await foreign.forget(other.ino, 1);
    await foreign.destroy();
    await backing.destroy();
});
test("directory creation transfers cleanup in the same receipt when cancellation arrives at settlement", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory, controller = new AbortController();
    const fs = scopeFuseFileSystem({ ...backing, async mkdir(...args) {
            const created = await backing.mkdir!(...args);
            controller.abort(new Error("cancelled after creation"));
            return created;
        } }, () => { }, controller.signal);
    const created = await fs.mkdir!(fs.root, bytes("owned"), 0o700, { ownCleanup: true });
    assert.ok(created.cleanup);
    await created.cleanup.remove();
    await assert.rejects(statFusePath(memory, "/owned"), { code: "ENOENT" });
    await fs.forget(created.ino, 1);
    await fs.destroy();
    await backing.destroy();
});
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} publication transfers revision-bound cleanup across borrowed view destruction`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const fs = wrapper === "memory" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]) : createDeviceFuseFileSystem(backing);
        const entry = await fs.publish!(fs.root, bytes("part"), (async function* () { yield bytes("data"); })(), { expected: null, ownCleanup: true });
        assert.ok(entry.cleanup);
        await fs.forget(entry.ino, 1);
        if (fs !== backing)
            await fs.destroy();
        await entry.cleanup.remove();
        await assert.rejects(statFusePath(memory, "/part"), { code: "ENOENT" });
        await backing.destroy();
    });
}
test("publication cleanup preserves a file modified by a concurrent writer", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const entry = await fs.publish!(fs.root, bytes("part"), (async function* () { yield bytes("data"); })(), { expected: null, ownCleanup: true });
    assert.ok(entry.cleanup);
    await writeFuseFile(fs, "/part", bytes("changed"));
    await assert.rejects(entry.cleanup.remove(), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/part"), bytes("changed"));
    await fs.forget(entry.ino, 1);
    await fs.destroy();
});
for (const preserveIdentity of [false, true])
    test(`publication cleanup owns replacement content with preserveIdentity=${preserveIdentity}`, async () => {
        const memory = createMemoryFuseFileSystem(), fs = memory;
        await writeFuseFile(fs, "/part", bytes("old"));
        const previous = await fs.lookup(fs.root, bytes("part"));
        const entry = await fs.publish!(fs.root, bytes("part"), (async function* () { yield bytes("new"); })(), {
            expected: previous.attr.revision!, ownCleanup: true, preserveIdentity
        });
        assert.ok(entry.cleanup);
        assert.equal(entry.ino === previous.ino, preserveIdentity);
        await entry.cleanup.remove();
        await assert.rejects(statFusePath(memory, "/part"), { code: "ENOENT" });
        await fs.forget(previous.ino, 1);
        await fs.forget(entry.ino, 1);
        await fs.destroy();
    });
for (const wrapper of ["memory", "scope", "mount", "devices"] as const)
    test(`${wrapper} owned output cleanup follows only its handle's settled writes`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const fs = wrapper === "memory" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]) : createDeviceFuseFileSystem(backing);
        const entry = await fs.create!(fs.root, bytes("part"), { flag: "w", ownCleanup: true });
        assert.ok(entry.cleanup);
        await fs.write!(entry.ino, entry.fh, 0n, bytes("abc"));
        await fs.append!(entry.ino, entry.fh, bytes("def"));
        await fs.setattr!(entry.ino, { size: 5n }, entry.fh);
        await fs.release(entry.ino, entry.fh);
        await fs.forget(entry.ino, 1);
        if (fs !== backing)
            await fs.destroy();
        await entry.cleanup.remove();
        await assert.rejects(statFusePath(memory, "/part"), { code: "ENOENT" });
        await backing.destroy();
    });
test("owned output refuses writes and cleanup after a concurrent writer changes its revision", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    const entry = await fs.create!(fs.root, bytes("part"), { flag: "w", ownCleanup: true });
    assert.ok(entry.cleanup);
    await fs.write!(entry.ino, entry.fh, 0n, bytes("ours"));
    await writeFuseFile(fs, "/part", bytes("theirs"));
    await assert.rejects(fs.write!(entry.ino, entry.fh, 0n, bytes("bad")), { code: "EAGAIN" });
    await assert.rejects(fs.append!(entry.ino, entry.fh, bytes("bad")), { code: "EAGAIN" });
    await assert.rejects(fs.setattr!(entry.ino, { size: 0n }, entry.fh), { code: "EAGAIN" });
    await assert.rejects(entry.cleanup.remove(), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/part"), bytes("theirs"));
    await fs.release(entry.ino, entry.fh);
    await fs.forget(entry.ino, 1);
    await fs.destroy();
});
test("owned output checks the entry receipt before truncation", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    await writeFuseFile(fs, "/part", bytes("old"));
    const entry = await fs.lookup(fs.root, bytes("part"));
    await writeFuseFile(fs, "/part", bytes("foreign"));
    await assert.rejects(fs.create!(fs.root, bytes("part"), { flag: "w", expected: entry.attr.revision!, ownCleanup: true }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/part"), bytes("foreign"));
    await fs.forget(entry.ino, 1);
    await fs.destroy();
});
