import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";


import assert from "node:assert/strict";
import test from "node:test";
import { Budget, resolveLimits } from "../../src/shell/runtime.js";
import { ShellLimitError } from "../../src/shell/types.js";
import { Shell } from "../../src/shell/shell.js";
import * as filesystem from "@poe-code/safe-fs/core";

for (const reason of [false, 0, null, ""]) {
  test(`retained filesystem cleanup shares the operation counter after cancellation with ${String(reason)}`, () => {
    const controller = new AbortController();
    const budget = new Budget(resolveLimits({ maxFileSystemOperations: 2 }), controller.signal);
    try {
      budget.fileSystemOperation();
      controller.abort(reason);
      assert.throws(() => budget.fileSystemOperation(), error => Object.is(error, reason));
      budget.fileSystemCleanupOperation();
      assert.throws(() => budget.fileSystemCleanupOperation(), error => error instanceof ShellLimitError && error.limit === "maxFileSystemOperations");
      assert.equal(budget.signal.reason, reason);
    } finally { budget.close(); }
  });
}

test("retained filesystem cleanup cannot create extra ordinary operation capacity", () => {
  const budget = new Budget(resolveLimits({ maxFileSystemOperations: 2 }));
  try {
    budget.fileSystemCleanupOperation();
    budget.fileSystemOperation();
    assert.throws(() => budget.fileSystemOperation(), error => error instanceof ShellLimitError && error.limit === "maxFileSystemOperations");
  } finally { budget.close(); }
});

for (const reason of [false, 0, null, ""]) {
  test(`actual Shell retains owned cleanup while ordinary filesystem access rejects ${String(reason)}`, async () => {
    const fs = filesystem.createMemoryFuseFileSystem();
    const controller = new AbortController();
    const shell = new Shell({ fs: fs });
    let calls = 0;
    await writeFuseFile(fs, "/outside", new Uint8Array([2]));
    shell.commands.register({ name: "cleanup-owned", async execute(context) {
      const owned = await context.fs.mkdir!(context.fs.root, new TextEncoder().encode("owned"), 0o700, { ownCleanup: true, signal: context.signal });
      assert.ok(owned.cleanup);
      await context.fs.forget(owned.ino, 1);
      context.registerCleanup!(async () => { calls++; await owned.cleanup!.remove(); });
      controller.abort(reason);
      await assert.rejects(context.fs.getattr(context.fs.root), error => Object.is(error, reason));
      return { exitCode: 0 };
    } });
    try {
      await assert.rejects(shell.exec("cleanup-owned", { signal: controller.signal }), error => Object.is(error, reason));
      assert.equal(calls, 1);
      await assert.rejects(statFusePath(fs, "/owned", { followFinal: false }), error => error instanceof filesystem.FsError && error.code === "ENOENT");
      assert.deepEqual(await readFuseFile(fs, "/outside"), Uint8Array.of(2));
      assert.equal((await shell.exec(":")).exitCode, 0);
    } finally { await shell.dispose(); }
  });
}
