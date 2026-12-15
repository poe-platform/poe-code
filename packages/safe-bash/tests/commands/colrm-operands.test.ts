import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { colrmCommands } from "../../src/commands/colrm/index.js";

test("bundled colrm accepts unsigned 64-bit columns and ignores extra operands", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(colrmCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["colrm 2 4 ignored", "aef\n"],
    ["colrm 9007199254740992", "abcdef\n"],
    ["colrm 2 18446744073709551615", "a\n"],
  ] as const) {
    const result = await shell.exec(command, { stdin: "abcdef\n" });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
  const overflow = await shell.exec("colrm 18446744073709551616", { stdin: "abcdef\n" });
  assert.equal(overflow.exitCode, 1);
  assert.equal(overflow.stdout, "");
  assert.ok(overflow.stderr.startsWith("colrm: "));
});
