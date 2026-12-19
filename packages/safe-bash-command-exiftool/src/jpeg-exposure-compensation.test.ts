import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jpegFrameScan } from "../tests/fixtures.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

function jpeg(numerator: number, denominator: number, little: boolean): Uint8Array {
  // Independent TIFF: IFD0 points to one signed rational ExposureCompensation in ExifIFD.
  const tiff = new Uint8Array(52), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 1], [10, 0x8769], [12, 4], [26, 1], [28, 0x9204], [30, 10]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [18, 26], [32, 1], [36, 44]]) {
    view.setUint32(offset!, value!, little);
  }
  view.setInt32(44, numerator, little);
  view.setInt32(48, denominator, little);
  return new Uint8Array([255, 216, 255, 225, 0, 60, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
}

// ExifTool 13.59 Exif.pm PrintFraction (2200871d9cef988051d2a99d67df3bda6cbb30a8).
// Numeric expectations retain the existing ten-significant-digit rational decoding.
for (const little of [true, false]) {
  for (const [numerator, denominator, display, numeric] of [
    [1, 3, "+1/3\n", 0.3333333333],
    [-1, 3, "-1/3\n", -0.3333333333],
    [2, 3, "+2/3\n", 0.6666666667],
    [-4, 3, "-4/3\n", -1.333333333],
    [1, 2, "+1/2\n", 0.5],
    [-3, 2, "-3/2\n", -1.5],
    [2, 1, "+2\n", 2],
    [-2, 1, "-2\n", -2],
    [0, 1, "0\n", 0],
    [1, 4, "+0.25\n", 0.25],
    [-1, 4, "-0.25\n", -0.25],
    [123456, 100000, "+1.23\n", 1.23456],
    [333333, 1000000, "+1/3\n", 0.333333],
    [333, 1000, "+0.333\n", 0.333],
    [10009, 10000, "+1\n", 1.0009],
    [10011, 10000, "+1\n", 1.0011],
    [1, 10000, "+0.0001\n", 0.0001],
    [-1, 100000, "-1e-05\n", -0.00001],
  ] as const) {
    for (const mode of ["display", "numeric", "tag-number"] as const) {
      test(`ExposureCompensation ${numerator}/${denominator} (${little ? "LE" : "BE"}) ${mode}`, async () => {
        const input = jpeg(numerator, denominator, little), original = input.slice(), fs = createMemoryFuseFileSystem();
        const args = ["-s3", ...(mode === "numeric" ? ["-n"] : []),
          `-ExposureCompensation${mode === "tag-number" ? "#" : ""}`, "/a.jpg"];
        const checkOutput = (stdout: string) => {
          if (mode === "display") assert.equal(stdout, display);
          else assert.ok(Math.abs(Number(stdout) - numeric) < 1e-12, stdout);
        };
        try {
          await writeFuseFile(fs, "/a.jpg", input);
          const syncOutput = evalSyncExiftool(undefined, args, () => input);
          assert.equal(typeof syncOutput, "string");
          checkOutput(syncOutput!);
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args,
            fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stderr }, { exitCode: 0, stderr: "" });
          checkOutput(stdout);
          assert.deepEqual(input, original);
          assert.deepEqual(await readFuseFile(fs, "/a.jpg"), original);
        } finally { await fs.destroy(); }
      });
    }
  }
}
