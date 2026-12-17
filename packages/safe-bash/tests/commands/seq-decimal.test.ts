import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSeqCommand } from "../../src/commands/seq/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled seq redirects GNU long-double decimal output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSeqCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("seq 0.100000000000000000000 0.100000000000000000000 0.4 > /numbers");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/numbers")).toString(),
    "0.100000000000000000001\n0.200000000000000000003\n0.300000000000000000011\n0.400000000000000000005\n");
  const neighbor = await shell.exec("seq 0.1 0.1 0.4");
  assert.equal(neighbor.exitCode, 0, neighbor.stderr);
  assert.equal(neighbor.stdout, "0.1\n0.2\n0.3\n0.4\n");
  assert.equal(neighbor.stderr, "");
});
