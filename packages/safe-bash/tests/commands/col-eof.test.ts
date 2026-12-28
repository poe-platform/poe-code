import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { colCommands } from "../../src/commands/col/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled col leaves discarded input empty and terminates visible text", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(colCommands());
  try {
    for (const [command, input, expected] of [
      ["col", "\x07", ""], ["col -f", "\r", ""], ["col", "text", "text\n"],
    ] as const) {
      const result = await shell.exec(`${command} > /result`, { stdin: Buffer.from(input) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, "");
      assert.equal(result.stderr, "");
      assert.equal(Buffer.from(await readFuseFile(fs, "/result")).toString(), expected);
    }
  } finally { await shell.dispose(); }
});

test("bundled col preserves half-line EOF bytes through stdout and redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, env: { LC_ALL: "C.UTF-8" } }).use(colCommands());
  try {
    // Recorded from util-linux col 2.39.3.
    for (const [command, input, expected] of [
      ["col", "\x1b\tX\v\n", "\nX"],
      ["col -bx", "A\x1b\tX\vY", "A Y\n X"],
      ["col -f", "\x1b\tX\v\n", "\x1b9\rX\x1b9\r"],
    ] as const) {
      const result = await shell.exec(command, { stdin: Buffer.from(input) });
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.from(result.stdoutBytes), Buffer.from(expected));
      const redirected = await shell.exec(`${command} > /result`, { stdin: Buffer.from(input) });
      assert.equal(redirected.exitCode, 0, redirected.stderr);
      assert.equal(redirected.stdout, "");
      assert.equal(redirected.stderr, "");
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/result")), Buffer.from(expected));
    }
  } finally { await shell.dispose(); }
});
