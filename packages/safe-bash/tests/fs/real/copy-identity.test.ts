import { createNodeFsBridge } from "@poe-code/safe-fs";
import { linkFusePath, readFuseFile, readlinkFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import { bytes, fixture } from "./helpers.js";

for (const alias of ["same-path", "hardlink", "symlink"] as const) {
  for (const exclusive of [false, true]) {
    test(`native copy rejects ${alias}, exclusive=${exclusive}, before mutation`, async (context) => {
      const { filesystem } = await fixture(context);
      const sentinel = bytes("native identity sentinel");
      await writeFuseFile(filesystem, "/file", sentinel);
      const destination = alias === "same-path" ? "/file" : "/alias";
      if (alias === "hardlink") await linkFusePath(filesystem, "/file", destination);
      if (alias === "symlink") await symlinkFusePath(filesystem, "/file", destination);
      const before = await statFusePath(filesystem, destination, { followFinal: false });
      await assert.rejects(createNodeFsBridge(filesystem).copyFile("/file", destination, exclusive ? 1 : 0), (error: unknown) => {
        assert.ok(error instanceof FsError);
        assert.equal(error.code, exclusive ? "EEXIST" : "EINVAL");
        assert.equal(error.syscall, "copyFile");
        assert.equal(error.path, "/file");
        assert.equal(error.dest, destination);
        return true;
      });
      const after = await statFusePath(filesystem, destination, { followFinal: false });
      for (const key of ["type", "size", "mode", "mtimeNs", "ctimeNs", "birthtimeNs", "dev", "ino", "nlink"] as const) {
        assert.equal(after[key], before[key], key);
      }
      assert.deepEqual(await readFuseFile(filesystem, "/file"), sentinel);
      assert.deepEqual(await readFuseFile(filesystem, destination), sentinel);
      if (alias === "symlink") assert.equal(await readlinkFusePath(filesystem, destination), "/file");
    });
  }
}

test("native identity guard keeps distinct overwrites and exclusive creation supported", async (context) => {
  const { filesystem } = await fixture(context);
  await writeFuseFile(filesystem, "/file", bytes("source"));
  await writeFuseFile(filesystem, "/other", bytes("target"));
  await createNodeFsBridge(filesystem).copyFile("/file", "/other");
  await createNodeFsBridge(filesystem).copyFile("/file", "/new", 1);
  assert.deepEqual(await readFuseFile(filesystem, "/file"), bytes("source"));
  assert.deepEqual(await readFuseFile(filesystem, "/other"), bytes("source"));
  assert.deepEqual(await readFuseFile(filesystem, "/new"), bytes("source"));
});
