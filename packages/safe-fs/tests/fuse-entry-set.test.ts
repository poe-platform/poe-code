import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { writeFuseFile, readFuseFile } from "../src/fs/fuse-runtime.js";
import { toByteSource } from "../src/contracts/io.js";
const bytes = (text: string) => new TextEncoder().encode(text);
for (const wrapper of ["memory", "scope", "mount", "devices"] as const) {
    test(`${wrapper} atomically validates source sets and publishes with companion removal`, async () => {
        const backing = createMemoryFuseFileSystem();
        const fs = wrapper === "memory" ? backing : wrapper === "scope" ? scopeFuseFileSystem(backing, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }]) : createDeviceFuseFileSystem(backing);
        await writeFuseFile(fs, "/db", bytes("old"));
        await writeFuseFile(fs, "/db-wal", bytes("wal"));
        const database = await fs.lookup(fs.root, bytes("db")), wal = await fs.lookup(fs.root, bytes("db-wal"));
        const entries = [{ parent: fs.root, name: bytes("db"), expected: database.attr.revision! },
            { parent: fs.root, name: bytes("db-wal"), expected: wal.attr.revision! }, { parent: fs.root, name: bytes("db-shm"), expected: null }];
        await fs.checkEntries!({ entries });
        const published = await fs.publish!(fs.root, bytes("db"), toByteSource(bytes("new")), { expected: database.attr.revision!, entries, remove: entries.slice(1) });
        assert.deepEqual(await readFuseFile(fs, "/db"), bytes("new"));
        await assert.rejects(fs.lookup(fs.root, bytes("db-wal")), { code: "ENOENT" });
        await assert.rejects(fs.checkEntries!({ entries }), { code: "EAGAIN" });
        await fs.forget(database.ino, 1);
        await fs.forget(wal.ino, 1);
        await fs.forget(published.ino, 1);
        await fs.destroy();
        if (fs !== backing)
            await backing.destroy();
    });
}
test("companion race preserves both database and changed sidecar", async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/db", bytes("old"));
    await writeFuseFile(fs, "/wal", bytes("old wal"));
    const database = await fs.lookup(fs.root, bytes("db")), wal = await fs.lookup(fs.root, bytes("wal"));
    const source = (async function* () { await writeFuseFile(fs, "/wal", bytes("racer")); yield bytes("new"); })();
    await assert.rejects(fs.publish!(fs.root, bytes("db"), source, { expected: database.attr.revision!,
        remove: [{ parent: fs.root, name: bytes("wal"), expected: wal.attr.revision! }] }), { code: "EAGAIN" });
    assert.deepEqual(await readFuseFile(fs, "/db"), bytes("old"));
    assert.deepEqual(await readFuseFile(fs, "/wal"), bytes("racer"));
    await fs.forget(database.ino, 1);
    await fs.forget(wal.ino, 1);
    await fs.destroy();
});
