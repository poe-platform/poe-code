import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool prints shutter fractions while preserving numeric seconds", async t => {
  // Big-endian ExifIFD signed rational ShutterSpeedValue = APEX 3.
  const bytes = new Uint8Array(Buffer.from(
    "ffd8ffe1003c4578696600004d4d002a00000008000187690004000000010000001a00000000" +
    "00019201000a000000010000002c000000000000000300000001ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/photo.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("exiftool -s3 -ShutterSpeedValue -ShutterSpeedValue# /photo.jpg");
  assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
    { exitCode: 0, stdout: "1/8\n0.125\n", stderr: "" });
  assert.deepEqual(await readFuseFile(fs, "/photo.jpg"), bytes);
});
