import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvclean charges error-row formatting before emitting it", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands({ limits: { maxWork: 250 } }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/input.csv", new TextEncoder().encode('a,b\n"' + '"'.repeat(32) + '"\n'));
  const result = await shell.exec("csvclean --length-mismatch --omit-error-rows /input.csv");
  assert.equal(result.exitCode, 78);
  assert.equal(result.stdout, "a,b\n");
  assert.equal(result.stderr, "line_number,msg,a,b\n");
});
