import assert from "node:assert/strict";
import test from "node:test";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled sed rejects repeated BRE stars while accepting ERE composition", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const invalid = await shell.exec("sed 's/a**/X/g'", { stdin: "aa b\n" });
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.match(invalid.stderr, /repetition/);
  const valid = await shell.exec("sed -E 's/a**/X/g'", { stdin: "aa b\n" });
  assert.equal(valid.exitCode, 0, valid.stderr);
  assert.equal(valid.stdout, "X XbX\n");
  assert.equal(valid.stderr, "");
});
