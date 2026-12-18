import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem, mdqCommands } from "../../src/index.js";

test("bundled mdq charges quiet capture expansion to the caller's work budget", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(mdqCommands({ limits: { work: 2000, outputBytes: 0 } }));
  t.after(() => shell.dispose());
  const text = "a".repeat(16), stdin = "```\n" + text + "\n```\n";
  for (const copies of [1, 130]) {
    const query = "``` !s/(" + text + ")/" + "$1".repeat(copies) + "/";
    const result = await shell.exec("mdq --quiet '" + query + "'", { stdin });
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
      exitCode: copies === 1 ? 0 : 1, stdout: "", stderr: copies === 1 ? "" : "mdq: work limit exceeded\n"
    });
  }
});
