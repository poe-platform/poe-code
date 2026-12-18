import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { installCommands } from "../../src/commands/install/index.js";

test("bundled install accepts numeric clauses in shell mode arguments", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/source", new TextEncoder().encode("payload"));
  const shell = new Shell({ fs }).use(installCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("install -m +600,u+x /source /target");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
  assert.equal((await statFusePath(fs, "/target")).mode! & 0o7777, 0o700);
});
