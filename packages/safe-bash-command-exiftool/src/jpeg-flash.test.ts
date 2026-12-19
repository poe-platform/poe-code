import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jpegFrameScan } from "../tests/fixtures.js";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";

const signal = new AbortController().signal;
function jpeg(flash: number, little: boolean): Uint8Array {
  // Independent TIFF: IFD0 points to one inline SHORT Flash in ExifIFD.
  const tiff = new Uint8Array(44), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 1], [10, 0x8769], [12, 4], [26, 1], [28, 0x9209], [30, 3], [36, flash]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [18, 26], [32, 1]]) {
    view.setUint32(offset!, value!, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, 52, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
}

// ExifTool 13.59, 2200871d9cef988051d2a99d67df3bda6cbb30a8, Exif.pm %flash.
const labels = [
  [0x00, "No Flash"],
  [0x01, "Fired"],
  [0x05, "Fired, Return not detected"],
  [0x07, "Fired, Return detected"],
  [0x08, "On, Did not fire"],
  [0x09, "On, Fired"],
  [0x0d, "On, Return not detected"],
  [0x0f, "On, Return detected"],
  [0x10, "Off, Did not fire"],
  [0x14, "Off, Did not fire, Return not detected"],
  [0x18, "Auto, Did not fire"],
  [0x19, "Auto, Fired"],
  [0x1d, "Auto, Fired, Return not detected"],
  [0x1f, "Auto, Fired, Return detected"],
  [0x20, "No flash function"],
  [0x30, "Off, No flash function"],
  [0x41, "Fired, Red-eye reduction"],
  [0x45, "Fired, Red-eye reduction, Return not detected"],
  [0x47, "Fired, Red-eye reduction, Return detected"],
  [0x49, "On, Red-eye reduction"],
  [0x4d, "On, Red-eye reduction, Return not detected"],
  [0x4f, "On, Red-eye reduction, Return detected"],
  [0x50, "Off, Red-eye reduction"],
  [0x58, "Auto, Did not fire, Red-eye reduction"],
  [0x59, "Auto, Fired, Red-eye reduction"],
  [0x5d, "Auto, Fired, Red-eye reduction, Return not detected"],
  [0x5f, "Auto, Fired, Red-eye reduction, Return detected"],
] as const;
for (const little of [true, false]) {
  for (const [value, label] of labels) {
    test(`Flash ${value} (${little ? "LE" : "BE"}) displays its label and preserves numeric output`, async () => {
      const input = jpeg(value, little), fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/a.jpg", input);
        for (const [options, expected] of [
          [["-Flash"], label], [["-n", "-Flash"], String(value)], [["-Flash#"], String(value)],
        ] as const) {
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args: ["-s3", ...options, "a.jpg"],
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
          assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
        }
      } finally { await fs.destroy(); }
    });
  }
}

test("Flash typed selectors retain display and numeric values", () => {
  const input = jpeg(0x5f, true);
  for (const numeric of [false, true]) {
    const carrier = createExiftoolArguments({ files: ["-"], tags: ["Flash"], style: "values", numeric }, { signal });
    assert.equal(evalSyncExiftool(input, carrier.args),
      numeric ? "95\n" : "Auto, Fired, Red-eye reduction, Return detected\n");
  }
});
