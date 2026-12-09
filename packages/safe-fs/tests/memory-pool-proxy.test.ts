import { readFuseFile, writeFuseFile, statFusePath, readFuseDirectory, openFuseFile, resolveFusePath } from '../src/fs/fuse-runtime.js';
import { mkdirFusePath, renameFusePath, removeFusePath, rmdirFusePath, linkFusePath, setattrFusePath } from '../src/fs/fuse-path-mutations.js';
import assert from "node:assert/strict";
import { test, vi, onTestFinished } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
test("redirect writes grow storage and copy only the admitted prefix without Node Buffer", async () => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    await writeFuseFile(fs, "/file", Uint8Array.of(1, 2));
    const handle = await openFuseFile(fs, "/file", { flag: "a" });
    assert.ok(handle);
    let failure: unknown;
    try {
        vi.stubGlobal("Buffer", undefined);
        await fs.append!(handle.ino, handle.fh, new Uint8Array(100).fill(7).subarray(0, 70));
    }
    catch (error) {
        failure = error;
    }
    finally {
        vi.unstubAllGlobals();
        await handle.release();
    }
    assert.equal(failure, undefined);
    assert.deepEqual(await readFuseFile(fs, "/file"), Uint8Array.from({ length: 72 }, (_, index) => index < 2 ? index + 1 : 7));
});
test("reading another directory cannot revive a cached append after chmod", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    await mkdirFusePath(memory, "/denied");
    await mkdirFusePath(memory, "/other");
    await writeFuseFile(memory, "/denied/file", Uint8Array.of(1), { flag: "a", mode: 0o666 });
    await writeFuseFile(memory, "/other/file", Uint8Array.of(2));
    await setattrFusePath(memory, "/denied", { mode: 0o600 });
    await readFuseFile(memory, "/other/file");
    await assert.rejects(writeFuseFile(memory, "/denied/file", Uint8Array.of(3), { flag: "a", mode: 0o666 }), { code: "EACCES" });
    await setattrFusePath(memory, "/denied", { mode: 0o700 });
    assert.deepEqual(await readFuseFile(memory, "/denied/file"), Uint8Array.of(1));
});
test("forwarded file reads share cache invalidation after ancestor chmod and rename", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    const forwarded = new Proxy(memory, { get: (target, key) => Reflect.get(target, key) });
    await mkdirFusePath(memory, "/work/nested", { recursive: true });
    await writeFuseFile(memory, "/work/nested/file", Uint8Array.of(19));
    assert.deepEqual(await readFuseFile(memory, "/work/nested/file"), Uint8Array.of(19));
    assert.deepEqual(await readFuseFile(forwarded, "/work/nested/file"), Uint8Array.of(19));
    await setattrFusePath(forwarded, "/work", { mode: 0o600 });
    await assert.rejects(readFuseFile(memory, "/work/nested/file"), { code: "EACCES" });
    await setattrFusePath(forwarded, "/work", { mode: 0o700 });
    assert.deepEqual(await readFuseFile(memory, "/work/nested/file"), Uint8Array.of(19));
    await renameFusePath(forwarded, "/work", "/moved");
    await assert.rejects(readFuseFile(memory, "/work/nested/file"), { code: "ENOENT" });
    await mkdirFusePath(memory, "/work/nested", { recursive: true });
    await writeFuseFile(memory, "/work/nested/file", Uint8Array.of(29));
    assert.deepEqual(await readFuseFile(forwarded, "/work/nested/file"), Uint8Array.of(29));
    assert.deepEqual(await readFuseFile(memory, "/moved/nested/file"), Uint8Array.of(19));
});
test("forwarded Memory receivers reuse released storage without retaining bytes or file identity", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    const forwarded = new Proxy(memory, { get: (target, key) => Reflect.get(target, key) });
    await writeFuseFile(forwarded, "/first", new Uint8Array(64).fill(91), { mode: 0o600 });
    const first = await statFusePath(forwarded, "/first");
    await removeFusePath(forwarded, "/first");
    await writeFuseFile(memory, "/second", Uint8Array.of(7), { mode: 0o640 });
    const second = await statFusePath(forwarded, "/second");
    assert.notEqual(second.ino, first.ino);
    assert.equal(second.nlink, 1n);
    assert.equal(second.mode! & 0o777, 0o640);
    await setattrFusePath(forwarded, "/second", { size: BigInt(64) });
    assert.deepEqual(await readFuseFile(memory, "/second"), Uint8Array.from({ length: 64 }, (_, index) => index === 0 ? 7 : 0));
    await removeFusePath(forwarded, "/second");
    await writeFuseFile(forwarded, "/third", Uint8Array.of(3));
    assert.deepEqual(await readFuseFile(memory, "/third"), Uint8Array.of(3));
});
test("Memory pool reuse preserves retained handles, hardlinks and independent stores", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    const forwarded = new Proxy(memory, { get: (target, key) => Reflect.get(target, key) });
    const other = createMemoryFuseFileSystem();
    onTestFinished(() => other.destroy());
    await writeFuseFile(forwarded, "/retained", new Uint8Array(64).fill(19));
    const handle = await openFuseFile(forwarded, "/retained", { flag: "r" });
    const original = await memory.getattr(handle.ino, handle.fh);
    await linkFusePath(forwarded, "/retained", "/alias");
    await removeFusePath(forwarded, "/retained");
    await writeFuseFile(forwarded, "/replacement", new Uint8Array(64).fill(29));
    assert.deepEqual(await readFuseFile(forwarded, "/alias"), new Uint8Array(64).fill(19));
    assert.equal((await memory.getattr(handle.ino, handle.fh)).ino, original.ino);
    assert.equal((await memory.getattr(handle.ino, handle.fh)).nlink, 1n);
    await removeFusePath(forwarded, "/alias");
    await removeFusePath(forwarded, "/replacement");
    await writeFuseFile(forwarded, "/reused", new Uint8Array(64).fill(39));
    await writeFuseFile(other, "/other", new Uint8Array(64).fill(49));
    assert.deepEqual(await memory.read(handle.ino, handle.fh, 0n, 64), new Uint8Array(64).fill(19));
    assert.equal((await memory.getattr(handle.ino, handle.fh)).nlink, 0n);
    await handle.release();
    await writeFuseFile(forwarded, "/after-close", new Uint8Array(64).fill(59));
    assert.deepEqual(await readFuseFile(memory, "/reused"), new Uint8Array(64).fill(39));
    assert.deepEqual(await readFuseFile(other, "/other"), new Uint8Array(64).fill(49));
    await assert.rejects(memory.getattr(handle.ino, handle.fh), { code: "EBADF" });
});
test("forwarded ancestor rename invalidates direct file and directory write caches", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    const forwarded = new Proxy(memory, { get: (target, key) => Reflect.get(target, key) });
    await mkdirFusePath(memory, "/work/nested", { recursive: true });
    await writeFuseFile(memory, "/work/nested/file", Uint8Array.of(1), { flag: "a", mode: 0o666 });
    await renameFusePath(forwarded, "/work", "/moved");
    await assert.rejects(writeFuseFile(memory, "/work/nested/file", Uint8Array.of(2), { flag: "a", mode: 0o666 }), { code: "ENOENT" });
    await assert.rejects(writeFuseFile(memory, "/work/nested/sibling", Uint8Array.of(3), { flag: "w", mode: 0o666 }), { code: "ENOENT" });
    await mkdirFusePath(forwarded, "/work/nested", { recursive: true });
    await writeFuseFile(memory, "/work/nested/file", Uint8Array.of(4), { flag: "a", mode: 0o666 });
    assert.deepEqual(await readFuseFile(memory, "/work/nested/file"), Uint8Array.of(4));
    assert.deepEqual(await readFuseFile(memory, "/moved/nested/file"), Uint8Array.of(1));
    assert.deepEqual((await readFuseDirectory(memory, "/moved/nested")).map(entry => ({ name: new TextDecoder().decode(entry.name), type: entry.type })), [{ name: "file", type: "file" }]);
});
test("forwarded file rename cannot redirect a cached append to the moved inode", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    const forwarded = new Proxy(memory, { get: (target, key) => Reflect.get(target, key) });
    await mkdirFusePath(memory, "/work");
    await writeFuseFile(memory, "/work/file", Uint8Array.of(1), { flag: "a", mode: 0o666 });
    await renameFusePath(forwarded, "/work/file", "/work/moved");
    await writeFuseFile(forwarded, "/work/file", Uint8Array.of(2));
    await writeFuseFile(memory, "/work/file", Uint8Array.of(3), { flag: "a", mode: 0o666 });
    assert.deepEqual(await readFuseFile(memory, "/work/file"), Uint8Array.of(2, 3));
    assert.deepEqual(await readFuseFile(memory, "/work/moved"), Uint8Array.of(1));
});
for (const operation of ["unlink", "rm"] as const) {
    for (const retainedLink of [false, true])
        test(`forwarded ${operation} invalidates cached writes before ${retainedLink ? "hardlink retention" : "pool reuse"}`, async () => {
            const memory = createMemoryFuseFileSystem();
            onTestFinished(() => memory.destroy());
            const forwarded = new Proxy(memory, { get: (target, key) => Reflect.get(target, key) });
            await mkdirFusePath(memory, "/work");
            await writeFuseFile(memory, "/work/file", Uint8Array.of(1), { flag: "a", mode: 0o666 });
            if (retainedLink)
                await linkFusePath(forwarded, "/work/file", "/work/other");
            if (operation === "unlink") {
                const parent = await resolveFusePath(forwarded, "/work");
                await forwarded.unlink!(parent.ino, new TextEncoder().encode("file"));
                await parent.forget();
            } else await removeFusePath(forwarded, "/work/file");
            if (!retainedLink)
                await writeFuseFile(forwarded, "/work/other", Uint8Array.of(1));
            await writeFuseFile(memory, "/work/file", Uint8Array.of(2), { flag: "a", mode: 0o666 });
            assert.deepEqual(await readFuseFile(memory, "/work/file"), Uint8Array.of(2));
            assert.deepEqual(await readFuseFile(memory, "/work/other"), Uint8Array.of(1));
            assert.notEqual((await statFusePath(memory, "/work/file")).ino, (await statFusePath(memory, "/work/other")).ino);
        });
}
test("forwarded descriptor close releases an unlinked cached file and its quota", async () => {
    const memory = createMemoryFuseFileSystem({ maxBytes: 2 });
    onTestFinished(() => memory.destroy());
    const forwarded = new Proxy(memory, { get: (target, key) => Reflect.get(target, key) });
    await mkdirFusePath(memory, "/work");
    await writeFuseFile(memory, "/work/file", Uint8Array.of(1, 2), { flag: "a", mode: 0o666 });
    const handle = await openFuseFile(forwarded, "/work/file", { flag: "r" });
    await removeFusePath(memory, "/work/file");
    const buffer = await forwarded.read(handle.ino, handle.fh, 0n, 2);
    assert.deepEqual(buffer, Uint8Array.of(1, 2));
    await handle.release();
    await writeFuseFile(forwarded, "/work/other", Uint8Array.of(3));
    await writeFuseFile(memory, "/work/file", Uint8Array.of(4), { flag: "a", mode: 0o666 });
    assert.deepEqual(await readFuseFile(memory, "/work/other"), Uint8Array.of(3));
    assert.deepEqual(await readFuseFile(memory, "/work/file"), Uint8Array.of(4));
});
test("forwarded rmdir releases a cached directory before its path is recreated", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    const forwarded = new Proxy(memory, { get: (target, key) => Reflect.get(target, key) });
    await mkdirFusePath(memory, "/work");
    await writeFuseFile(memory, "/work/file", Uint8Array.of(1), { flag: "a", mode: 0o666 });
    const parent = await resolveFusePath(memory, "/work");
    const target = await memory.lookup(parent.ino, new TextEncoder().encode("file"));
    await memory.unlink!(parent.ino, new TextEncoder().encode("file"), { expected: target.attr.revision! });
    await memory.forget(target.ino, 1);
    await parent.forget();
    await rmdirFusePath(forwarded, "/work");
    await mkdirFusePath(forwarded, "/work");
    await writeFuseFile(memory, "/work/file", Uint8Array.of(2), { flag: "a", mode: 0o666 });
    assert.deepEqual(await readFuseFile(memory, "/work/file"), Uint8Array.of(2));
});
for (const path of ["/work", "/work/nested"])
    test(`prepared permissions invalidate cached reads below ${path}`, async () => {
        const memory = createMemoryFuseFileSystem();
        onTestFinished(() => memory.destroy());
        await mkdirFusePath(memory, "/work/nested", { recursive: true });
        await writeFuseFile(memory, "/work/nested/file", Uint8Array.of(1));
        assert.deepEqual(await readFuseFile(memory, "/work/nested/file"), Uint8Array.of(1));
        const directory = await resolveFusePath(memory, path);
        await memory.setattr!(directory.ino, { mode: 0 }, undefined, { expected: directory.attr.revision! });
        await directory.forget();
        await assert.rejects(readFuseFile(memory, "/work/nested/file"), { code: "EACCES" });
    });
