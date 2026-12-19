import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool displays InteropIndex labels and preserves raw selectors", async t => {
  // Little-endian IFD0 -> ExifIFD -> InteropIFD containing ASCII R98.
  const bytes = new Uint8Array(Buffer.from(
    "ffd8ffe1004645786966000049492a0008000000010069870400010000001a00000000000000" +
    "010005a00400010000002c00000000000000010001000200040000005239380000000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [selector, expected] of [
    ["-InteropIndex", "R98 - DCF basic file (sRGB)\n"],
    ["-n -InteropIndex", "R98\n"],
    ["-InteropIndex#", "R98\n"],
  ]) {
    const result = await shell.exec(`exiftool -s3 ${selector} /photo.jpg`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 0, stdout: expected, stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), bytes);
});
