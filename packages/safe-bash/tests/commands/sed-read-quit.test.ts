import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createSedCommand } from "../../src/commands/sed/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled sed reads files over an address range", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/read", Buffer.from("extra\n"));
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("sed '1,2r /read'", { stdin: "a\nb\nc\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\nextra\nb\nextra\nc\n");
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(await readFuseFile(fs, "/read")).toString(), "extra\n");
});

test("bundled sed exposes truncated quit statuses to the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [script, exitCode, stdout] of [["sed 'q 256'", 0, "a\n"], ["sed 'Q 257'", 1, ""]] as const) {
    const result = await shell.exec(script, { stdin: "a\nb\n" });
    assert.equal(result.exitCode, exitCode, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  }
});
