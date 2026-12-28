import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { sleepCommands } from "../../src/commands/sleep/index.js";
import { envCommands } from "../../src/commands/env/index.js";
import { timeoutCommands } from "../../src/commands/timeout/index.js";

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

test("published sleep preserves malformed operand bytes through shell and wrapper dispatch", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(sleepCommands()).use(envCommands()).use(timeoutCommands());
  try {
    for (const locale of ["C", "C.UTF-8"]) {
      // Recorded GNU coreutils diagnostics distinguish FF, 80, and U+FFFD.
      const intervals = locale === "C"
        ? ["'\\377'", "'\\200'", "'\\357\\277\\275'"]
        : ["‘\\377’", "‘\\200’", "‘�’"];
      for (const command of ["sleep", "env sleep", "timeout 1 sleep"]) {
        assert.partialDeepStrictEqual(await shell.exec(
          `LC_ALL=${locale} ${command} $'\\xff' 0 -- $'\\x80' $'\\xef\\xbf\\xbd'`,
        ), {
          exitCode: 1, stdout: "",
          stderr: intervals.map(value => `sleep: invalid time interval ${value}\n`).join("")
            + "Try 'sleep --help' for more information.\n",
        });
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
