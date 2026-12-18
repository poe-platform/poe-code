import assert from "node:assert/strict";
import test from "node:test";
import { bcCommands } from "../../src/commands/bc/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bc preserves assignment and logical-not precedence", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(bcCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("bc", { stdin: "x=3<5; x; !2<3; x=(3<5); x\n" });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "1\n3\n0\n1\n");
  assert.equal(result.stderr, "");
});
