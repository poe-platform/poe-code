import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads alternate sources directly and in command substitution", async t => {
  const jpeg = new Uint8Array(Buffer.from(
    "ffd8ffe1003a4578696600004d4d002a00000008000187690004000000010000001a00000000" +
    "000188270003000000030000002c00000000006400c80190ffd9", "hex"));
  const original = new TextEncoder().encode("the operand is not an image");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", jpeg);
  await writeFuseFile(fs, "/image.raw", original);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const source of ["image.jpg", "%f.jpg"]) {
    const command = `exiftool -srcfile ${source} -s3 -ISO image.raw`;
    for (const script of [command, 'value=$(' + command + '); exiftool -p "$value" image.jpg']) {
      const result = await shell.exec(script);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, "100, 200, 400\n");
    }
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), jpeg);
  assert.deepEqual(await readFuseFile(fs, "/image.raw"), original);
});
