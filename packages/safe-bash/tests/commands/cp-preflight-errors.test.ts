import assert from "node:assert/strict";
import test from "node:test";
import { FsError } from "safe-bash-contracts";
import { mkdirFusePath, readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { cpCommands } from "../../src/commands/cp/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled cp copies readable operands after a permission failure", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/output");
  await writeFuseFile(fs, "/readable", Uint8Array.of(7));
  const lookup = fs.lookup;
  fs.lookup = async (parent, name, options) => {
    if (parent === fs.root && new TextDecoder().decode(name) === "denied") {
      throw new FsError("EACCES", { syscall: "lookup", path: "/denied" });
    }
    return lookup(parent, name, options);
  };
  const shell = new Shell({ fs, cwd: "/" }).use(cpCommands());
  try {
    const result = await shell.exec("cp -v /denied /readable /output");
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "'/readable' -> '/output/readable'\n");
    assert.equal(result.stderr, "cp: EACCES: permission denied, lookup '/denied'\n");
    assert.deepEqual(await readFuseFile(fs, "/output/readable"), Uint8Array.of(7));
    await assert.rejects(statFusePath(fs, "/output/denied"), { code: "ENOENT" });
  } finally { await shell.dispose(); }
});
