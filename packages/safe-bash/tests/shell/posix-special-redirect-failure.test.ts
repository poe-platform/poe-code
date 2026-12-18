import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// GNU Bash: redirection failures on direct special builtins terminate POSIX
// scripts even in conditionals; command/builtin prefixes suppress this behavior.
for (const [script, fatal] of [
  ["set -o posix; export x=ready <missing", true],
  ["shopt -so posix; readonly x=ready <missing", true],
  ["set -o posix; : <missing", true],
  ["set -o posix; export x=ready <missing || echo recovered", true],
  ["set -o posix; if export x=ready <missing; then echo loaded; fi", true],
  ["set -o posix; x=ready export x <missing <<<input", true],
  ["set -o posix; command export x=ready <missing", false],
  ["set -o posix; builtin export x=ready <missing", false],
  ["set -o posix; true <missing", false],
  ["set -o posix; set +o posix; export x=ready <missing", false],
  ["export x=ready <missing", false],
] as const) {
  test(`special builtin redirection failure: ${script}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/published", new TextEncoder().encode("old\n"));
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    for (const command of basicCommands()) shell.register(command);
    context.after(() => shell.dispose());

    const result = await shell.exec(`${script}; echo published; echo new > /published`);

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      fatal ? "" : "published\n",
      "shell: line 1: missing: No such file or directory\n",
      fatal ? 1 : 0,
    ]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/published")), fatal ? "old\n" : "new\n");
  });
}

test("POSIX special builtin can return failure after successful redirection", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem() });
  for (const command of basicCommands()) shell.register(command);
  context.after(() => shell.dispose());

  const result = await shell.exec('set -o posix; export bad-name </dev/null; echo "$?"');

  assert.equal(result.stdout, "1\n");
  assert.equal(result.exitCode, 0);
  assert.ok(result.stderr.includes("not a valid identifier"));
});
