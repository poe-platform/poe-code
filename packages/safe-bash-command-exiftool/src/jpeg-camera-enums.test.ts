import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

// ExifTool 13.59 Exif.pm tables and ExifTool.pm hash PrintConv fallback,
// revision 2200871d9cef988051d2a99d67df3bda6cbb30a8. Flash has PrintHex.
const cases: readonly [string, number, number, string][] = [
  ["ExposureProgram", 0x8822, 0, "Not Defined"],
  ["ExposureProgram", 0x8822, 9, "Bulb"],
  ["ExposureProgram", 0x8822, 10, "Unknown (10)"],
  ["ExposureProgram", 0x8822, 65535, "Unknown (65535)"],
  ["ExposureMode", 0xa402, 2, "Auto bracket"],
  ["ExposureMode", 0xa402, 3, "Unknown (3)"],
  ["ExposureMode", 0xa402, 65535, "Unknown (65535)"],
  ["MeteringMode", 0x9207, 0, "Unknown"],
  ["MeteringMode", 0x9207, 6, "Partial"],
  ["MeteringMode", 0x9207, 7, "Unknown (7)"],
  ["MeteringMode", 0x9207, 255, "Other"],
  ["MeteringMode", 0x9207, 65535, "Unknown (65535)"],
  ["WhiteBalance", 0xa403, 1, "Manual"],
  ["WhiteBalance", 0xa403, 2, "Unknown (2)"],
  ["WhiteBalance", 0xa403, 65535, "Unknown (65535)"],
  ["Flash", 0x9209, 0, "No Flash"],
  ["Flash", 0x9209, 1, "Fired"],
  ["Flash", 0x9209, 2, "Unknown (0x2)"],
  ["Flash", 0x9209, 95, "Auto, Fired, Red-eye reduction, Return detected"],
  ["Flash", 0x9209, 127, "Unknown (0x7f)"],
  ["Flash", 0x9209, 65535, "Unknown (0xffff)"],
  ["SensitivityType", 0x8830, 0, "Unknown"],
  ["SensitivityType", 0x8830, 7, "Standard Output Sensitivity, Recommended Exposure Index and ISO Speed"],
  ["SensitivityType", 0x8830, 8, "Unknown (8)"],
  ["SensitivityType", 0x8830, 65535, "Unknown (65535)"],
  ["ISO", 0x8827, 65535, "65535"],
];

function jpeg(id: number, value: number, little: boolean): Uint8Array {
  // Independent APP1 TIFF: IFD0 points to one SHORT in ExifIFD.
  const tiff = new Uint8Array(44);
  const view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [offset, number] of [[2, 42], [8, 1], [10, 0x8769], [12, 4], [26, 1], [28, id], [30, 3], [36, value]]) {
    view.setUint16(offset!, number!, little);
  }
  for (const [offset, number] of [[4, 8], [14, 1], [18, 26], [32, 1]]) {
    view.setUint32(offset!, number!, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, 52, 69, 120, 105, 102, 0, 0, ...tiff, 255, 217]);
}

for (const little of [true, false]) {
  for (const [name, id, value, display] of cases) {
    test(`${name}=${value} (${little ? "LE" : "BE"}) preserves display and numeric selectors`, async () => {
      const input = jpeg(id, value, little);
      const original = input.slice();
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/a.jpg", input);
        for (const [selectors, expected] of [
          [["-" + name], display],
          [["-n", "-" + name], String(value)],
          [["-" + name + "#"], String(value)],
        ] as const) {
          const args = ["-s3", ...selectors, "/a.jpg"];
          assert.equal(evalSyncExiftool(undefined, args, () => input), expected + "\n");
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args, fs, cwd: "/", env: {},
            signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
          assert.deepEqual(await readFuseFile(fs, "/a.jpg"), original);
          assert.deepEqual(input, original);
        }
      } finally { await fs.destroy(); }
    });
  }
}
