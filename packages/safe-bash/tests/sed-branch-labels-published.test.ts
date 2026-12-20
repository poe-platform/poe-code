import assert from "node:assert/strict";
import test from "node:test";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled sed reports undefined labels as fatal before executing addressed branches", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("sed '2b absent'", { stdin: "a\n" });
  assert.equal(result.exitCode, 4);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "sed: can't find label for jump to `absent'\n");
});
