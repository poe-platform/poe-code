import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createSedCommand } from "../../src/commands/sed/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled sed scopes multiline absolute anchors to NUL records", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const [script, expected] of [
    ["sed -z 'N;s/\\`/X/gm'", "Xa\nb\0Xb\na\0"],
    ["sed -z \"N;s/\\'/X/gm\"", "a\nbX\0b\naX\0"],
  ] as const) {
    const result = await shell.exec(script, { stdin: "a\nb\0b\na\0" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
});
