import { rmdirFusePath } from "@poe-code/safe-fs/runtime-core";
import { mkdirFusePath, statFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "../../../src/contracts/index.js";
import type { FsOptions } from "../../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../../src/fs/memory/index.js";
import { createReadOnlyFuseFileSystem } from "../../../src/fs/readonly/index.js";

test("readonly rmdir always rejects before delegate access, path checks, or options access", async () => {
  class GuardedMemory extends createMemoryFuseFileSystem {
    override async rmdir(): Promise<never> { assert.fail("rmdir delegate"); }
    override async rm(): Promise<never> { assert.fail("rm delegate"); }
  }
  const backing = new GuardedMemory();
  await mkdirFusePath(backing, "/empty");
  const filesystem = createReadOnlyFuseFileSystem(backing);
  const options: FsOptions = { get signal() { return assert.fail("options read before readonly denial"); } };
  for (const path of ["/empty", "relative/../missing", "", "\0"]) {
    await assert.rejects(rmdirFusePath(filesystem, path, options), (error: unknown) => {
      assert.ok(error instanceof FsError);
      assert.equal(error.code, "EROFS");
      assert.equal(error.path, path);
      assert.equal(error.syscall, "rmdir");
      return true;
    });
  }
  assert.equal((await statFusePath(backing, "/empty")).type, "directory");
});
