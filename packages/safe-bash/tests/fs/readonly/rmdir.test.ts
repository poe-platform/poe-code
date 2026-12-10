import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import type { FsOptions } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

test("readonly rmdir always rejects before delegate access, path checks, or options access", async () => {
  const backing = createMemoryFuseFileSystem();
  backing.rmdir = async () => assert.fail("rmdir delegate");
  backing.unlink = async () => assert.fail("unlink delegate");
  await mkdirFusePath(backing, "/empty");
  const filesystem = createReadOnlyFuseFileSystem(backing);
  const options: FsOptions = { get signal() { return assert.fail("options read before readonly denial"); } };
  for (const path of ["/empty", "relative/../missing", "", "\0"]) {
    await assert.rejects(filesystem.rmdir!(filesystem.root, Buffer.from(path), options), (error: unknown) => {
      assert.ok(error instanceof FsError);
      assert.equal(error.code, "EROFS");
      return true;
    });
  }
  assert.equal((await statFusePath(backing, "/empty")).type, "directory");
});
