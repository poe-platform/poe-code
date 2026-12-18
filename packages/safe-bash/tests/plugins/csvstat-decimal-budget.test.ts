import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvstat admits decimal temporary storage before formatting", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands({ limits: { maxRetainedBytes: 100_000 } }));
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/numbers.csv", new TextEncoder().encode("n\n2\n"));
  const small = await shell.exec("csvstat -y0 --max --decimal-format %.3f /numbers.csv");
  assert.equal(small.exitCode, 0, small.stderr);
  assert.equal(small.stdout, "2\n");
  const expanded = await shell.exec("csvstat -y0 --max --decimal-format %.4096f /numbers.csv");
  assert.equal(expanded.exitCode, 78);
  assert.equal(expanded.stdout, "");
  assert.ok(expanded.stderr.includes("retained byte budget exceeded"));
});
