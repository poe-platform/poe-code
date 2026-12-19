import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, editJpeg } from "./index.js";
import { editTiff } from "./tiff.js";
import { jpegFrameScan } from "../tests/fixtures.js";

function fixture(little: boolean): Uint8Array {
  // Independent TIFF: Orientation in IFD0; ISO and opaque LensMake in ExifIFD.
  const bytes = new Uint8Array(68), view = new DataView(bytes.buffer);
  bytes.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 2], [10, 0x0112], [12, 3], [18, 6],
    [22, 0x8769], [24, 4], [38, 2], [40, 0x8827], [42, 3], [48, 100], [52, 0xa433], [54, 2]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [26, 1], [30, 38], [44, 1], [56, 4]]) {
    view.setUint32(offset!, value!, little);
  }
  bytes.set([65, 66, 67, 0], 60);
  return new Uint8Array([255, 216, 255, 225, 0, 76, 69, 120, 105, 102, 0, 0, ...bytes, ...jpegFrameScan]);
}

function storedValues(tiff: Uint8Array, little: boolean): number[] | undefined {
  assert.deepEqual(tiff.slice(0, 2), new Uint8Array(little ? [73, 73] : [77, 77]));
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length);
  const directory = (offset: number) => new Map(Array.from({ length: view.getUint16(offset, little) }, (_, index) => {
    const entry = offset + 2 + index * 12;
    return [view.getUint16(entry, little), entry];
  }));
  const root = directory(view.getUint32(4, little));
  assert.equal(root.has(0x8827), false, "ISO belongs in ExifIFD");
  assert.equal(view.getUint16(root.get(0x0112)! + 8, little), 6, "Orientation preserved");
  const exif = directory(view.getUint32(root.get(0x8769)! + 8, little));
  assert.deepEqual(tiff.slice(exif.get(0xa433)! + 8, exif.get(0xa433)! + 12), new Uint8Array([65, 66, 67, 0]));
  const entry = exif.get(0x8827);
  if (entry === undefined) return undefined;
  assert.equal(view.getUint16(entry + 2, little), 3, "unsigned SHORT");
  const count = view.getUint32(entry + 4, little);
  const start = count <= 2 ? entry + 8 : view.getUint32(entry + 8, little);
  return Array.from({ length: count }, (_, i) => view.getUint16(start + i * 2, little));
}

async function invoke(input: Uint8Array, args: string[], success = true): Promise<Uint8Array> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/iso.jpg", input);
    let stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args: [...args, "-overwrite_original", "/iso.jpg"],
      fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, success ? 0 : 1, stderr);
    const output = await readFuseFile(fs, "/iso.jpg");
    if (success) {
      assert.equal(stderr, "");
      const end = 4 + new DataView(output.buffer, output.byteOffset, output.length).getUint16(4);
      assert.deepEqual(output.slice(end), new Uint8Array(jpegFrameScan), "all image bytes preserved");
    } else assert.deepEqual(output, input, "invalid writes leave the file untouched");
    return output;
  } finally { await fs.destroy(); }
}

// ExifTool 13.59, 2200871d9cef988051d2a99d67df3bda6cbb30a8:
// Exif.pm ISO is int16u, Count=-1; PrintConvInv removes commas.
for (const little of [true, false]) {
  for (const args of [
    ["-ISO=200, 400"],
    ["-n", "-ISO=200 400"],
    ["-ISO#=200 400"],
    ["-api", "PrintConv=0", "-ISO=200 400"],
  ]) test(`ISO list ${little ? "LE" : "BE"} ${args.join(" ")}`, async () => {
    const output = await invoke(fixture(little), args);
    assert.deepEqual(storedValues(output.subarray(12), little), [200, 400]);
  });

  test(`ISO list creation, out-of-line storage and deletion ${little ? "LE" : "BE"}`, async () => {
    const deleted = await invoke(fixture(little), ["-ISO="]);
    assert.equal(storedValues(deleted.subarray(12), little), undefined);
    const created = await invoke(deleted, ["-ISO=0, 200, 65535"]);
    assert.deepEqual(storedValues(created.subarray(12), little), [0, 200, 65535]);
    const shortened = await invoke(created, ["-ISO=100"]);
    assert.deepEqual(storedValues(shortened.subarray(12), little), [100]);
    assert.equal(storedValues((await invoke(created, ["-ISO="])).subarray(12), little), undefined);
  });
}

test("ISO SDK shares display conversion and numeric list storage for JPEG and TIFF", () => {
  const input = fixture(true), options = { signal: new AbortController().signal };
  for (const [value, numeric, expected] of [
    ["200, 400", false, [200, 400]],
    [" 0\t200\r\n65535 ", true, [0, 200, 65535]],
  ] as const) {
    const assignments = [{ name: "ISO", value, numeric, operation: "set" as const }];
    assert.deepEqual(storedValues(editJpeg(input, assignments, options).subarray(12), true), expected);
    assert.deepEqual(storedValues(editTiff(input.subarray(12, 80), assignments, options), true), expected);
  }
});

test("ISO refuses invalid list members and leaves display commas untouched in numeric mode", async () => {
  for (const value of ["200 -1", "200 65536", "200 1.5", "200 NaN", "200, 400", " "]) {
    await invoke(fixture(true), ["-n", `-ISO=${value}`], false);
  }
});
