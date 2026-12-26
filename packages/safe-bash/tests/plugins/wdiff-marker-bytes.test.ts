import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { wdiffCommands } from "../../src/commands/wdiff/index.js";

test("published wdiff preserves custom marker bytes through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/old", Uint8Array.of(97));
  await writeFuseFile(fs, "/new", Uint8Array.of(98));
  const shell = new Shell({ fs, cwd: "/" }).use(wdiffCommands());
  try {
    // GNU wdiff 1.2.2 / GNU diff 3.10, LC_ALL=C.
    for (const [flags, stdoutHex] of [
      ["-w $'\\xff'", "ff612d5d7b2b622b7d"],
      ["--end-insert=$'\\xfe'", "5b2d612d5d7b2b62fe"],
    ]) {
      const result = await shell.exec(`wdiff ${flags} old new`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), stdoutHex);
    }
  } finally { await shell.dispose(); }
});
