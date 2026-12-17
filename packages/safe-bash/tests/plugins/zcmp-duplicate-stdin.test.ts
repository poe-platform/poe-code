import assert from "node:assert/strict";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { zcmpCommands } from "../../src/commands/zcmp/index.js";

test("bundled zcmp validates compressed stdin even when comparing it with itself", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), cwd: "/" }).use(zcmpCommands());
  const valid = gzipSync("hi\n");
  const corrupt = Buffer.from(valid);
  corrupt[corrupt.length - 8] = corrupt[corrupt.length - 8]! ^ 1;
  try {
    const equal = await shell.exec("zcmp - -", { stdin: valid });
    assert.deepEqual([equal.exitCode, equal.stdout, equal.stderr], [0, "", ""]);
    const rejected = await shell.exec("zcmp - -", { stdin: corrupt });
    assert.deepEqual([rejected.exitCode, rejected.stdout, rejected.stderr], [2, "", "zcmp: incorrect data check (CRC)\n"]);
  } finally { await shell.dispose(); }
});
