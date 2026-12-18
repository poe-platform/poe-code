import assert from "node:assert/strict";
import test from "node:test";
import { linkFusePath, mkdirFusePath, setattrFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published cp shares and releases preservation memory through the shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(cpCommands());
  shell.use({ name: "held-copy", setup(host) {
    host.commands.register({ name: "held-copy", async execute(context) {
      const release = context.memoryBudget!.reserve(65536);
      try { return await context.invoke!("cp", ["-R", "--preserve=links,timestamps", "/s", "/held"]); }
      finally { release(); }
    } });
  } });
  try {
    await mkdirFusePath(fs, "/s");
    await writeFuseFile(fs, "/s/first", new Uint8Array());
    await linkFusePath(fs, "/s/first", "/s/second");
    await setattrFusePath(fs, "/s/first", { atimeNs: 123n, mtimeNs: 456n });
    await assert.rejects(shell.exec("cp -R --preserve=links,timestamps /s /small", { limits: { maxMemoryBytes: 0 } }), { limit: "maxMemoryBytes" });
    await assert.rejects(statFusePath(fs, "/small"), { code: "ENOENT" });
    await assert.rejects(shell.exec("held-copy", { limits: { maxMemoryBytes: 65536 } }), { limit: "maxMemoryBytes" });
    await assert.rejects(statFusePath(fs, "/held"), { code: "ENOENT" });
    const result = await shell.exec("cp -R --preserve=links,timestamps /s /one; cp -R --preserve=links,timestamps /s /two", { limits: { maxMemoryBytes: 65536 } });
    assert.equal(result.exitCode, 0, result.stderr);
    for (const directory of ["one", "two"]) {
      const first = await statFusePath(fs, `/${directory}/first`);
      assert.equal(first.ino, (await statFusePath(fs, `/${directory}/second`)).ino);
      assert.equal(first.mtimeNs, 456n);
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
