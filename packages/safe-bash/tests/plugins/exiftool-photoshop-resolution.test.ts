import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";
import { printfCommands } from "../../src/commands/printf/index.js";

test("bundled ExifTool reads Photoshop resolution without acquiring JPEG pixels", async t => {
  const header = Buffer.from("ffd8ffe000104a46494600010200000100010000ffed002c50686f746f73686f7020332e30003842494d03ed00000000001000908000000100010048000000020002ffda0002", "hex");
  const input = Buffer.concat([header, Buffer.alloc(128 * 1024), Buffer.from([255, 217])]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", input);
  const read = fs.read.bind(fs);
  fs.read = async (ino, fh, offset, size, options) => {
    assert.ok(Number(offset) + size <= header.length || Number(offset) >= input.length - 2, "metadata reads must skip the pixel stream");
    return read(ino, fh, offset, size, options);
  };
  const shell = new Shell({ fs }).use(exiftoolCommands()).use(printfCommands());
  t.after(() => shell.dispose());
  const json = await shell.exec("exiftool -j -XResolution -YResolution -DisplayedUnitsX -DisplayedUnitsY image.jpg");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(json.stderr, "");
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "image.jpg", XResolution: 144.5, YResolution: 72, DisplayedUnitsX: "inches", DisplayedUnitsY: "cm" }]);
  const raw = await shell.exec("printf '%s\\n' \"$(exiftool -s3 -DisplayedUnitsY# image.jpg)\"");
  assert.equal(raw.exitCode, 0, raw.stderr);
  assert.equal(raw.stderr, "");
  assert.equal(raw.stdout, "2\n");
  fs.read = read;
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), input);
});
