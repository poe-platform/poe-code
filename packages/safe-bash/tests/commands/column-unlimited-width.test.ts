import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { columnCommands } from "../../src/commands/column/index.js";

test("bundled column preserves cells with unlimited output width", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(columnCommands());
  t.after(() => shell.dispose());
  for (const [command, stdout] of [
    ["column -t -W 1 -c 0", "abcdef  x\n"],
    ["column -t -T 1 -c unlimited", "abcdef  x\n"],
    ["column -t -T 1 -c 6", "abc  x\n"],
  ] as const) {
    const result = await shell.exec(command, { stdin: "abcdef x\n" });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
  }
});
