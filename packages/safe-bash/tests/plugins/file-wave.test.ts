import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/shell.js";
import { fileCommands } from "../../src/commands/file/index.js";

test("bundled file describes PCM WAVE metadata through file and stdin routes", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(fileCommands());
  try {
    await writeFuseFile(fs, "/input", Buffer.from("524946463400000057415645666d74201000000001000100401f0000401f000001000800646174611000000080808080808080808080808080808080", "hex"));
    for (const [command, expected] of [
      ["file -b /input", "RIFF (little-endian) data, WAVE audio, Microsoft PCM, 8 bit, mono 8000 Hz\n"],
      ["file -b - < /input", "RIFF (little-endian) data, WAVE audio, Microsoft PCM, 8 bit, mono 8000 Hz\n"],
      ["file -bi /input", "audio/x-wav; charset=binary\n"],
    ] as const) {
      const result = await shell.exec(command);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, expected);
    }
  } finally { await shell.dispose(); }
});
