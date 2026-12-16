import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { joinCommands } from "../../src/commands/join/index.js";

test("bundled join preserves GNU argument diagnostics and valid output selection", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/left", new TextEncoder().encode("a left\n"));
  await writeFuseFile(fs, "/right", new TextEncoder().encode("a right\n"));
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(joinCommands());
  try {
    for (const [args, diagnostic] of [
      ["-a 3", "invalid file number: '3'"],
      ["-o 0.1", "invalid field specifier: '0.1'"],
      ["-o 3.1", "invalid file number in field spec: '3.1'"],
    ]) {
      const result = await shell.exec(`join ${args} /left /right`);
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, `join: ${diagnostic}\n`);
    }
    const result = await shell.exec("join -a 1 -o 0,1.2,2.2 /left /right");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "a left right\n");
  } finally { await shell.dispose(); }
});
