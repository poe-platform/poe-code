import { statFusePath } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import type { FuseFileSystem } from "../src/contracts/fuse.js";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { writeFuseFile } from "../src/fs/fuse-runtime.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const wrapper of ["scope", "mount", "devices"] as const) {
    test(`${wrapper} retained explicit trash forwards provider authority and rm never invokes it`, async () => {
        const memory = createMemoryFuseFileSystem(), backing = memory;
        const calls: string[] = [];
        const provider: FuseFileSystem = { ...backing,
            async trashPut(parent, name) {
                assert.equal(parent, backing.root);
                assert.deepEqual(name, bytes("tree"));
                calls.push("put");
                await backing.rename!(parent, name, parent, bytes("saved"));
            },
            async trashList(directory) {
                assert.equal(directory, backing.root);
                calls.push("list");
                return [{ item: "one", path: "/tree", deletionDate: "2026-12-08T00:00:00" }];
            },
            async trashRestore(directory, item) {
                assert.equal(directory, backing.root);
                assert.equal(item, "one");
                calls.push("restore");
                await backing.rename!(directory, bytes("saved"), directory, bytes("tree"));
            },
        };
        const fs = wrapper === "scope" ? scopeFuseFileSystem(provider, () => { }, new AbortController().signal)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: provider, readOnly: false }])
                : createDeviceFuseFileSystem(provider);
        await mkdirFusePath(fs, "/ordinary/sub", { recursive: true });
        await writeFuseFile(fs, "/ordinary/sub/file", bytes("data"));
        await removeFusePath(fs, "/ordinary", { recursive: true });
        assert.deepEqual(calls, []);
        await mkdirFusePath(fs, "/tree");
        await fs.trashPut!(fs.root, bytes("tree"));
        assert.equal((await fs.trashList!(fs.root))[0]!.item, "one");
        await fs.trashRestore!(fs.root, "one");
        assert.deepEqual(calls, ["put", "list", "restore"]);
        assert.equal((await statFusePath(memory, "/tree")).type, "directory");
        await fs.destroy();
        await backing.destroy();
    });
}
test("read-only mount permits trash listing but refuses put and restore", async () => {
    const memory = createMemoryFuseFileSystem(), backing = memory;
    let restored = false;
    const provider: FuseFileSystem = { ...backing,
        async trashPut() { throw new Error("unexpected put"); },
        async trashList() { return []; },
        async trashRestore() { restored = true; },
    };
    const fs = createMountFuseFileSystem([{ path: "/", core: provider, readOnly: true }]);
    assert.deepEqual(await fs.trashList!(fs.root), []);
    await assert.rejects(fs.trashPut!(fs.root, bytes("file")), { code: "EROFS" });
    await assert.rejects(fs.trashRestore!(fs.root, "one"), { code: "EROFS" });
    assert.equal(restored, false);
    await fs.destroy();
    await backing.destroy();
});
