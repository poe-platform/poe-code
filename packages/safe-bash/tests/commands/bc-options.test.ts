import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc receives shell environment options and rejects nonstandard blocks", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  for (const [command, stdin, stdout, stderr] of [
    ["BC_ENV_ARGS=-l bc", "scale\n", "20\n", ""],
    ["POSIXLY_CORRECT=1 bc", "a=1;print 3\na\n", "0\n", "(standard_in) 1: Error: print statement\n"],
    ["bc --warn", "print 3\n2+2\n", "34\n", "(standard_in) 1: (Warning) print statement\n"],
  ]) {
    const result = await shell.exec(command!, { stdin: stdin! });
    assert.equal(result.exitCode, 0, command);
    assert.equal(result.stdout, stdout, command);
    assert.equal(result.stderr, stderr, command);
  }
});
