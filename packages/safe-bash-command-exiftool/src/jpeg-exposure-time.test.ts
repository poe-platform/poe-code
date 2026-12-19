import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

// ExifTool 13.59, Exif.pm PrintExposureTime (2200871d9cef988051d2a99d67df3bda6cbb30a8).
const cases = [
  { numerator: 1, denominator: 2, display: "0.5", numeric: "0.5" },
  { numerator: 3, denominator: 100, display: "1/33", numeric: "0.03" },
  { numerator: 1, denominator: 4, display: "1/4", numeric: "0.25" },
  { numerator: 1, denominator: 125, display: "1/125", numeric: "0.008" },
  { numerator: 250009, denominator: 1000000, display: "1/4", numeric: "0.250009" },
  { numerator: 25001, denominator: 100000, display: "0.3", numeric: "0.25001" },
  { numerator: 0, denominator: 1, display: "0", numeric: "0" },
  { numerator: 1, denominator: 1, display: "1", numeric: "1" },
  { numerator: 123, denominator: 100, display: "1.2", numeric: "1.23" },
  { numerator: 199, denominator: 100, display: "2", numeric: "1.99" },
];

function jpeg(numerator: number, denominator: number, little: boolean): Uint8Array {
  // Independent APP1 TIFF: IFD0 points to one unsigned rational in ExifIFD.
  const tiff = new Uint8Array(52);
  const view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 1], [10, 0x8769], [12, 4], [26, 1], [28, 0x829a], [30, 5]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [18, 26], [32, 1], [36, 44], [44, numerator], [48, denominator]]) {
    view.setUint32(offset!, value!, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, 60, 69, 120, 105, 102, 0, 0, ...tiff, 255, 217]);
}

for (const little of [true, false]) {
  for (const fixture of cases) {
    test(`ExposureTime ${fixture.numerator}/${fixture.denominator} (${little ? "LE" : "BE"}) preserves display and numeric selectors`, async () => {
      const input = jpeg(fixture.numerator, fixture.denominator, little);
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/a.jpg", input);
        for (const [selectors, expected] of [
          [["-ExposureTime"], fixture.display],
          [["-n", "-ExposureTime"], fixture.numeric],
          [["-ExposureTime#"], fixture.numeric],
          [["-ExposureTime"], fixture.display],
        ] as const) {
          const args = ["-s3", ...selectors, "/a.jpg"];
          let reads = 0;
          assert.equal(evalSyncExiftool(undefined, args, () => { reads++; return input; }), expected + "\n");
          assert.equal(reads, 1);
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
        }
      } finally { await fs.destroy(); }
    });
  }
}
