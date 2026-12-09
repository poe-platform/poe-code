import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "../../safe-fs/src/fs/memory/index.js";
import { createMountFuseFileSystem } from "../../safe-fs/src/fs/mount/fuse.js";
import { readFuseFile, writeFuseFile } from "../../safe-fs/src/fs/fuse-runtime.js";
const bytes = (s: string) => new TextEncoder().encode(s);
for (const nested of [false, true]) for (const existing of [false, true]) {
  test(`mixed mount sync admission (nested=${nested}, existing=${existing})`, async () => {
    const root = createMemoryFuseFileSystem(), data = createMemoryFuseFileSystem(), outer = createMemoryFuseFileSystem();
    const noSync = { ...data }; delete noSync.fsync;
    const inner = createMountFuseFileSystem([
      { path: "/", core: root, readOnly: false },
      { path: "/no-sync", core: noSync, readOnly: false },
    ]);
    const fs = nested ? createMountFuseFileSystem([
      { path: "/", core: outer, readOnly: false },
      { path: "/outer", core: inner, readOnly: false },
    ]) : inner;
    const prefix = nested ? "/outer" : "";
    try {
      if (existing) for (const path of ["/file", "/stream"]) {
        await writeFuseFile(root, path, bytes("old")); await writeFuseFile(data, path, bytes("old"));
      }
      await assert.rejects(writeFuseFile(fs, `${prefix}/no-sync/file`, bytes("new"), { flush: true }), { code: "ENOTSUP" });
      if (existing) assert.deepEqual(await readFuseFile(data, "/file"), bytes("old"));
      else await assert.rejects(data.lookup(data.root, bytes("file")), { code: "ENOENT" });
      let acquired = 0, pulls = 0, closes = 0;
      const source = () => ({
        [Symbol.asyncIterator]() { acquired++; return this; },
        async next() { pulls++; return pulls === 1 ? { done: false as const, value: bytes("new") } : { done: true as const, value: undefined }; },
        async return() { closes++; return { done: true as const, value: undefined }; },
      });
      await assert.rejects(writeFuseFile(fs, `${prefix}/no-sync/stream`, source(), { flush: true }), { code: "ENOTSUP" });
      if (existing) assert.deepEqual(await readFuseFile(data, "/stream"), bytes("old"));
      else await assert.rejects(data.lookup(data.root, bytes("stream")), { code: "ENOENT" });
      assert.equal(acquired, 0); assert.equal(pulls, 0); assert.equal(closes, 0);
      await writeFuseFile(fs, `${prefix}/file`, bytes("new"), { flush: true });
      await writeFuseFile(fs, `${prefix}/stream`, source(), { flush: true });
      assert.deepEqual(await readFuseFile(root, "/file"), bytes("new"));
      assert.deepEqual(await readFuseFile(root, "/stream"), bytes("new"));
      assert.equal(acquired, 1); assert.equal(pulls, 2); assert.equal(closes, 1);
    } finally { await fs.destroy(); await inner.destroy(); await root.destroy(); await data.destroy(); await outer.destroy(); }
  });
}
