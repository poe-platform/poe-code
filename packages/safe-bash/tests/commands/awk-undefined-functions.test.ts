import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { awkCommands } from "../../src/commands/awk/index.js";

test("published awk skips unreachable undefined functions and preserves file output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(awkCommands());
  try {
    await writeFuseFile(fs, "/out", new TextEncoder().encode("sentinel"));
    const result = await shell.exec('awk \'BEGIN{print "written">"out";if(0)missing()}\'');
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "written\n");
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
