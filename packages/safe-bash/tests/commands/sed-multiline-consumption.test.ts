import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createSedCommand } from "../../src/commands/sed/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled sed multiline dot and negated classes preserve LF and NUL", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const pattern of [".", "[^z]"]) {
    const result = await shell.exec(`sed -z 'N;s/${pattern}/X/gm'`, { stdin: "a\nb\0b\na\0" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "X\nX\0X\nX\0");
    assert.equal(result.stderr, "");
  }
});
