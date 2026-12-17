import assert from "node:assert/strict";
import test from "node:test";
import { statCommands } from "../../src/commands/stat/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("published stat exposes device fields in the shell and command substitutions", async () => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(statCommands());
  try {
    for (const script of [
      "stat -c '%r|%R|%Hd|%Ld|%Hr|%Lr' /",
      'value=$(stat -c "%r|%R|%Hd|%Ld|%Hr|%Lr" /); stat --printf="$value\\n" /',
    ]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "0|0|0|0|0|0\n");
      assert.equal(result.stderr, "");
    }
    const context = await shell.exec("stat -c '%n|%C|%F' /");
    assert.equal(context.exitCode, 1);
    assert.equal(context.stdout, "/|?|directory\n");
    assert.match(context.stderr, /security context/);
  } finally { await shell.dispose(); }
});
