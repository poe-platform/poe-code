import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

function tiff(little: boolean, pages: number): Uint8Array {
  // Independent TIFF 6.0 directories, each with a 2x2 grayscale strip and Artist.
  // Each page occupies 126 directory bytes, six Artist bytes, and four pixels.
  const bytes = new Uint8Array(8 + pages * 136);
  const view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73] : [77, 77]);
  view.setUint16(2, 42, little);
  view.setUint32(4, 8, little);
  for (let page = 0; page < pages; page++) {
    const offset = 8 + page * 136;
    const entries = [
      [0x100, 4, 1, 2], [0x101, 4, 1, 2], [0x102, 3, 1, 8],
      [0x103, 3, 1, 1], [0x106, 3, 1, 1], [0x111, 4, 1, offset + 132],
      [0x115, 3, 1, 1], [0x116, 4, 1, 2], [0x117, 4, 1, 4],
      [0x13b, 2, 6, offset + 126],
    ] as const;
    view.setUint16(offset, entries.length, little);
    entries.forEach(([tag, type, count, value], index) => {
      const entry = offset + 2 + index * 12;
      view.setUint16(entry, tag, little);
      view.setUint16(entry + 2, type, little);
      view.setUint32(entry + 4, count, little);
      if (type === 3) view.setUint16(entry + 8, value, little);
      else view.setUint32(entry + 8, value, little);
    });
    view.setUint32(offset + 122, page + 1 < pages ? offset + 136 : 0, little);
    bytes.set(new TextEncoder().encode(`page${page}\0`), offset + 126);
    bytes.set([0, 64, 128, 255], offset + 132);
  }
  return bytes;
}

for (const little of [true, false]) {
  test(`bundled exiftool reads TIFF page Artists (${little ? "II" : "MM"})`, async t => {
    const fs = createMemoryFuseFileSystem();
    const shell = new Shell({ fs }).use(exiftoolCommands());
    t.after(() => shell.dispose());
    for (const pages of [1, 2]) {
      const bytes = tiff(little, pages);
      await writeFuseFile(fs, "/image.tif", bytes);
      for (const flags of ["", "-a"]) {
        const result = await shell.exec(`exiftool ${flags} -s3 -Artist image.tif`);
        assert.deepEqual({ exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr }, {
          // ExifTool 13.59 selects the last page for descriptive Artist metadata.
          exitCode: 0, stdout: flags && pages === 2 ? "page0\npage1\n" : `page${pages - 1}\n`, stderr: "",
        });
      }
      const grouped = await shell.exec("exiftool -a -j -G1 -Artist image.tif");
      assert.equal(grouped.exitCode, 0, grouped.stderr);
      assert.equal(grouped.stderr, "");
      assert.deepEqual(JSON.parse(grouped.stdout), [{
        SourceFile: "image.tif", "IFD0:Artist": "page0", ...(pages === 2 ? { "IFD1:Artist": "page1" } : {}),
      }]);
      assert.deepEqual(await readFuseFile(fs, "/image.tif"), bytes);
      await assert.rejects(readFuseFile(fs, "/image.tif_original"));
    }
  });
}

test("bundled exiftool bounds TIFF page traversal", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  for (const next of [8, 0xffffffff]) {
    const bytes = tiff(true, 2);
    new DataView(bytes.buffer).setUint32(8 + 136 + 122, next, true);
    await writeFuseFile(fs, "/image.tif", bytes);
    const result = await shell.exec("exiftool -a -s3 -Artist image.tif");
    assert.notEqual(result.exitCode, 0);
    assert.equal(result.stdout, "");
    assert.ok(result.stderr.includes(next === 8 ? "Cyclic EXIF directory" : "Invalid EXIF directory"), result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/image.tif"), bytes);
  }
  const bytes = tiff(true, 2);
  await writeFuseFile(fs, "/image.tif", bytes);
  const bounded = new Shell({ fs }).use(exiftoolCommands({ limits: { maxWork: 1 } }));
  t.after(() => bounded.dispose());
  const result = await bounded.exec("exiftool -a -s3 -Artist image.tif");
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.deepEqual(await readFuseFile(fs, "/image.tif"), bytes);
});
