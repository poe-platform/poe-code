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
