import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSeqCommand } from "../../src/commands/seq/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled seq retains long-double hexadecimal precision through redirection", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSeqCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("seq -f %a 0.1 0.1 > /numbers");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/numbers")).toString(), "0xc.ccccccccccccccdp-7\n");
});
