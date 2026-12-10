import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createDeviceFuseFileSystem } from "../src/fs/devices/fuse.js";
import { createMountFuseFileSystem } from "../src/fs/mount/fuse.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/index.js";
import { createQuotaFuseFileSystem } from "../src/fs/quota/index.js";
import { scopeFuseFileSystem } from "../src/fs/fuse-scoped.js";
import { mkdirFusePath, removeFusePath } from "../src/fs/fuse-path-mutations.js";
import { readFuseFile, resolveFusePath, statFusePath } from "../src/fs/fuse-runtime.js";
import { createS3FuseFileSystem } from "../src/fs/s3/fuse.js";
import { MockS3Client } from "../src/fs/s3/mock.js";
async function fixture() {
    const transport = new MockS3Client({ buckets: ["bucket"] });
    await transport.putObject({ Bucket: "bucket", Key: "parent/child/file", Body: Uint8Array.of(1) });
    const backing = createS3FuseFileSystem({ transport, bucket: "bucket" });
    return { backing, transport, native: backing };
}
for (const wrapper of ["native", "devices", "mount", "quota", "scope", "overlay-upper", "overlay-lower"] as const) {
    test(`${wrapper} persists inferred directory metadata through native mkdir`, async () => {
        const { backing, native, transport } = await fixture(), memory = createMemoryFuseFileSystem();
        const fs = wrapper === "devices" ? createDeviceFuseFileSystem(native)
            : wrapper === "mount" ? createMountFuseFileSystem([{ path: "/", core: native, readOnly: false }])
                : wrapper === "quota" ? createQuotaFuseFileSystem((backing), { maxBytes: 100 })
                    : wrapper === "scope" ? scopeFuseFileSystem(native, () => { }, new AbortController().signal)
                        : wrapper === "overlay-upper" ? createOverlayFuseFileSystem({ upper: backing, lower: memory }) : wrapper === "overlay-lower" ? createOverlayFuseFileSystem({ upper: memory, lower: backing }) : native;
        try {
            const before = await resolveFusePath(fs, "/parent/child");
            try {
                assert.equal(before.attr.implicitDirectory, true);
                await mkdirFusePath(fs, "/parent/child", { recursive: true, mode: 0o700 });
                const after = await resolveFusePath(fs, "/parent/child");
                try {
                    assert.equal(after.ino, before.ino, "materializing a directory retains its inode");
                    assert.notEqual(after.attr.implicitDirectory, true);
                    assert.equal(after.attr.mode! & 0o777, 0o755);
                }
                finally {
                    await after.forget();
                }
            }
            finally {
                await before.forget();
            }
            await removeFusePath(fs, "/parent/child/file");
            await assert.rejects(statFusePath(fs, "/parent/child/file"), { code: "ENOENT" });
            assert.equal((await statFusePath(fs, "/parent/child")).type, "directory");
            if (wrapper === "overlay-lower") {
                await transport.deleteObject({ Bucket: "bucket", Key: "parent/child/file" });
                assert.equal((await statFusePath(fs, "/parent/child")).type, "directory");
            }
            else if (wrapper === "overlay-upper") {
                const retained = await statFusePath(fs, "/parent/child");
                const marker = { Bucket: "bucket", Key: "parent/child/" };
                const metadata = await transport.headObject(marker);
                const beforeRemoval = transport.requests.length;
                // Snapshot-based S3 removal cannot meet an overlay's strict removal contract.
                await assert.rejects(removeFusePath(fs, "/parent/child", { recursive: true }), { code: "ENOTSUP" });
                assert.ok(transport.requests.slice(beforeRemoval).every(request =>
                    request.operation !== "putObject" && request.operation !== "deleteObject" && request.operation !== "copyObject"));
                assert.deepEqual(await statFusePath(fs, "/parent/child"), retained);
                assert.deepEqual(await transport.headObject(marker), metadata);
                await transport.putObject({ Bucket: "bucket", Key: "parent/child/later", Body: Uint8Array.of(2) });
                assert.deepEqual(await readFuseFile(fs, "/parent/child/later"), Uint8Array.of(2));
            }
            else
                await removeFusePath(fs, "/parent/child", { recursive: true });
            assert.equal((await statFusePath(fs, "/parent")).type, "directory");
        }
        finally {
            await fs.destroy();
            await native.destroy();
            await memory.destroy();
        }
    });
}
for (const phase of ["lookup", "put"] as const)
    test(`materialization preserves a competing S3 marker during ${phase}`, async () => {
        const { native, transport } = await fixture(), mkdir = native.mkdir!;
        const put = transport.putObject.bind(transport);
        let raced = false;
        native.mkdir = async (...args) => {
            if (phase === "lookup" && !raced && args[3]?.materialize) {
                raced = true;
                await put({ Bucket: "bucket", Key: "parent/", Body: new Uint8Array(), Metadata: { "virtual-bash-mode": String(0o711) } });
            }
            return mkdir(...args);
        };
        transport.putObject = async (...args) => {
            if (phase === "put" && !raced && args[0].Key === "parent/") {
                raced = true;
                await put({ Bucket: "bucket", Key: "parent/", Body: new Uint8Array(), Metadata: { "virtual-bash-mode": String(0o711) } });
            }
            return put(...args);
        };
        try {
            await mkdirFusePath(native, "/parent/child", { recursive: true });
            assert.equal(raced, true);
            assert.equal((await statFusePath(native, "/parent")).mode! & 0o777, 0o711);
        }
        finally {
            await native.destroy();
        }
    });
for (const policy of ["readonly-mount", "write-boundary"] as const) {
    test(`implicit materialization respects ${policy} before writing markers`, async () => {
        const { native, transport } = await fixture();
        const fs = policy === "readonly-mount" ? createMountFuseFileSystem([{ path: "/", core: native, readOnly: true }])
            : scopeFuseFileSystem(native, () => { }, new AbortController().signal, { writableRoots: [] });
        const before = transport.requests.length;
        try {
            await assert.rejects(mkdirFusePath(fs, "/parent/child", { recursive: true }), { code: policy === "readonly-mount" ? "EROFS" : "EACCES" });
            assert.ok(transport.requests.slice(before).every(request => request.operation !== "putObject"));
            assert.equal((await statFusePath(native, "/parent/child")).implicitDirectory, true);
        }
        finally {
            await fs.destroy();
            await native.destroy();
        }
    });
}
