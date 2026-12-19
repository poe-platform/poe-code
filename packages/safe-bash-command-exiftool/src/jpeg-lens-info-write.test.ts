import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, editJpeg } from "./index.js";
import { editTiff } from "./tiff.js";
import { jpegFrameScan } from "../tests/fixtures.js";

function fixture(little: boolean, present = true): Uint8Array {
  // Independent TIFF: Orientation in IFD0; LensInfo and opaque LensMake in ExifIFD.
  const bytes = new Uint8Array(100), view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 2], [10, 0x0112], [12, 3], [18, 6],
    [22, 0x8769], [24, 4], [38, present ? 2 : 1], [40, 0xa433], [42, 2]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [26, 1], [30, 38], [44, 4]]) {
    view.setUint32(offset!, value!, little);
  }
  bytes.set([65, 66, 67, 0], 48);
  if (present) {
    view.setUint16(52, 0xa432, little); view.setUint16(54, 5, little);
    view.setUint32(56, 4, little); view.setUint32(60, 68, little);
    for (const [index, value] of [35, 35, 2, 2].entries()) {
      view.setUint32(68 + index * 8, value, little); view.setUint32(72 + index * 8, 1, little);
    }
  }
  return new Uint8Array([255, 216, 255, 225, 0, 108, 69, 120, 105, 102, 0, 0, ...bytes, ...jpegFrameScan]);
}

function storedValues(tiff: Uint8Array, little: boolean): number[] | undefined {
  assert.deepEqual(tiff.slice(0, 2), new Uint8Array(little ? [73, 73] : [77, 77]));
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length);
  const directory = (offset: number) => new Map(Array.from({ length: view.getUint16(offset, little) }, (_, index) => {
    const entry = offset + 2 + index * 12;
    return [view.getUint16(entry, little), entry];
  }));
  const root = directory(view.getUint32(4, little));
  assert.equal(root.has(0xa432), false, "LensInfo belongs in ExifIFD");
  assert.equal(view.getUint16(root.get(0x0112)! + 8, little), 6, "Orientation preserved");
  const exif = directory(view.getUint32(root.get(0x8769)! + 8, little));
  assert.deepEqual(tiff.slice(exif.get(0xa433)! + 8, exif.get(0xa433)! + 12), new Uint8Array([65, 66, 67, 0]));
  const entry = exif.get(0xa432);
  if (entry === undefined) return undefined;
  assert.equal(view.getUint16(entry + 2, little), 5, "unsigned RATIONAL");
  assert.equal(view.getUint32(entry + 4, little), 4, "four endpoints");
  const start = view.getUint32(entry + 8, little);
  return Array.from({ length: 4 }, (_, i) => view.getUint32(start + i * 8, little) / view.getUint32(start + i * 8 + 4, little));
}

async function invoke(input: Uint8Array, args: string[], success = true): Promise<Uint8Array> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/lens.jpg", input);
    let stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args: [...args, "-overwrite_original", "/lens.jpg"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, success ? 0 : 1, stderr);
    const output = await readFuseFile(fs, "/lens.jpg");
    if (success) {
      assert.equal(stderr, "");
      const end = 4 + new DataView(output.buffer, output.byteOffset, output.length).getUint16(4);
      assert.deepEqual(output.slice(end), new Uint8Array(jpegFrameScan), "all image bytes preserved");
    } else assert.deepEqual(output, input, "invalid writes leave the file untouched");
    return output;
  } finally { await fs.destroy(); }
}

// ExifTool 13.59, 2200871d9cef988051d2a99d67df3bda6cbb30a8:
// Exif.pm LensInfo is rational64u, Count=4; WriteExif.pl ConvertLensInfo
// expands GetLensInfo's focal and aperture ranges only with PrintConv enabled.
for (const little of [true, false]) {
  for (const args of [
    ["-LensInfo=24-70mm f/2.8-4"],
    ["-n", "-LensInfo=24 70 2.8 4"],
    ["-LensInfo#=24 70 2.8 4"],
    ["-api", "PrintConv=0", "-LensInfo=24 70 2.8 4"],
  ]) test(`LensInfo ${little ? "LE" : "BE"} ${args.join(" ")}`, async () => {
    const output = await invoke(fixture(little), args);
    assert.deepEqual(storedValues(output.subarray(12), little), [24, 70, 2.8, 4]);
  });

  test(`LensInfo creation and deletion ${little ? "LE" : "BE"}`, async () => {
    const input = fixture(little, false);
    assert.equal(storedValues(input.subarray(12), little), undefined);
    const created = await invoke(input, ["-LensInfo=50mm f/1.4"]);
    assert.deepEqual(storedValues(created.subarray(12), little), [50, 50, 1.4, 1.4]);
    const deleted = await invoke(created, ["-LensInfo="]);
    assert.equal(storedValues(deleted.subarray(12), little), undefined);
  });
}

test("LensInfo SDK shares display conversion and preserves numeric endpoints including zero", () => {
  const input = fixture(true), options = { signal: new AbortController().signal };
  for (const [value, numeric, expected] of [
    ["70-200mm F2.8", false, [70, 200, 2.8, 2.8]],
    ["24 70 14/5 4", false, [24, 70, 2.8, 4]],
    [" 50\t0 1.4\n0 ", true, [50, 0, 1.4, 0]],
    ["0 0 0 0", true, [0, 0, 0, 0]],
  ] as const) {
    const assignments = [{ name: "LensInfo", value, numeric, operation: "set" as const }];
    assert.deepEqual(storedValues(editJpeg(input, assignments, options).subarray(12), true), expected);
    assert.deepEqual(storedValues(editTiff(input.subarray(12, 112), assignments, options), true), expected);
  }
});

test("LensInfo refuses invalid tuples and does not apply display conversion in numeric mode", async () => {
  for (const value of ["24 70 2.8", "24 70 2.8 4 5", "-24 70 2.8 4", "24 70 NaN 4", "24 70 1/0 4", "4294967296 70 2.8 4", "24-70mm f/2.8-4"]) {
    await invoke(fixture(true), ["-n", `-LensInfo=${value}`], false);
  }
});
