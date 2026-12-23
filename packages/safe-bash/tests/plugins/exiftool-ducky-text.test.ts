import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool reads Ducky text and preserves the separate JPEG comment", async t => {
  const header = Buffer.from("ffd8ffec00334475636b79000300100000000600530074007500640069006f000200120000000700430061006600e90020006400750000fffe00054f6c64ffda0002", "hex");
  const input = Buffer.concat([header, Buffer.alloc(128 * 1024), Buffer.from([255, 217])]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", input);
  const read = fs.read.bind(fs);
  fs.read = async (ino, fh, offset, size, options) => {
    assert.ok(Number(offset) + size <= header.length || Number(offset) >= input.length - 2, "metadata extraction must not read the pixel stream");
    return read(ino, fh, offset, size, options);
  };
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const json = await shell.exec("exiftool -j -Comment -Copyright /image.jpg");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(json.stderr, "");
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "/image.jpg", Comment: "Café du", Copyright: "Studio" }]);
  const comments = await shell.exec("exiftool -a -s3 -Comment /image.jpg");
  assert.equal(comments.exitCode, 0, comments.stderr);
  assert.equal(comments.stderr, "");
  assert.deepEqual(comments.stdout.trimEnd().split("\n").sort(), ["Café du", "Old"]);
  fs.read = read;
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), input);
});
