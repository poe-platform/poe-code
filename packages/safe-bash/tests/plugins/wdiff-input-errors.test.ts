import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { wdiffCommands } from "../../src/commands/wdiff/index.js";

test("published wdiff returns input error status through Shell without partial output", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/old", new TextEncoder().encode("a"));
  const shell = new Shell({ fs, cwd: "/" }).use(wdiffCommands());
  try {
    const result = await shell.exec("wdiff old absent");
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.startsWith("wdiff: absent: ENOENT:"), result.stderr);
  } finally { await shell.dispose(); }
});
