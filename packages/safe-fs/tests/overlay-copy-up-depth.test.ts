import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { readFuseFile, resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";

const bytes = (text: string) => new TextEncoder().encode(text);

for (const depth of [100, 1000]) {
  test.each(["empty", "whiteout", "opaque"])(`overlay copy-up bounds visibility and authority work at depth ${depth} with %s markers`, async markers => {
    const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
    const overlay = createOverlayFuseFileSystem({ lower, upper });
    let parent = lower.root;
    try {
      for (let index = 0; index < depth; index++) {
        const entry = await lower.mkdir!(parent, bytes("d"), 0o755);
        if (parent !== lower.root) await lower.forget(parent, 1);
        parent = entry.ino;
      }
      const file = await lower.create!(parent, bytes("file"), { flag: "w" });
      await lower.release(file.ino, file.fh);
      await lower.forget(file.ino, 1);
      await lower.forget(parent, 1);
      const path = "/d".repeat(depth) + "/file";
      const retained = await resolveFusePath(overlay, path);
      try {
        // Mutate after lookup so copy-up must refresh retained visibility.
        if (markers !== "empty") {
          await mkdirFusePath(lower, "/deleted");
          await overlay.rmdir!(overlay.root, bytes("deleted"));
          if (markers === "opaque") {
            const recreated = await overlay.mkdir!(overlay.root, bytes("deleted"), 0o755);
            await overlay.forget(recreated.ino, 1);
          }
        }
        const access = vi.spyOn(lower, "access"), getattr = vi.spyOn(lower, "getattr");
        const original = Set.prototype.has;
        let probes = 0, characters = 0;
        Set.prototype.has = function (key) {
          if (typeof key === "string" && key.startsWith("/d")) { probes++; characters += key.length; }
          return original.call(this, key);
        };
        let handle;
        try { handle = await overlay.open(retained.ino, { access: "readwrite" }); }
        finally { Set.prototype.has = original; }
        const accesses = access.mock.calls.length, attributes = getattr.mock.calls.length;
        access.mockRestore(); getattr.mockRestore();
        try {
          assert.equal(await overlay.write!(retained.ino, handle, 0n, Uint8Array.of(7)), 1);
        } finally { await overlay.release(retained.ino, handle); }
        assert.deepEqual(await readFuseFile(upper, path), Uint8Array.of(7));
        assert.deepEqual(await readFuseFile(lower, path), new Uint8Array());
        assert.ok(probes <= 8 * (depth + 1), `expected linear visibility work, received ${probes} probes`);
        assert.ok(characters <= 8 * (depth + 1) * path.length, `repeated ancestor scans processed ${characters} pathname characters`);
        assert.ok(accesses <= 8 * (depth + 1), `expected linear authority work, received ${accesses} lower access calls`);
        assert.ok(attributes <= 8 * (depth + 1), `expected linear metadata work, received ${attributes} lower getattr calls`);
      } finally { await retained.forget(); }
    } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
  });
}

for (const depth of [64, 256]) {
  for (const merged of [false, true]) {
    test.each(["empty", "whiteout", "opaque"])(`overlay directory copy-up bounds visibility work at depth ${depth}, merged ${merged}, with %s markers`, async markers => {
      const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
      const overlay = createOverlayFuseFileSystem({ lower, upper });
      const suffix = "/d".repeat(depth) + "/file";
      try {
        for (const layer of merged ? [lower, upper] : [lower]) {
          let parent = (await layer.mkdir!(layer.root, bytes("tree"), 0o755)).ino;
          for (let index = 0; index < depth; index++) {
            const child = await layer.mkdir!(parent, bytes("d"), 0o755);
            await layer.forget(parent, 1);
            parent = child.ino;
          }
          if (layer === lower) {
            const file = await lower.create!(parent, bytes("file"), { flag: "wx", access: "write" });
            try { await lower.write!(file.ino, file.fh, 0n, bytes("ok")); }
            finally { await lower.release(file.ino, file.fh); await lower.forget(file.ino, 1); }
          }
          await layer.forget(parent, 1);
        }
        if (markers !== "empty") {
          await mkdirFusePath(lower, "/deleted");
          await overlay.rmdir!(overlay.root, bytes("deleted"));
          if (markers === "opaque") await mkdirFusePath(overlay, "/deleted");
        }
        const original = Set.prototype.has;
        let probes = 0, characters = 0;
        Set.prototype.has = function (key) {
          if (typeof key === "string" && key.startsWith("/tree")) { probes++; characters += key.length; }
          return original.call(this, key);
        };
        try { await renameFusePath(overlay, "/tree", "/moved"); }
        finally { Set.prototype.has = original; }
        assert.deepEqual(await readFuseFile(overlay, "/moved" + suffix), bytes("ok"));
        assert.deepEqual(await readFuseFile(lower, "/tree" + suffix), bytes("ok"));
        await assert.rejects(resolveFusePath(overlay, "/tree"), { code: "ENOENT" });
        assert.ok(probes <= 8 * (depth + 2), `expected linear visibility work, received ${probes} probes`);
        assert.ok(characters <= 8 * (depth + 2) * ("/tree" + suffix).length, `repeated ancestor scans processed ${characters} pathname characters`);
      } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
    });
  }
}

test("overlay copy-up still invalidates open directories and directory revisions", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  await writeFuseFile(lower, "/file", bytes("lower"));
  const retained = await resolveFusePath(overlay, "/file");
  const directory = await overlay.opendir(overlay.root);
  try {
    const before = await overlay.getattr(overlay.root);
    assert.ok(before.revision);
    const handle = await overlay.open(retained.ino, { access: "readwrite" });
    await overlay.release(retained.ino, handle);
    await assert.rejects(overlay.readdir(overlay.root, directory, 0n, 1), { code: "EAGAIN" });
    await assert.rejects(overlay.getattr(overlay.root, undefined, { expected: before.revision }), { code: "EAGAIN" });
  } finally {
    await overlay.releasedir(overlay.root, directory);
    await retained.forget(); await overlay.destroy(); await lower.destroy(); await upper.destroy();
  }
});

test.each([false, true])("overlay copy-up rejects retained lower descendants after ancestor removal, recreated: %s", async recreate => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  await mkdirFusePath(lower, "/dir/nested", { recursive: true });
  await writeFuseFile(lower, "/dir/nested/file", bytes("lower"));
  const retained = await resolveFusePath(overlay, "/dir/nested/file");
  try {
    await removeFusePath(overlay, "/dir", { recursive: true });
    if (recreate) await mkdirFusePath(overlay, "/dir");
    await assert.rejects(overlay.open(retained.ino, { access: "readwrite" }), { code: "ENOENT" });
    await assert.rejects(resolveFusePath(upper, "/dir/nested"), { code: "ENOENT" });
    assert.deepEqual(await readFuseFile(lower, "/dir/nested/file"), bytes("lower"));
  } finally { await retained.forget(); await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});
