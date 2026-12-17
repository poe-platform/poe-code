import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { zstdCommands } from "../../src/commands/zstd/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled Zstandard retains known file sizes and supports hiding them", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input", new TextEncoder().encode("hi\n"));
  const shell = new Shell({ fs }).use(zstdCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("zstd input && zstd -l input.zst && zstd --no-content-size -c input > hidden.zst && zstd -l hidden.zst && unzstd -c hidden.zst");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  const header = "Frames  Skips  Compressed  Uncompressed  Ratio  Check  Filename\n";
  assert.equal(result.stdout, header + "     1      0      16   B         3   B  0.188  XXH64  input.zst\n"
    + header + "     1      0      16   B                       XXH64  hidden.zst\nhi\n");
});
