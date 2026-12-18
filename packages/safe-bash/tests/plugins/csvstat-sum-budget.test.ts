import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvstat admits exponent-aligned sum work before expansion", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands({ limits: { maxWork: 8192 } }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/small.csv", new TextEncoder().encode("n\n1\n2\n"));
  const small = await shell.exec("csvstat -y0 --sum /small.csv");
  assert.equal(small.exitCode, 0, small.stderr);
  assert.equal(small.stdout, "3\n");
  await writeFuseFile(fs, "/large.csv", new TextEncoder().encode("n\n1e2048\n1e-2048\n"));
  const expanded = await shell.exec("csvstat -y0 --sum /large.csv");
  assert.equal(expanded.exitCode, 78);
  assert.equal(expanded.stdout, "");
});
