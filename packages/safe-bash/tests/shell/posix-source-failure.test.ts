import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { Shell } from "../../src/shell/shell.js";

// Recorded GNU Bash behavior with LC_ALL=C: an unreadable dot/source input
// exits POSIX shells, including conditional contexts; command suppresses it.
for (const [script, fatal] of [
  ["set -o posix; . ./missing", true],
  ["shopt -so posix; . ./missing", true],
  ["set -o posix; . ./missing || echo recovered", true],
  ["set -o posix; if . ./missing; then echo loaded; fi", true],
  ["set -o posix; source ./missing", true],
  ["set -o posix; builtin . ./missing", true],
  ["set -o posix; command . ./missing", false],
  ["set -o posix; set +o posix; . ./missing", false],
  [". ./missing", false],
  ["source ./missing", false],
] as const) {
  test(`source open failure: ${script}`, async context => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/published", new TextEncoder().encode("old\n"));
    const shell = new Shell({ fs, env: { LC_ALL: "C" } });
    shell.register(basicCommands().find(command => command.name === "echo")!);
    context.after(() => shell.dispose());

    const result = await shell.exec(`${script}; echo published; echo new > /published`);

    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [
      fatal ? "" : "published\n",
      "shell: line 1: ./missing: No such file or directory\n",
      fatal ? 1 : 0,
    ]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/published")), fatal ? "old\n" : "new\n");
  });
}

test("POSIX dot recovers from a sourced script returning failure", async context => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/init", new TextEncoder().encode("initialized=yes; return 7"));
  const shell = new Shell({ fs });
  shell.register(basicCommands().find(command => command.name === "echo")!);
  context.after(() => shell.dispose());

  const result = await shell.exec('set -o posix; . ./init; echo "$?:$initialized"');

  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["7:yes\n", "", 0]);
});
