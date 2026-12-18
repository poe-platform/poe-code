import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/shell.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

test("bundled csvsort charges replay work by content size", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(csvkitCommands({ limits: { maxWork: 2000 } }));
  t.after(() => shell.dispose());
  for (const size of [8, 128]) {
    const input = `x\n${"b".repeat(size)}\n${"a".repeat(size)}\n`;
    await writeFuseFile(fs, "/rows.csv", new TextEncoder().encode(input));
    const result = await shell.exec("csvsort -y0 -I /rows.csv");
    assert.equal(result.exitCode, size === 8 ? 0 : 78, result.stderr);
    if (size === 8) assert.equal(result.stdout, `x\n${"a".repeat(size)}\n${"b".repeat(size)}\n`);
    else assert.equal(result.stdout, "");
  }
});
