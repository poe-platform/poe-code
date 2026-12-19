import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled exiftool preserves Flash labels and numeric command substitution", async t => {
  // Little-endian TIFF with ExifIFD Flash SHORT = 0x5f.
  const bytes = Uint8Array.from(Buffer.from("ffd8ffe1003445786966000049492a0008000000010069870400010000001a00000000000000010009920300010000005f00000000000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/flash.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  for (const [command, expected] of [
    ["exiftool -s3 -Flash /flash.jpg", "Auto, Fired, Red-eye reduction, Return detected\n"],
    ['value=$(exiftool -s3 -Flash# /flash.jpg); exiftool -p "$value" /flash.jpg', "95\n"],
  ] as const) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
  assert.deepEqual(await readFuseFile(fs, "/flash.jpg"), bytes);
});
