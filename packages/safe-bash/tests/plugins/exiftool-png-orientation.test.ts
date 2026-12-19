import assert from "node:assert/strict";
import { test } from "node:test";
import { crc32 } from "node:zlib";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

function png(orientation: number | undefined, little: boolean): Uint8Array {
  const base = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64");
  // TIFF IFD0: Orientation is one inline unsigned SHORT (ExifTool 13.59 Exif.pm).
  const exif = new Uint8Array(orientation === undefined ? 14 : 26);
  const view = new DataView(exif.buffer);
  exif.set(little ? [73, 73] : [77, 77]);
  view.setUint16(2, 42, little);
  view.setUint32(4, 8, little);
  view.setUint16(8, orientation === undefined ? 0 : 1, little);
  if (orientation !== undefined) {
    view.setUint16(10, 0x0112, little);
    view.setUint16(12, 3, little);
    view.setUint32(14, 1, little);
    view.setUint16(18, orientation, little);
  }
  const chunks = [];
  for (const [type, data] of [["eXIf", exif], ["tEXt", Buffer.from("Title\0Neighbor")]] as const) {
    const chunk = Buffer.alloc(data.length + 12);
    chunk.writeUInt32BE(data.length);
    chunk.write(type, 4);
    chunk.set(data, 8);
    chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4);
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat([base.subarray(0, 33), ...chunks, base.subarray(33)]));
}

for (const [orientation, little] of [[2, true], [6, false], [undefined, true]] as const) {
  test(`bundled exiftool reads PNG IFD0 Orientation ${orientation ?? "absent"}`, async t => {
    const bytes = png(orientation, little);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/image.png", bytes);
    const shell = new Shell({ fs }).use(exiftoolCommands({ limits: { maxInputBytes: bytes.length } }));
    t.after(() => shell.dispose());
    const json = await shell.exec("exiftool -n -j -Orientation -ImageWidth -ImageHeight -Title /image.png");
    assert.equal(json.exitCode, 0, json.stderr);
    assert.equal(json.stderr, "");
    assert.deepEqual(JSON.parse(json.stdout), [{
      SourceFile: "/image.png", ...(orientation === undefined ? {} : { Orientation: orientation }),
      ImageWidth: 1, ImageHeight: 1, Title: "Neighbor",
    }]);
    const values = await shell.exec("exiftool -n -s3 -Orientation -ImageWidth -ImageHeight -Title /image.png");
    assert.equal(values.exitCode, 0, values.stderr);
    assert.equal(values.stderr, "");
    assert.equal(values.stdout, (orientation === undefined ? "" : orientation + "\n") + "1\n1\nNeighbor\n");
    assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
    assert.equal((await readFuseDirectory(fs, "/")).length, 1);
  });
}

test("bundled PNG Orientation extraction respects input, work and retained-byte limits", async t => {
  const bytes = png(6, true);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", bytes);
  for (const limits of [{ maxInputBytes: bytes.length - 1 }, { maxWork: 1 }, { maxRetainedBytes: 1 }]) {
    const shell = new Shell({ fs }).use(exiftoolCommands({ limits }));
    t.after(() => shell.dispose());
    const result = await shell.exec("exiftool -n -s3 -Orientation /image.png");
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.notEqual(result.stderr, "");
    assert.deepEqual(await readFuseFile(fs, "/image.png"), bytes);
  }
});

test("bundled exiftool writes PNG Orientation directly and in command substitution", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.png", png(1, false));
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const command of [
    "exiftool -n -Orientation=8 -overwrite_original /image.png",
    'result=$(exiftool -n -Orientation=3 -overwrite_original /image.png); exiftool -p "$result" /image.png',
  ]) {
    const result = await shell.exec(command);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1 image files updated\n");
    assert.equal(result.stderr, "");
  }
  const read = await shell.exec("exiftool -j -n -Orientation -ImageWidth -ImageHeight -Title /image.png");
  assert.equal(read.exitCode, 0, read.stderr);
  assert.deepEqual(JSON.parse(read.stdout), [{ SourceFile: "/image.png", Orientation: 3, ImageWidth: 1, ImageHeight: 1, Title: "Neighbor" }]);
  assert.equal((await readFuseDirectory(fs, "/")).length, 1);
});
