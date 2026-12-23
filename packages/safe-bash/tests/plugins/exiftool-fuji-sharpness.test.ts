import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool displays normal Fujifilm sharpness and preserves numeric output", async t => {
  // Little-endian Fujifilm MakerNote, Sharpness = 3.
  const input = new Uint8Array(Buffer.from(
    "ffd8ffe1004045786966000049492a000800000001007c9207001e0000001a0000000000000046554a4946494c4d0c000000010001100300010000000300000000000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.jpg", input);
  for (const [selector, expected] of [["-Sharpness", "0 (normal)\n"], ["-n -Sharpness", "3\n"]]) {
    const result = await shell.exec(`exiftool -s3 ${selector} image.jpg`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expected);
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
});
