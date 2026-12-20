import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createSedCommand } from "../../src/commands/sed/index.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled sed keeps NUL separators out of multiline character classes", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, commands: new CommandRegistry([createSedCommand()]) });
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("LC_ALL=C.UTF-8 sed -z 'N;s/\\S/X/gm;s/[[:cntrl:]]/Y/gm'", { stdin: "a\nb\0b\na\0" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "XYX\0XYX\0");
});
