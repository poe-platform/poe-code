import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSeqCommand } from "../../src/commands/seq/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled seq respects information prefixes and operand boundaries", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSeqCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const help = await shell.exec("seq --he > /help");
  assert.equal(help.exitCode, 0, help.stderr);
  assert.equal(help.stdout, "");
  assert.equal(help.stderr, "");
  const contents = await readFuseFile(fs, "/help");
  assert.ok(Buffer.from(contents).toString().startsWith("Usage: seq "));
  const operand = await shell.exec("seq 2 --help");
  assert.equal(operand.exitCode, 1);
  assert.equal(operand.stdout, "");
  assert.equal(operand.stderr, "seq: invalid floating point argument: '--help'\nTry 'seq --help' for more information.\n");
  assert.deepEqual(await readFuseFile(fs, "/help"), contents);
});
