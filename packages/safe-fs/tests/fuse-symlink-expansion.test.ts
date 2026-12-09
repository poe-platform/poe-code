import { symlinkFusePath, mkdirFusePath } from '../src/fs/fuse-path-mutations.js';
import { writeFuseFile } from '../src/fs/fuse-runtime.js';
import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/index.js";
import { resolveFusePath } from "../src/fs/fuse-runtime.js";
test("unlimited symlink traversal rejects recursive expansion with a growing suffix", async () => {
    const memory = createMemoryFuseFileSystem();
    await symlinkFusePath(memory, "loop/child", "/loop");
    const native = memory;
    let reads = 0;
    const fs = { ...native, async readlink(...args: Parameters<typeof native.readlink>) {
            assert.ok(++reads < 8, "recursive expansion must stop before the suffix grows unbounded");
            return native.readlink(...args);
        } };
    await assert.rejects(resolveFusePath(fs, "/loop", { maxSymlinks: Infinity }), { code: "ELOOP" });
    assert.equal(reads, 1);
});
test("hardlinked relative symlinks can resolve differently in distinct parents", async () => {
    const memory = createMemoryFuseFileSystem();
    await mkdirFusePath(memory, "/next/next", { recursive: true });
    await writeFuseFile(memory, "/next/next/link", new Uint8Array([1]));
    await symlinkFusePath(memory, "next/link", "/link");
    const fs = memory;
    const link = await resolveFusePath(fs, "/link", { followFinal: false });
    const directory = await resolveFusePath(fs, "/next");
    const linked = await fs.link!(link.ino, directory.ino, new TextEncoder().encode("link"));
    await fs.forget(linked.ino, 1);
    await directory.forget();
    await link.forget();
    const resolved = await resolveFusePath(fs, "/link", { maxSymlinks: Infinity });
    assert.equal(resolved.attr.type, "file");
    await resolved.forget();
});
