import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc rejects malformed statements before execution", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", {
    stdin: 'x=7\nx=9;1 2\nx=9;sqrt()\nx=9;sqrt(x++,9)\nx\n{2;sqrt(9)}\n{99',
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
    exitCode: 0,
    stdout: "7\n2\n3\n",
    stderr: "(standard_in) 2: syntax error\n(standard_in) 3: syntax error\n(standard_in) 4: syntax error\n(standard_in) 7: syntax error\n",
  });
});
