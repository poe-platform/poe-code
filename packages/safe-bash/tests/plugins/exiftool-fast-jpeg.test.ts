import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool retains JPEG ISO in direct and substitution fast reads", async t => {
  // JPEG APP1: little-endian TIFF, ExifIFD pointer, ISO=100.
  const input = new Uint8Array(Buffer.from("ffd8ffe1003445786966000049492a0008000000010069870400010000001a00000000000000010027880300010000006400000000000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.jpg", input);
  for (const flag of ["-fast", "-fast2"]) {
    const command = `exiftool ${flag} -s3 -ISO image.jpg`;
    for (const script of [command, `iso=$(${command}); exiftool -p "$iso" image.jpg`]) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "100\n");
    }
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
});
