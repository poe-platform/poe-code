import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { yqCommands } from "../../src/commands/yq/index.js";

test("bundled yq edits comments and aliases through the shell plugin", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(yqCommands());
  try {
    const result = await shell.exec('yq \'.b alias = "base" | .b line_comment = "reference"\'', {
      stdin: "a: &base 1\nb: 2\n",
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "a: &base 1\nb: *base # reference\n", ""]);
    const cleared = await shell.exec('yq \'... comments = ""\'', { stdin: result.stdout });
    assert.deepEqual([cleared.exitCode, cleared.stdout, cleared.stderr], [0, "a: &base 1\nb: *base\n", ""]);
  } finally { await shell.dispose(); }
});
