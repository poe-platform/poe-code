import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { timeoutCommands } from "../../src/commands/timeout/index.js";
import { envCommands } from "../../src/commands/env/index.js";

test("published timeout retains invalid duration bytes through Shell and env", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { LC_ALL: "C.UTF-8" } }).use(timeoutCommands()).use(envCommands());
  try {
    // Recorded GNU coreutils 9.4/9.10 output, including valid UTF-8 controls.
    for (const [operand, displayed] of [
      ["\\xff", "\\377"], ["\\x80", "\\200"], ["\\xc3", "\\303"],
      ["\\xef\\xbf\\xbd", "�"], ["\\xce\\xbb", "λ"], ["bad", "bad"],
    ]) {
      for (const command of ["timeout", "env timeout"]) {
        for (const args of [`-- $'${operand}'`, `-k $'${operand}' 10`, `--k=$'${operand}' 10`, `-vk$'${operand}' 10`]) {
          const stderr = `timeout: invalid time interval ‘${displayed}’\nTry 'timeout --help' for more information.\n`;
          assert.partialDeepStrictEqual(await shell.exec(`${command} ${args} printf ran`), {
            exitCode: 125, stdout: "", stderr,
            stdoutBytes: new Uint8Array(), stderrBytes: new TextEncoder().encode(stderr),
          });
        }
      }
    }
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
