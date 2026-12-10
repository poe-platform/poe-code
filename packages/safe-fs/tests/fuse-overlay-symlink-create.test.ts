import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../src/fs/overlay/fuse.js";
import { mkdirFusePath, symlinkFusePath } from "../src/fs/fuse-path-mutations.js";
import { openFuseFile, readFuseFile, readlinkFusePath, statFusePath, writeFuseFile } from "../src/fs/fuse-runtime.js";

const bytes = (value: string) => new TextEncoder().encode(value);

function fixture() {
  const upper = createMemoryFuseFileSystem(), lower = createMemoryFuseFileSystem();
  const fs = createOverlayFuseFileSystem({ upper, lower });
  onTestFinished(async () => { await fs.destroy(); await upper.destroy(); await lower.destroy(); });
  return { fs, upper, lower };
}

for (const operation of ["writeFile", "w", "a"] as const) {
  for (const [target, path, canonical] of [
    ["dir", "/alias/new.txt", "/dir/new.txt"],
    ["target", "/alias", "/target"],
    ["/dir/target", "/alias", "/dir/target"],
    ["chain", "/alias", "/dir/target"],
  ] as const) {
    test(`overlay ${operation} creates ${canonical} through ${path} -> ${target}`, async () => {
      const { fs, upper, lower } = fixture();
      await mkdirFusePath(fs, "/dir");
      await symlinkFusePath(fs, "dir/target", "/chain");
      await symlinkFusePath(fs, target, "/alias");

      if (operation === "writeFile") await writeFuseFile(fs, path, bytes("created"));
      else {
        const file = await openFuseFile(fs, path, { flag: operation });
        try {
          assert.deepEqual(file.canonicalPath.bytes(), bytes(canonical));
          await fs.write!(file.ino, file.fh, 0n, bytes("created"));
        } finally { await file.release(); }
      }

      assert.deepEqual(await readFuseFile(fs, path), bytes("created"));
      assert.deepEqual(await readFuseFile(upper, canonical), bytes("created"));
      assert.equal(await readlinkFusePath(fs, "/alias"), target);
      await assert.rejects(statFusePath(lower, canonical), { code: "ENOENT" });
    });
  }
}

test("overlay creation preserves read, exclusive, no-follow and missing-parent failures", async () => {
  const { fs } = fixture();
  await symlinkFusePath(fs, "target", "/alias");
  await assert.rejects(openFuseFile(fs, "/alias", { flag: "r" }), { code: "ENOENT" });
  await assert.rejects(openFuseFile(fs, "/alias", { flag: "wx" }), { code: "EEXIST" });
  await assert.rejects(openFuseFile(fs, "/alias", { flag: "w", noFollow: true }), { code: "ELOOP" });
  await assert.rejects(writeFuseFile(fs, "/alias/", bytes("denied")), { code: "ENOENT" });
  await symlinkFusePath(fs, "missing/target", "/nested");
  await assert.rejects(writeFuseFile(fs, "/nested", bytes("denied")), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/target"), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/missing"), { code: "ENOENT" });
});

test("overlay creation still requires the symlink parent path in its owning layer", async () => {
  const { fs, upper, lower } = fixture();
  await mkdirFusePath(lower, "/dir");
  await symlinkFusePath(upper, "dir", "/alias");
  await assert.rejects(writeFuseFile(fs, "/alias/new.txt", bytes("denied")), { code: "ENOENT" });
  await assert.rejects(statFusePath(fs, "/dir/new.txt"), { code: "ENOENT" });
  await assert.rejects(statFusePath(upper, "/dir"), { code: "ENOENT" });
});
