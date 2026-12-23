import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool writes reports directly and in command substitution without overwriting", async t => {
  const jpeg = new Uint8Array(Buffer.from(
    "ffd8ffe1003a4578696600004d4d002a00000008000187690004000000010000001a00000000" +
    "000188270003000000030000002c00000000006400c80190ffd9", "hex"));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", jpeg);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const script of [
    "exiftool -w txt -s3 -ISO image.jpg",
    'report=$(exiftool -w %f-%e.txt -s3 -ISO image.jpg); exiftool -p "$report" image.jpg',
  ]) {
    const result = await shell.exec(script);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, "    1 output files created\n");
  }
  const conflict = await shell.exec("exiftool -textOut txt -s3 -ISO image.jpg");
  assert.equal(conflict.exitCode, 1);
  assert.equal(conflict.stderr, "Output file image.txt already exists for image.jpg\n");
  for (const name of ["image.txt", "image-jpg.txt"]) {
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/" + name)), "100, 200, 400\n");
  }
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), jpeg);
});
