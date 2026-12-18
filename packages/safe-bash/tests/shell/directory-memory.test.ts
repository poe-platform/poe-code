import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";

for (const pattern of ["*", "{a,b}*", "**/*"]) {
  test(`glob ${pattern} admits listings and retires them before invoking the command`, async t => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/work/sub", { recursive: true });
    for (const path of ["/work/a", "/work/b", "/work/sub/c"]) await writeFuseFile(fs, path, new Uint8Array());
    const { shell, commands } = setup({ fs, cwd: "/work" });
    t.after(() => shell.dispose());
    let calls = 0;
    commands.register({ name: "available", async execute(context) {
      // The directory memory must have retired in this same invocation.
      const release = context.memoryBudget!.reserve(1024);
      release();
      calls++;
      return { exitCode: 0 };
    } });
    await assert.rejects(shell.exec(`available ${pattern}`, { limits: { maxMemoryBytes: 0 } }), { limit: "maxMemoryBytes" });
    assert.equal(calls, 0);
    const result = await shell.exec(`available ${pattern}; available ${pattern}`, { limits: { maxMemoryBytes: 1024 } });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.equal(calls, 2);
  });
}
