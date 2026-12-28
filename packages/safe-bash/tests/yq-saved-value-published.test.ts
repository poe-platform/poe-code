import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { yqCommands } from "../src/commands/yq/index.js";

test("bundled yq preserves saved values through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(yqCommands());
  try {
    for (const [edit, expected] of [
      [".a.b = 2", '[{"a":{"b":1}},{"a":{"b":2}}]\n'],
      [".a.b += 1", '[{"a":{"b":1}},{"a":{"b":2}}]\n'],
      ['. = {"new": 3}', '[{"a":{"b":1}},{"new":3}]\n'],
      [".", '[{"a":{"b":1}},{"a":{"b":1}}]\n'],
    ]) {
      const result = await shell.exec(`yq -o=json -I=0 '. as $old | ${edit} | [$old,.]' -`, {stdin: "a: {b: 1}\n"});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
