import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool displays dotted GPSVersionID and preserves raw components", async t => {
  // Little-endian IFD0 -> GPS with GPSVersionID bytes 2, 0, 0, 0.
  const input = new Uint8Array(Buffer.from(
    "ffd8ffe1003445786966000049492a0008000000010025880400010000001a00000000000000" +
    "010000000100040000000200000000000000ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.jpg", input);
  for (const [selector, expected] of [["-GPSVersionID", "2.0.0.0\n"], ["-n -GPSVersionID", "2 0 0 0\n"], ["-GPSVersionID#", "2 0 0 0\n"]]) {
    const result = await shell.exec(`exiftool -s3 ${selector} image.jpg`);
    assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr },
      { exitCode: 0, stdout: expected, stderr: "" });
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
});
