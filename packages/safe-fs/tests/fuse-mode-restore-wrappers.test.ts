import { statFusePath } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { createReadOnlyFuseFileSystem } from "../src/fs/readonly/index.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
import { createS3NamespaceFileSystem } from "../src/fs/s3/namespace.js";
import { createWebDavFuseFileSystem } from "../src/fs/webdav/webdav.js";
import { MockDav } from "./migration/fs/webdav/mock.js";
const bytes = (value: string) => new TextEncoder().encode(value);
for (const wrapper of ["devices", "mount", "overlay", "quota"] as const)
    for (const explicit of [false, true]) {
        test(`${wrapper} owns and drains mkdir mode restoration after cancellation, explicit=${explicit}`, async () => {
            const memory = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem(), backing = memory;
            const fs = wrapper === "devices" ? createDeviceFuseFileSystem(backing)
                : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: backing, readOnly: false }])
                    : wrapper === "overlay" ? createOverlayFuseFileSystem({ upper: memory, lower }) : createQuotaFuseFileSystem((memory), { maxBytes: 100 });
            const controller = new AbortController();
            try {
                const directory = await fs.mkdir!(fs.root, bytes("owned"), 0o750, { restoreMode: 0o550, signal: controller.signal });
                assert.ok(directory.modeRestore);
                controller.abort(new Error("cancelled"));
                if (explicit) {
                    const first = directory.modeRestore.restore();
                    assert.equal(directory.modeRestore.restore(), first);
                    await first;
                }
                await fs.destroy();
                await directory.modeRestore.restore();
                assert.equal((await statFusePath(memory, "/owned")).mode! & 0o7777, 0o550);
            }
            finally {
                await fs.destroy();
                await backing.destroy();
                await lower.destroy();
            }
        });
    }
test("readonly mkdir cannot grant mode restoration authority", async () => {
    const memory = createMemoryFuseFileSystem(), fs = createReadOnlyFuseFileSystem(memory);
    try {
        await assert.rejects(fs.mkdir!(fs.root, bytes("owned"), 0o750, { restoreMode: 0o550 }), { code: "EROFS" });
        await assert.rejects(statFusePath(memory, "/owned"), { code: "ENOENT" });
    }
    finally {
        await fs.destroy();
        await memory.destroy();
    }
});
for (const explicit of [false, true]) {
    test(`namespace owns and drains mkdir mode restoration after cancellation, explicit=${explicit}`, async () => {
        const client = new MockS3Client({ buckets: ["bucket"] });
        const options = { client, bucket: "bucket", key: "manifest" };
        const fs = await createS3NamespaceFileSystem(options);
        const controller = new AbortController();
        try {
            const directory = await fs.mkdir!(fs.root, bytes("owned"), 0o755, { restoreMode: 0o550, signal: controller.signal });
            assert.ok(directory.modeRestore);
            assert.equal((await fs.getattr(directory.ino)).mode! & 0o7777, 0o755);
            await fs.forget(directory.ino, 1);
            controller.abort(new Error("cancelled"));
            if (explicit) {
                const first = directory.modeRestore.restore();
                assert.equal(directory.modeRestore.restore(), first);
                await first;
                assert.equal((await statFusePath(fs, "/owned")).mode! & 0o7777, 0o550);
            }
            await fs.destroy();
            await directory.modeRestore.restore();
            const peer = await createS3NamespaceFileSystem(options);
            try {
                assert.equal((await statFusePath(peer, "/owned")).mode! & 0o7777, 0o550);
            }
            finally {
                await peer.destroy();
            }
        }
        finally {
            await fs.destroy();
        }
    });
}
for (const provider of ["s3", "webdav"] as const) {
    test(`${provider} rejects unsupported mkdir restoration before creation`, async () => {
        const client = new MockS3Client({ buckets: ["bucket"] });
        const owner = provider === "s3" ? createS3FuseFileSystem({ transport: client, bucket: "bucket" })
            : createWebDavFuseFileSystem({ baseUrl: "https://example.test/dav/", fetch: new MockDav().fetch });
        const fs = owner;
        try {
            await assert.rejects(fs.mkdir!(fs.root, bytes("owned"), 0o755, { restoreMode: 0o550 }), { code: "ENOTSUP" });
            await assert.rejects(statFusePath(owner, "/owned"), { code: "ENOENT" });
        }
        finally {
            await fs.destroy();
        }
    });
}
