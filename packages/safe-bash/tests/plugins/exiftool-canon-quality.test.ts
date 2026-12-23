import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool displays Canon RAW quality and preserves numeric output", async t => {
  // Big-endian Canon MakerNote camera settings, Quality = 4.
  const input = new Uint8Array(Buffer.from(
    "ffd8ffe100604578696600004d4d002a000000080002010f0002000000060000002687690004000000010000002c0000000043616e6f6e000001927c00070000001a0000003e000000000001000100030000000400000050000000000008000000000004ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/image.jpg", input);
  for (const [selector, expected] of [["-Quality", "RAW\n"], ["-n -Quality", "4\n"]]) {
    const result = await shell.exec(`exiftool -s3 ${selector} image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
});
