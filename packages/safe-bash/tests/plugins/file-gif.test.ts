import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { Shell } from "../../src/shell/shell.js";
import { fileCommands } from "../../src/commands/file/index.js";

test("bundled file describes GIF version and screen size while preserving MIME", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(fileCommands());
  try {
    await writeFuseFile(fs, "/input", Buffer.from("474946383761010001008000004c6971ff00002c00000000010001000002024c01003b", "hex"));
    for (const [command, expected] of [
      ["file -b /input", "GIF image data, version 87a, 1 x 1\n"],
      ["file -bi - < /input", "image/gif; charset=binary\n"],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
  } finally { await shell.dispose(); }
});
