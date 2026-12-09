import { statFusePath } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { mkdirFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { toByteSource } from "../src/contracts/io.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} rejects extraction publication into an ancestor moved during source streaming`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const fs = wrapper === "memory" ? backing : wrapper === "scope"
            ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : createDeviceFuseFileSystem(backing);
        await mkdirFusePath(fs, "/extract");
        const directory = await fs.lookup(fs.root, bytes("extract"));
        const ancestors = [{ parent: fs.root, name: bytes("extract"), ino: directory.ino }];
        const source = (async function* () {
            yield bytes("private");
            await renameFusePath(fs, "/extract", "/outside");
            await mkdirFusePath(fs, "/extract");
        })();
        await assert.rejects(fs.publish!(directory.ino, bytes("file"), source, { expected: null, ancestors }), { code: "EAGAIN" });
        await assert.rejects(statFusePath(memory, "/outside/file"), { code: "ENOENT" });
        await assert.rejects(statFusePath(memory, "/extract/file"), { code: "ENOENT" });
        await assert.rejects(fs.mkdir!(directory.ino, bytes("new"), 0o777, { expected: null, ancestors }), { code: "EAGAIN" });
        await assert.rejects(fs.setattr!(directory.ino, { mode: 0 }, undefined, { ancestors }), { code: "EAGAIN" });
        await fs.forget(directory.ino, 1);
        await fs.destroy();
        if (fs !== backing)
            await backing.destroy();
    });
    test(`${wrapper} conditionally publishes hardlinks and refuses stale destination receipts`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const fs = wrapper === "memory" ? backing : wrapper === "scope"
            ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                : createDeviceFuseFileSystem(backing);
        await writeFuseFile(fs, "/source", bytes("new"));
        await writeFuseFile(fs, "/destination", bytes("old"));
        const source = await fs.lookup(fs.root, bytes("source"));
        const destination = await fs.lookup(fs.root, bytes("destination"));
        const linked = await fs.link!(source.ino, fs.root, bytes("destination"), { expected: destination.attr.revision! });
        assert.equal(linked.ino, source.ino);
        await assert.rejects(fs.link!(source.ino, fs.root, bytes("destination"), { expected: destination.attr.revision! }), { code: "EAGAIN" });
        await assert.rejects(fs.publish!(fs.root, bytes("destination"), toByteSource(bytes("wrong")), { expected: destination.attr.revision! }), { code: "EAGAIN" });
        assert.deepEqual(await readFuseFile(fs, "/destination"), bytes("new"));
        await fs.forget(source.ino, 1);
        await fs.forget(destination.ino, 1);
        await fs.forget(linked.ino, 1);
        await fs.destroy();
        if (fs !== backing)
            await backing.destroy();
    });
}
test("publication guards retain followed symlink bindings after canonical resolution", async () => {
    const memory = createMemoryFuseFileSystem(), fs = memory;
    await mkdirFusePath(fs, "/real");
    await fs.symlink!(fs.root, bytes("alias"), bytes("real")).then(entry => fs.forget(entry.ino, 1));
    const { resolveFuseParent } = await import("../src/fs/fuse-path-mutations.js");
    const parent = await resolveFuseParent(fs, "/alias/file");
    const source = (async function* () {
        await fs.unlink!(fs.root, bytes("alias"));
        await fs.symlink!(fs.root, bytes("alias"), bytes("real")).then(entry => fs.forget(entry.ino, 1));
        yield bytes("wrong");
    })();
    await assert.rejects(fs.publish!(parent.ino, parent.name, source, { expected: null, ancestors: parent.ancestors }), { code: "EAGAIN" });
    await assert.rejects(statFusePath(memory, "/real/file"), { code: "ENOENT" });
    await parent.forget();
    await fs.destroy();
});
