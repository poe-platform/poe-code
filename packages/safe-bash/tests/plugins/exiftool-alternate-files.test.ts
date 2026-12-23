import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool keeps primary and alternate tags in direct reads and command substitution", async t => {
  const jpeg = new Uint8Array(Buffer.from(
    "ffd8ffe1003a4578696600004d4d002a00000008000187690004000000010000001a00000000" +
    "000188270003000000030000002c00000000006400c80190ffd9", "hex"));
  const alternate = jpeg.slice();
  alternate[alternate.length - 7] = 200;
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", jpeg);
  await writeFuseFile(fs, "/other.jpg", alternate);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const command = "exiftool -file1 other.jpg -file2 %f.jpg -G8 -a -ISO -File1:ISO -File2:ISO image.jpg";
  const stdout = "[]              ISO                             : 100, 200, 400\n" +
    "[File1]         ISO                             : 200, 200, 400\n" +
    "[File2]         ISO                             : 100, 200, 400\n";
  for (const script of [command, 'value=$(' + command + '); exiftool -p "$value" image.jpg']) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, stdout);
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), jpeg);
  assert.deepEqual(await readFuseFile(fs, "/other.jpg"), alternate);
});