test("cached reads resolve a recreated staging directory while cleanup retains the old one", async () => {
    const memory = createMemoryFuseFileSystem();
    onTestFinished(() => memory.destroy());
    await mkdirFusePath(memory, "/work");
    const parent = await resolveFusePath(memory, "/work");
    const staged = await memory.mkdir!(parent.ino, new TextEncoder().encode(".stage"), 0o700, { ownCleanup: true });
    await parent.forget();
    await writeFuseFile(memory, "/work/.stage/file", Uint8Array.of(1));
    try {
        assert.deepEqual(await readFuseFile(memory, "/work/.stage/file"), Uint8Array.of(1));
        await staged.cleanup!.remove();
        await mkdirFusePath(memory, "/work/.stage");
        await writeFuseFile(memory, "/work/.stage/file", Uint8Array.of(2));
        assert.deepEqual(await readFuseFile(memory, "/work/.stage/file"), Uint8Array.of(2));
    }
    finally {
        await staged.cleanup!.close();
        await memory.forget(staged.ino, 1);
    }
});
for (const readOtherDirectory of [false, true])
    test(`conditional unlink invalidates cached appends with intervening read: ${readOtherDirectory}`, async () => {
        const memory = createMemoryFuseFileSystem();
        onTestFinished(() => memory.destroy());
        await mkdirFusePath(memory, "/work", { mode: readOtherDirectory ? 0o700 : 0o777 });
        await mkdirFusePath(memory, "/other");
        await writeFuseFile(memory, "/other/file", Uint8Array.of(9));
        await writeFuseFile(memory, "/work/file", Uint8Array.of(1), { flag: "a", mode: 0o666 });
        await linkFusePath(memory, "/work/file", "/alias");
        const parent = await resolveFusePath(memory, "/work");
        const target = await memory.lookup(parent.ino, new TextEncoder().encode("file"));
        await memory.unlink!(parent.ino, new TextEncoder().encode("file"), { expected: target.attr.revision! });
        await memory.forget(target.ino, 1);
        await parent.forget();
        if (readOtherDirectory)
            assert.deepEqual(await readFuseFile(memory, "/other/file"), Uint8Array.of(9));
        await writeFuseFile(memory, "/work/file", Uint8Array.of(2), { flag: "a", mode: 0o666 });
        assert.deepEqual(await readFuseFile(memory, "/work/file"), Uint8Array.of(2));
        assert.deepEqual(await readFuseFile(memory, "/alias"), Uint8Array.of(1));
    });
