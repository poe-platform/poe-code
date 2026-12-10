import { linkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import { readFuseDirectory, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createOverlayFuseFileSystem } from "../../../src/fs/overlay/index.js";
import { wrapped } from "./helpers.js";

const sentinel = new TextEncoder().encode("overlay alias sentinel");

for (const layer of ["upper", "lower"] as const) {
  for (const alias of ["same-path", "hardlink", "symlink"] as const) {
    test(`${layer} ${alias}: overlay copy rejects before staging or reading source`, async () => {
      const upper = createMemoryFuseFileSystem();
      const lower = createMemoryFuseFileSystem();
      const selected = layer === "upper" ? upper : lower;
      await writeFuseFile(selected, "/file", sentinel);
      const destination = alias === "same-path" ? "/file" : "/alias";
      if (alias === "hardlink") await linkFusePath(selected, "/file", destination);
      if (alias === "symlink") await symlinkFusePath(selected, "/file", destination);
      const sourceBefore = await statFusePath(selected, "/file");
      const targetBefore = await selected.lstat(destination);
      const upperBefore = await readFuseDirectory(upper, "/");
      const lowerBefore = await readFuseDirectory(lower, "/");
      const calls: string[] = [];
      function forbidden(method: string): never {
        calls.push(method);
        throw new FsError("ENOSPC");
      }
      const overlay = createOverlayFuseFileSystem({
        upper: wrapped(upper, {
          async mkdir() { forbidden("mkdir"); },
          async rename() { forbidden("rename"); },
          async rm() { forbidden("rm"); },
          async writeFile() { forbidden("writeFile"); },
          async writeStream() { forbidden("writeStream"); },
          async readFile() { return forbidden("upper.readFile"); },
          readStream() { return forbidden("upper.readStream"); },
        }),
        lower: wrapped(lower, {
          async readFile() { return forbidden("lower.readFile"); },
          readStream() { return forbidden("lower.readStream"); },
        }),
      });
      await assert.rejects(overlay.copyFile("/file", destination), { code: "EINVAL" });
      assert.deepEqual(calls, []);
      assert.deepEqual(await statFusePath(selected, "/file"), sourceBefore);
      assert.deepEqual(await selected.lstat(destination), targetBefore);
      assert.deepEqual(await readFuseDirectory(upper, "/"), upperBefore);
      assert.deepEqual(await readFuseDirectory(lower, "/"), lowerBefore);
      assert.deepEqual(await readFuseFile(selected, "/file"), sentinel);
      assert.deepEqual(await selected.readFile(destination), sentinel);
    });
  }
}

test("overlay distinct lower/upper files with colliding local inode numbers remain copyable", async () => {
  const upper = createMemoryFuseFileSystem();
  const lower = createMemoryFuseFileSystem();
  await writeFuseFile(lower, "/file", sentinel);
  await writeFuseFile(upper, "/other", new TextEncoder().encode("other"));
  const origin = await statFusePath(lower, "/file");
  const target = await statFusePath(upper, "/other");
  assert.equal(origin.dev, target.dev);
  assert.equal(origin.ino, target.ino);
  const overlay = createOverlayFuseFileSystem({ upper, lower });
  await overlay.copyFile("/file", "/other");
  assert.deepEqual(await readFuseFile(lower, "/file"), sentinel);
  assert.deepEqual(await readFuseFile(upper, "/other"), sentinel);
});
