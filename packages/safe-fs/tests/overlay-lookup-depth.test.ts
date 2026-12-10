import assert from "node:assert/strict";
import { test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { resolveFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { mkdirFusePath, removeFusePath, renameFusePath } from "../src/fs/fuse-path-mutations.js";

const bytes = (text: string) => new TextEncoder().encode(text);

for (const depth of [100, 1000]) {
  test.each(["empty", "whiteout", "opaque"])(`overlay lookup bounds visibility probes at depth ${depth} with %s markers`, async markers => {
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
      if (markers !== "empty") {
        await mkdirFusePath(lower, "/deleted");
        await overlay.rmdir!(overlay.root, bytes("deleted"));
        if (markers === "opaque") {
          const recreated = await overlay.mkdir!(overlay.root, bytes("deleted"), 0o755);
          await overlay.forget(recreated.ino, 1);
        }
      }
      const original = Set.prototype.has;
      let probes = 0;
      Set.prototype.has = function (key) {
        if (typeof key === "string" && key.startsWith("/d")) probes++;
        return original.call(this, key);
      };
      try {
        const found = await resolveFusePath(overlay, "/d".repeat(depth) + "/file");
        try {
          assert.ok(probes <= 4 * (depth + 1), `expected linear visibility work, received ${probes} probes`);
          await writeFuseFile(lower, "/unrelated", bytes("removed"));
          await overlay.unlink!(overlay.root, bytes("unrelated"));
          probes = 0;
          const refreshed = await resolveFusePath(overlay, "/d".repeat(depth) + "/file");
          await refreshed.forget();
        } finally { await found.forget(); }
      } finally { Set.prototype.has = original; }
      assert.ok(probes <= 4 * (depth + 1), `expected linear visibility work, received ${probes} probes`);
    } finally { await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
  });
}

test("overlay invalidates ancestor visibility for retained directories after removal and recreation", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/dir/nested", { recursive: true });
  await writeFuseFile(lower, "/dir/nested/file", bytes("lower"));
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const retained = await resolveFusePath(overlay, "/dir/nested");
  try {
    const visible = await overlay.lookup(retained.ino, bytes("file"));
    await overlay.forget(visible.ino, 1);
    await removeFusePath(overlay, "/dir", { recursive: true });
    await mkdirFusePath(overlay, "/dir");
    await assert.rejects(overlay.lookup(retained.ino, bytes("file")), { code: "ENOENT" });
    const recreated = await resolveFusePath(overlay, "/dir");
    try { await assert.rejects(overlay.lookup(recreated.ino, bytes("nested")), { code: "ENOENT" }); }
    finally { await recreated.forget(); }
  } finally { await retained.forget(); await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});


test("overlay refreshes retained descendant visibility after rename over a lower directory", async () => {
  const lower = createMemoryFuseFileSystem(), upper = createMemoryFuseFileSystem();
  await mkdirFusePath(lower, "/source/nested", { recursive: true });
  await mkdirFusePath(lower, "/target");
  await writeFuseFile(lower, "/source/nested/file", bytes("copied"));
  const overlay = createOverlayFuseFileSystem({ lower, upper });
  const retained = await resolveFusePath(overlay, "/source/nested");
  try {
    const visible = await overlay.lookup(retained.ino, bytes("file"));
    await overlay.forget(visible.ino, 1);
    await renameFusePath(overlay, "/source", "/target");
    await writeFuseFile(lower, "/source/nested/late", bytes("hidden"));
    await assert.rejects(overlay.lookup(retained.ino, bytes("late")), { code: "ENOENT" });
    const copied = await overlay.lookup(retained.ino, bytes("file"));
    await overlay.forget(copied.ino, 1);
    const directory = await overlay.opendir(retained.ino);
    try {
      const page = await overlay.readdir(retained.ino, directory, 0n, 10);
      assert.deepEqual(page.entries.map(entry => new TextDecoder().decode(entry.name)), ["file"]);
    } finally { await overlay.releasedir(retained.ino, directory); }
  } finally { await retained.forget(); await overlay.destroy(); await lower.destroy(); await upper.destroy(); }
});
