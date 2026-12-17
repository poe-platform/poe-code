import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/shell.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { realpathCommands } from "../../src/commands/realpath/index.js";

test("bundled realpath preserves GNU diagnostics, status and quiet-mode boundaries", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(realpathCommands());
  try {
    for (const [script, stdout, stderr] of [
      ["realpath", "", "realpath: missing operand\nTry 'realpath --help' for more information.\n"],
      ["realpath -qe --relative-base=./missing /", "", "realpath: ./missing: No such file or directory\n"],
      ["realpath -e ./missing /", "/\n", "realpath: ./missing: No such file or directory\n"],
      ["realpath -qe ./missing /", "/\n", ""],
    ]) {
      const result = await shell.exec(script!);
      assert.equal(result.exitCode, 1, script);
      assert.equal(result.stdout, stdout, script);
      assert.equal(result.stderr, stderr, script);
    }
  } finally { await shell.dispose(); }
});
