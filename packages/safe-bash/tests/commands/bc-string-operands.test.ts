import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc rejects numeric string operands and retains string output", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", {
    stdin: 'a=7\n1+"x"\na="x"\nsqrt("x")\na\n"literal"; print "\\n", 2\n',
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "7\nliteral\n2");
  assert.equal(result.stderr, "(standard_in) 2: syntax error\n(standard_in) 3: syntax error\n(standard_in) 4: syntax error\n");
});
