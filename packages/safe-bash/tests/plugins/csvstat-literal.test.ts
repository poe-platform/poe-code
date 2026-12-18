import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvstat accepts literal decimal formats", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/numbers.csv", new TextEncoder().encode("n\n2.5\n"));
  const result = await shell.exec("csvstat -y0 --max --decimal-format bad /numbers.csv");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "bad\n");
});
