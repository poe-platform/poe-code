import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvstat supports scientific formatting with upstream zero stripping", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/numbers.csv", new TextEncoder().encode("n\n2.5\n"));
  for (const [format, stdout] of [["%.2e", "2.50e+\n"], ["%.2E", "2.50E+\n"]]) {
    const result = await shell.exec(`csvstat -y0 --max --decimal-format ${format} /numbers.csv`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
  }
});
