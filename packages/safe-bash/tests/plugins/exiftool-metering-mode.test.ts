import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool displays MeteringMode Other while retaining numeric output", async t => {
  // Big-endian IFD0 -> ExifIFD, SHORT MeteringMode = 255.
  const bytes = new Uint8Array(Buffer.from(
    "ffd8ffe100344578696600004d4d002a00000008000187690004000000010000001a00000000" +
    "0001920700030000000100ff000000000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/metering.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const [selector, expected] of [
    ["-MeteringMode", "Other\n"], ["-n -MeteringMode", "255\n"], ["-MeteringMode#", "255\n"],
  ]) {
    const result = await shell.exec(`exiftool -s3 ${selector} /metering.jpg`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 0, stdout: expected, stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/metering.jpg"), bytes);
});
