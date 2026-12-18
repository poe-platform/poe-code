import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc rejects out-of-scope control flow and resumes the next line", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", { stdin: "break\ncontinue\nreturn 7\n2\n" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "2\n");
  assert.equal(result.stderr, "(standard_in) 1: syntax error\n(standard_in) 2: syntax error\n(standard_in) 3: syntax error\n");
});
