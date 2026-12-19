import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolArguments, createExiftoolCommand, editJpeg } from "./index.js";
import { editTiff } from "./tiff.js";
import { jpegFrameScan } from "../tests/fixtures.js";

const signal = new AbortController().signal;
function fixture(little: boolean, present = true): Uint8Array {
  // Independent TIFF: Orientation in IFD0; opaque LensMake and SensitivityType in ExifIFD.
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
    view.setUint16(52, 0x8830, little); view.setUint16(54, 3, little);
    view.setUint32(56, 1, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, 76, 69, 120, 105, 102, 0, 0, ...bytes, ...jpegFrameScan]);
}

function storedSensitivityType(tiff: Uint8Array, little: boolean): number | undefined {
  assert.deepEqual(tiff.slice(0, 2), new Uint8Array(little ? [73, 73] : [77, 77]));
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length);
  const directory = (offset: number) => new Map(Array.from({ length: view.getUint16(offset, little) }, (_, index) => {
    const entry = offset + 2 + index * 12;
    return [view.getUint16(entry, little), entry];
  }));
  const root = directory(view.getUint32(4, little));
  assert.equal(root.has(0x8830), false, "SensitivityType belongs in ExifIFD");
  assert.equal(view.getUint16(root.get(0x0112)! + 8, little), 6, "Orientation preserved");
  const exif = directory(view.getUint32(root.get(0x8769)! + 8, little));
  assert.deepEqual(tiff.slice(exif.get(0xa433)! + 8, exif.get(0xa433)! + 12), new Uint8Array([65, 66, 67, 0]));
  const entry = exif.get(0x8830);
  if (entry === undefined) return undefined;
  assert.equal(view.getUint16(entry + 2, little), 3, "unsigned SHORT");
  assert.equal(view.getUint32(entry + 4, little), 1, "one values value");
  return view.getUint16(entry + 8, little);
}

async function invoke(input: Uint8Array, args: readonly string[], success = true): Promise<Uint8Array> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/sensitivity.jpg", input);
    let stderr = "";
    const result = await createExiftoolCommand().execute({ command: "exiftool", args: ["-overwrite_original", ...args, "/sensitivity.jpg"],
      fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
      stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    assert.equal(result.exitCode, success ? 0 : 1, stderr);
    const output = await readFuseFile(fs, "/sensitivity.jpg");
    if (success) {
      assert.equal(stderr, "");
      const end = 4 + new DataView(output.buffer, output.byteOffset, output.length).getUint16(4);
      assert.deepEqual(output.slice(end), new Uint8Array(jpegFrameScan), "all image bytes preserved");
    } else assert.deepEqual(output, input, "invalid writes leave the file untouched");
    return output;
  } finally { await fs.destroy(); }
}

// ExifTool 13.59 Exif.pm, 2200871d9cef988051d2a99d67df3bda6cbb30a8:
// SensitivityType is int16u in ExifIFD with labels 0 through 7; ISO Speed maps to 3.
for (const little of [true, false]) {
  for (const args of [["-SensitivityType=ISO Speed"], ["-n", "-SensitivityType=3"], ["-SensitivityType#=3"], ["-api", "PrintConv=0", "-SensitivityType=3"]]) {
    test(`SensitivityType ${little ? "LE" : "BE"} ${args.join(" ")}`, async () => {
      const output = await invoke(fixture(little), args);
      assert.equal(storedSensitivityType(output.subarray(12), little), 3);
    });
  }
  test(`SensitivityType creation and deletion ${little ? "LE" : "BE"}`, async () => {
    const input = fixture(little, false);
    assert.equal(storedSensitivityType(input.subarray(12), little), undefined);
    const created = await invoke(input, ["-SensitivityType=Standard Output Sensitivity, Recommended Exposure Index and ISO Speed"]);
    assert.equal(storedSensitivityType(created.subarray(12), little), 7);
    const deleted = await invoke(created, ["-SensitivityType="]);
    assert.equal(storedSensitivityType(deleted.subarray(12), little), undefined);
  });
}

test("SensitivityType SDK writes use the same conversion and preserve raw unsigned values", async () => {
  for (const [value, numeric, expected] of [
    ["Unknown", false, 0], ["Standard Output Sensitivity", false, 1],
    ["Recommended Exposure Index", false, 2], ["iso speed", false, 3],
    ["Standard Output Sensitivity and Recommended Exposure Index", false, 4],
    ["Standard Output Sensitivity and ISO Speed", false, 5],
    ["Recommended Exposure Index and ISO Speed", false, 6],
    ["0", true, 0], ["8", true, 8], ["65535", true, 65535],
  ] as const) {
    const assignments = [{ name: "SensitivityType", value, numeric, operation: "set" as const }];
    const input = fixture(true);
    assert.equal(storedSensitivityType(editJpeg(input, assignments, { signal }).subarray(12), true), expected);
    assert.equal(storedSensitivityType(editTiff(input.subarray(12, 80), assignments, { signal }), true), expected);
  }
  const sdk = createExiftoolArguments({ files: ["/sensitivity.jpg"], assignments: [{ name: "SensitivityType#", operation: "set", value: "65535" }] }, { signal });
  assert.equal(storedSensitivityType((await invoke(fixture(true), sdk.args.slice(0, -1))).subarray(12), true), 65535);
});

test("SensitivityType rejects invalid values and bypasses display conversion in numeric mode", async () => {
  for (const value of ["-1", "65536", "1.5", "NaN", "ISO Speed"]) await invoke(fixture(true), ["-n", `-SensitivityType=${value}`], false);
  await invoke(fixture(true), ["-SensitivityType=unrecognized"], false);
});
