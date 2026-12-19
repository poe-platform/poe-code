import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, editJpeg } from "./index.js";
import { editTiff } from "./tiff.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const signal = new AbortController().signal;
function fixture(little: boolean, present = true): Uint8Array {
  // Independent TIFF: Orientation in IFD0; opaque LensMake and Flash in ExifIFD.
  const bytes = new Uint8Array(68), view = new DataView(bytes.buffer);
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
    view.setUint16(52, 0x9209, little); view.setUint16(54, 3, little);
    view.setUint32(56, 1, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, 76, 69, 120, 105, 102, 0, 0, ...bytes, ...jpegFrameScan]);
}

function storedFlash(tiff: Uint8Array, little: boolean): number | undefined {
  assert.deepEqual(tiff.slice(0, 2), new Uint8Array(little ? [73, 73] : [77, 77]));
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length);
  const directory = (offset: number) => new Map(Array.from({ length: view.getUint16(offset, little) }, (_, index) => {
    const entry = offset + 2 + index * 12;
    return [view.getUint16(entry, little), entry];
  }));
  const root = directory(view.getUint32(4, little));
  assert.equal(root.has(0x9209), false, "Flash belongs in ExifIFD");
  assert.equal(view.getUint16(root.get(0x0112)! + 8, little), 6, "Orientation preserved");
  const exif = directory(view.getUint32(root.get(0x8769)! + 8, little));
  assert.deepEqual(tiff.slice(exif.get(0xa433)! + 8, exif.get(0xa433)! + 12), new Uint8Array([65, 66, 67, 0]));
  const entry = exif.get(0x9209);
  if (entry === undefined) return undefined;
  assert.equal(view.getUint16(entry + 2, little), 3, "unsigned SHORT");
  assert.equal(view.getUint32(entry + 4, little), 1, "one flags value");
  return view.getUint16(entry + 8, little);
}

async function invoke(input: Uint8Array, args: readonly string[], success = true): Promise<Uint8Array> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/flash.jpg", input);
    let stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args: ["-overwrite_original", ...args, "/flash.jpg"],
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, success ? 0 : 1, stderr);
    const output = await readFuseFile(fs, "/flash.jpg");
    if (success) {
      assert.equal(stderr, "");
      const end = 4 + new DataView(output.buffer, output.byteOffset, output.length).getUint16(4);
      assert.deepEqual(output.slice(end), new Uint8Array(jpegFrameScan), "all image bytes preserved");
    } else assert.deepEqual(output, input, "invalid writes leave the file untouched");
    return output;
  } finally { await fs.destroy(); }
}

// ExifTool 13.59 Exif.pm, 2200871d9cef988051d2a99d67df3bda6cbb30a8:
// Flash is int16u in ExifIFD with inverse %flash display conversion.
for (const little of [true, false]) {
  for (const args of [["-Flash=Fired"], ["-n", "-Flash=1"], ["-Flash#=1"], ["-api", "PrintConv=0", "-Flash=1"]]) {
    test(`Flash ${little ? "LE" : "BE"} ${args.join(" ")}`, async () => {
      const output = await invoke(fixture(little), args);
      assert.equal(storedFlash(output.subarray(12), little), 1);
    });
  }
  test(`Flash creation and deletion ${little ? "LE" : "BE"}`, async () => {
    const input = fixture(little, false);
    assert.equal(storedFlash(input.subarray(12), little), undefined);
    const created = await invoke(input, ["-Flash=Auto, Fired, Red-eye reduction, Return detected"]);
    assert.equal(storedFlash(created.subarray(12), little), 95);
    const deleted = await invoke(created, ["-Flash="]);
    assert.equal(storedFlash(deleted.subarray(12), little), undefined);
  });
}

test("Flash SDK writes use the same conversion and preserve raw unsigned flags", async () => {
  for (const [value, numeric, expected] of [
    ["No Flash", false, 0], ["fired", false, 1], ["Off, No flash function", false, 48],
    ["Fired, Return detected", false, 7], ["0", true, 0], ["2", true, 2], ["65535", true, 65535],
  ] as const) {
    const assignments = [{ name: "Flash", value, numeric, operation: "set" as const }];
    const input = fixture(true);
    assert.equal(storedFlash(editJpeg(input, assignments, { signal }).subarray(12), true), expected);
    assert.equal(storedFlash(editTiff(input.subarray(12, 80), assignments, { signal }), true), expected);
  }
  const sdk = createExiftoolArguments({ files: ["/flash.jpg"], assignments: [{ name: "Flash#", operation: "set", value: "65535" }] }, { signal });
  assert.equal(storedFlash((await invoke(fixture(true), sdk.args.slice(0, -1))).subarray(12), true), 65535);
});

test("Flash rejects invalid flags and bypasses display conversion in numeric mode", async () => {
  for (const value of ["-1", "65536", "1.5", "NaN", "Fired"]) await invoke(fixture(true), ["-n", `-Flash=${value}`], false);
  await invoke(fixture(true), ["-Flash=unrecognized"], false);
});
