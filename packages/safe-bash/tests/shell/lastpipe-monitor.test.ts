import assert from "node:assert/strict";
import test from "node:test";
import { Shell, createMemoryFuseFileSystem } from "../../src/core.js";
import { basicCommands } from "../../src/commands/basic.js";

// Recorded GNU Bash behavior; reference commands are not run by these tests.
for (const [options, isolated] of [
  ["set -m", true],
  ["set -o monitor", true],
  ["set -m; set +m", false],
] as const) {
  test(`lastpipe exit respects monitor mode: ${options}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`shopt -s lastpipe; ${options}; true | exit 7; echo survived`, { stdin: "" });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], isolated ? ["survived\n", "", 0] : ["", "", 7]);
  });

  test(`lastpipe read respects monitor mode: ${options}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), backgroundJobs: true });
    context.after(() => shell.dispose());
    for (const command of basicCommands()) shell.register(command);
    const result = await shell.exec(`shopt -s lastpipe; ${options}; x=old; echo new | read x; echo "$x"`, { stdin: "" });
    assert.deepEqual([result.stdout, result.stderr, result.exitCode], [isolated ? "old\n" : "new\n", "", 0]);
  });
}
