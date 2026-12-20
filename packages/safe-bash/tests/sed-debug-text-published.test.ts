import assert from "node:assert/strict";
import test from "node:test";
import { sedCommands } from "../src/commands/sed/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";

test("bundled sed separates LF debug text from NUL record output in quiet mode", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(sedCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const result = await shell.exec("sed --debug -nz 'i before'", { stdin: "aa\0" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout,
    "SED PROGRAM:\n  i\\before\n\n" +
    "INPUT:   'STDIN' line 1\nPATTERN: aa\n" +
    "COMMAND: i\\before\n\nbefore\0END-OF-CYCLE:\n");
});
