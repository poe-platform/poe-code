import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

// Independent uncompressed 2x3 TIFF; SHORT arrays are inline for grayscale
// and offset-based for RGB. ExifTool 13.59 Exif.pm retains every component.
function tiff(little: boolean, depth: number, samples: number): Uint8Array {
  const bitsOffset = 146, pixelsOffset = 152;
  const pixelBytes = 2 * 3 * samples * depth / 8;
  const entries = [
    [256, 4, 1, 2], [257, 4, 1, 3], [258, 3, samples, samples === 1 ? depth : bitsOffset],
    [259, 3, 1, 1], [262, 3, 1, samples === 1 ? 1 : 2], [273, 4, 1, pixelsOffset],
    [274, 3, 1, 6], [277, 3, 1, samples], [278, 4, 1, 3], [279, 4, 1, pixelBytes], [284, 3, 1, 1],
  ] as const;
  const bytes = new Uint8Array(pixelsOffset + pixelBytes), view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73] : [77, 77]);
  view.setUint16(2, 42, little);
  view.setUint32(4, 8, little);
  view.setUint16(8, entries.length, little);
  for (const [index, [id, type, count, value]] of entries.entries()) {
    const offset = 10 + index * 12;
    view.setUint16(offset, id, little);
    view.setUint16(offset + 2, type, little);
    view.setUint32(offset + 4, count, little);
    if (type === 3 && count === 1) view.setUint16(offset + 8, value, little);
    else view.setUint32(offset + 8, value, little);
  }
  if (samples > 1) for (let i = 0; i < samples; i++) view.setUint16(bitsOffset + i * 2, depth, little);
  bytes.fill(127, pixelsOffset);
  return bytes;
}

for (const little of [true, false]) for (const depth of [8, 16]) for (const samples of [1, 3]) {
  test(`bundled exiftool preserves TIFF sample depths (${little ? "II" : "MM"}, ${depth}-bit, ${samples} samples)`, async t => {
    const bytes = tiff(little, depth, samples);
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/image.tif", bytes);
    const shell = new Shell({ fs }).use(exiftoolCommands());
    t.after(() => shell.dispose());
    const bits = samples === 1 ? depth : `${depth} ${depth} ${depth}`;
    for (const flags of ["", "-n"]) {
      const json = await shell.exec(`exiftool -j ${flags} -BitsPerSample -ImageWidth -ImageHeight -Orientation /image.tif`);
      assert.equal(json.exitCode, 0, json.stderr);
      assert.equal(json.stderr, "");
      assert.deepEqual(JSON.parse(json.stdout), [{
        SourceFile: "/image.tif", BitsPerSample: bits, ImageWidth: 2, ImageHeight: 3,
        Orientation: flags ? 6 : "Rotate 90 CW",
      }]);
      const plain = await shell.exec(`exiftool -s3 ${flags} -BitsPerSample /image.tif`);
      assert.equal(plain.exitCode, 0, plain.stderr);
      assert.equal(plain.stderr, "");
      assert.equal(plain.stdout, `${bits}\n`);
    }
    assert.deepEqual(await readFuseFile(fs, "/image.tif"), bytes);
  });
}
