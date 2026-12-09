import { readFuseDirectory } from "../src/fs/fuse-runtime.js";
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { PagedStorage } from "../src/storage.js";
test("paged storage spills through anonymous inode handles without visible scratch paths", async () => {
    const backing = createMemoryFuseFileSystem();
    const fs = backing;
    let releases = 0;
    const core = { ...fs, async release(...args: Parameters<typeof fs.release>) {
            releases++;
            await fs.release(...args);
        } };
    const store = new PagedStorage({ fs: core, cwd: "/", env: {}, signal: new AbortController().signal }, 1);
    try {
        const bytes = new Uint8Array(40000).map((_, index) => index % 251);
        const position = store.allocate(bytes.length);
        await store.write(position, bytes);
        for (let offset = 0; offset < bytes.length; offset += 8192) {
            const expected = bytes.subarray(offset, offset + 8192);
            assert.deepEqual(await store.read(position + offset, expected.length), expected);
        }
        assert.deepEqual(await readFuseDirectory(backing, "/"), []);
        await store.close();
        assert.equal(releases, 1);
    }
    finally {
        await store.close();
        await fs.destroy();
    }
});
test("paged storage cleanup owns a late anonymous acquisition after cancellation", async () => {
    const backing = createMemoryFuseFileSystem();
    const fs = backing;
    const controller = new AbortController();
    let cleanup: (() => Promise<void>) | undefined;
    let releases = 0;
    const core = { ...fs,
        async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
            assert.ok(cleanup);
            const file = await fs.createAnonymous!(...args);
            controller.abort("cancelled");
            return file;
        },
        async release(...args: Parameters<typeof fs.release>) { releases++; await fs.release(...args); },
    };
    const store = new PagedStorage({ fs: core, cwd: "/", env: {}, signal: controller.signal,
        registerCleanup(callback) { cleanup = callback; } }, 1);
    try {
        await assert.rejects(store.prepare(), reason => reason === "cancelled");
        await cleanup!();
        await store.close();
        assert.equal(releases, 1);
        assert.deepEqual(await readFuseDirectory(backing, "/"), []);
    }
    finally {
        await store.close();
        await fs.destroy();
    }
});
