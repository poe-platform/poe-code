import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { sleepCommands } from "../../src/commands/sleep/index.js";

test("the published sleep plugin reports all invalid intervals and accepts help abbreviations", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { LC_ALL: "C" } }).use(sleepCommands({ scheduler: {
    now() { assert.fail("invalid or zero durations must not consult the clock"); },
    setTimeout() { assert.fail("invalid or zero durations must not schedule timers"); },
    clearTimeout() { assert.fail("no timer to clear"); },
  } }));
  try {
    assert.partialDeepStrictEqual(await shell.exec("sleep bad 0 worse > /result"), {
      exitCode: 1, stdout: "",
      stderr: "sleep: invalid time interval 'bad'\nsleep: invalid time interval 'worse'\nTry 'sleep --help' for more information.\n",
    });
    assert.deepEqual(await readFuseFile(fs, "/result"), new Uint8Array());
    const help = await shell.exec("sleep --he");
    assert.equal(help.exitCode, 0, help.stderr);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.startsWith("Usage: sleep NUMBER[SUFFIX]...\n"));
    assert.partialDeepStrictEqual(await shell.exec("sleep 0"), { exitCode: 0, stdout: "", stderr: "" });
  } finally {
    await shell.dispose();
  }
});
