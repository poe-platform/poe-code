import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";
import { colrmCommands } from "../../src/commands/colrm/index.js";

test("bundled colrm drops right padding at newline and EOF but retains it before text", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(colrmCommands());
  t.after(() => shell.dispose());
  for (const [command, stdin, expected] of [
    ["colrm 2 4", "a\t\na\tX\na\t", "a\na    X\na"],
    ["colrm 1 1", "界\n界X\n界", "\n X\n"],
  ] as const) {
    const result = await shell.exec(command, { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, expected);
    assert.equal(result.stderr, "");
  }
});

test("bundled colrm admits reversed-range padding incrementally", async t => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() }).use(colrmCommands({
    limits: { maxOutputBytes: 128 },
  }));
  t.after(() => shell.dispose());
  const result = await shell.exec("colrm 128 1", { stdin: "a".repeat(128) + "Z" });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "a".repeat(127) + " ");
  assert.match(result.stderr, /output limit exceeded/u);
});
