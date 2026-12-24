import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { sortCommands } from "../../src/commands/sort/index.js";

test("bundled sort receives the legacy POSIX environment and field span", async t => {
  const shell = new Shell({
    fs: createMemoryFuseFileSystem(),
    env: { LC_ALL: "C", _POSIX2_VERSION: "199209" },
  }).use(sortCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("sort +1 -3", { stdin: "y k b\nz k a\n" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "z k a\ny k b\n");
  assert.equal(result.stderr, "");
});
