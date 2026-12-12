import assert from "node:assert/strict";
import { it } from "node:test";
import sharp, { readImageMetadata } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { defaultStorageCacheBytes, PagedStorageCache } from "@poe-code/safe-fs/storage";
import type { FuseFileSystem, FuseInode } from "@poe-code/safe-fs/runtime-core";
import { runConvertCli, runMontageCli } from "@poe-platform/safe-bash/commands/imagemagick";

// Synthetic object backend: each write creates a revision and deletes its predecessor.
// The object map models remote storage, not memory retained by the command.
function fixture(controller = new AbortController(), cancelAfter = Infinity) {
    const backing = createMemoryFuseFileSystem(), objects = new Map<string, Uint8Array>();
    const counts = { get: 0, put: 0, delete: 0, readBytes: 0, writeBytes: 0 };
    let serial = 0;
    const core = backing;
    const revisions = new Map<FuseInode, Map<number, string>>();
    const fs: FuseFileSystem = {
        ...core,
        async createAnonymous(...args) {
            const created = await core.createAnonymous!(...args);
            revisions.set(created.ino, new Map());
            return created;
        },
        async read(ino, fh, offset, size, options) {
            const bytes = await core.read(ino, fh, offset, size, options);
            if (revisions.has(ino)) { counts.get++; counts.readBytes += bytes.length; }
            return bytes;
        },
        async write(ino, fh, offset, bytes, options) {
            const count = await core.write!(ino, fh, offset, bytes, options);
            const pages = revisions.get(ino);
            if (pages) {
                for (let start = 0; start < count; start += 65536) {
                    const index = Number((offset + BigInt(start)) / 65536n);
                    const previous = pages.get(index);
                    if (previous !== undefined) { objects.delete(previous); counts.delete++; }
                    const key = String(++serial), page = bytes.slice(start, Math.min(start + 65536, count));
                    pages.set(index, key); objects.set(key, page);
                    counts.put++; counts.writeBytes += page.length;
                    if (counts.put === cancelAfter) controller.abort(new Error("cancel scratch I/O"));
                }
            }
            return count;
        },
        async release(ino, fh) {
            try { await core.release(ino, fh); }
            finally {
                const pages = revisions.get(ino);
                if (pages) { for (const key of pages.values()) { objects.delete(key); counts.delete++; } revisions.delete(ino); }
            }
        },
    };
    return { backing, fs, objects, counts, controller };
}

for (const format of ["png", "jpeg"] as const) {
    for (const operation of ["resize", "thumbnail", "append", "montage"] as const) {
        it(`${format} ${operation} batches object scratch I/O within a fixed working set`, async t => {
            const host = fixture();
            for (const [name, width, height, start, end] of [["a", 1254, 1254, [255, 0, 0], [0, 0, 255]], ["b", 1024, 1536, [0, 128, 0], [255, 255, 0]], ["c", 1254, 1254, [0, 0, 255], [255, 255, 255]]] as const) {
                const pixels = new Uint8Array(width * height * 3);
                for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) for (let c = 0; c < 3; c++) pixels[(y * width + x) * 3 + c] = Math.round(start[c]! + (end[c]! - start[c]!) * y / (height - 1));
                const bytes = await sharp(pixels, { raw: { width, height, channels: 3 } }).toFormat(format).toBuffer();
                await writeFuseFile(host.backing, "/" + name, bytes);
            }
            let peak = 0;
            const caches = new Set<PagedStorageCache>();
            const retain = PagedStorageCache.prototype.retain;
            t.mock.method(PagedStorageCache.prototype, "retain", function (this: PagedStorageCache, ...args: Parameters<typeof retain>) {
                retain.apply(this, args); caches.add(this); peak = Math.max(peak, this.residentBytes);
            });
            try {
                const input = { filesystem: host.fs, cwd: "/" };
                const result = operation === "montage"
                    ? await runMontageCli(["a", "b", "c", "-thumbnail", "1024x1024", "-geometry", "1024x1024+20+20", "-tile", "3x1", "out.png"], input)
                    : await runConvertCli(operation === "resize" ? ["a", "-resize", "300x300", "out.png"] : operation === "thumbnail" ? ["a", "-thumbnail", "1024x1024", "out.png"] : ["a", "b", "c", "+append", "out.png"], input);
                assert.equal(result.exitCode, 0);
                const metadata = readImageMetadata(await readFuseFile(host.backing, "/out.png"));
                assert.deepEqual([metadata.width, metadata.height], operation === "resize" ? [300, 300] : operation === "thumbnail" ? [1024, 1024] : operation === "append" ? [3532, 1536] : [3192, 1064]);
                assert.equal(host.objects.size, 0);
                assert.equal(host.counts.delete, host.counts.put);
                assert.deepEqual((await readFuseDirectory(host.backing, "/")).map(entry => Buffer.from(entry.name).toString("utf8")).sort(), ["a", "b", "c", "out.png"]);
                console.log(format, operation, host.counts, { peak });
                assert.ok(host.counts.put < (operation === "resize" ? 400 : 2500));
                assert.ok(host.counts.get < (operation === "resize" ? 650 : 4500));
                assert.ok(peak > 0);
                assert.ok(peak <= defaultStorageCacheBytes);
                for (const cache of caches) assert.equal(cache.residentBytes, 0);
            } finally { t.mock.restoreAll(); }
        });
    }
}

for (const format of ["png", "jpeg"] as const) it(`discards ${format} object scratch revisions on cancellation without publishing output`, async () => {
    const host = fixture(new AbortController(), 10);
    await writeFuseFile(host.backing, "/a", await sharp({ create: { width: 1254, height: 1254, channels: 3, background: "red" } }).toFormat(format).toBuffer());
    await assert.rejects(runConvertCli(["a", "-resize", "300x300", "out.png"], { filesystem: host.fs, cwd: "/" }, undefined, host.controller.signal), { message: "cancel scratch I/O" });
    assert.equal(host.objects.size, 0);
    assert.equal(host.counts.delete, host.counts.put);
    assert.deepEqual((await readFuseDirectory(host.backing, "/")).map(entry => Buffer.from(entry.name).toString("utf8")), ["a"]);
});
