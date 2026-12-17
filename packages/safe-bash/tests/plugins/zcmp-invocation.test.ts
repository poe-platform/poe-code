import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zcmpCommands } from "../../src/commands/zcmp/index.js";

test("bundled zcmp rejects positional skips and accepts comparison options", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(zcmpCommands());
  try {
    await writeFuseFile(fs, "/a.gz", gzipSync("hi\n"));
    await writeFuseFile(fs, "/a", new TextEncoder().encode("hi\n"));
    const rejected = await shell.exec("zcmp a.gz a 0 0");
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [2, "", "zcmp: extra operand '0'\n"]);
    const compared = await shell.exec("zcmp -i0 -n3 a.gz a");
    assert.deepEqual([compared.exitCode, compared.stdout, compared.stderr], [0, "", ""]);
  } finally { await shell.dispose(); }
});
