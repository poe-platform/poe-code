import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jpegFrameScan } from "../tests/fixtures.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";
import { inspectJpeg } from "./jpeg.js";
import { Resources } from "./resources.js";
import { createExiftoolArguments } from "./sdk.js";

const signal = new AbortController().signal;
function jpeg(little: boolean, id: number, numerator: number, denominator: number): Uint8Array {
  // Independent APP1 TIFF with an ExifIFD containing one unsigned rational.
  const tiff = new Uint8Array(52), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
  view.setUint32(4, 8, little);
  view.setUint16(8, 1, little);
  view.setUint16(10, 0x8769, little);
  view.setUint16(12, 4, little);
  view.setUint32(14, 1, little);
  view.setUint32(18, 26, little);
  view.setUint16(26, 1, little);
  view.setUint16(28, id, little);
  view.setUint16(30, 5, little);
  view.setUint32(32, 1, little);
  view.setUint32(36, 44, little);
  view.setUint32(44, numerator, little);
  view.setUint32(48, denominator, little);
  return new Uint8Array([255, 216, 255, 225, 0, 60, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
}

// ExifTool 13.59 GetRational64u uses RoundFloat(quotient, 10), before PrintConv.
for (const little of [true, false]) {
  for (const [name, id, numerator, denominator, numeric, display] of [
    ["ExposureTime", 0x829a, 1, 125, "0.008", "1/125"],
    ["ExposureTime", 0x829a, 1, 7, "0.1428571429", "1/7"],
    ["ExposureTime", 0x829a, 3, 100, "0.03", "1/33"],
    ["FocalLength", 0x920a, 18123, 1000, "18.123", "18.1 mm"],
    ["FocalLength", 0x920a, 1812345678, 100000000, "18.12345678", "18.1 mm"],
    ["FNumber", 0x829d, 283, 100, "2.83", "2.8"],
    // ExifTool 13.59 Exif.pm names both IDs FlashEnergy, without PrintConv.
    ["FlashEnergy", 0x920b, 0, 1, "0", "0"],
    ["FlashEnergy", 0x920b, 1, 8, "0.125", "0.125"],
    ["FlashEnergy", 0x920b, 25, 2, "12.5", "12.5"],
    ["FlashEnergy", 0xa20b, 0, 1, "0", "0"],
    ["FlashEnergy", 0xa20b, 1, 8, "0.125", "0.125"],
    ["FlashEnergy", 0xa20b, 25, 2, "12.5", "12.5"],
  ] as const) {
    test(`${little ? "LE" : "BE"} ${name} 0x${id.toString(16)} ${numerator}/${denominator} preserves numeric precision and display`, async () => {
      const input = jpeg(little, id, numerator, denominator);
      const original = input.slice();
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/a.jpg", input);
        for (const [selection, expected] of [
          [[`-${name}`], display + "\n"],
          [["-n", `-${name}`], numeric + "\n"],
          [[`-${name}#`], numeric + "\n"],
          [[`-${name}`, `-${name}#`], display + "\n" + numeric + "\n"],
          [[`-ExifIFD:${name}#`, `-${name}`], numeric + "\n" + display + "\n"],
        ] as const) {
          const args = ["-s3", ...selection, "a.jpg"];
          let reads = 0;
          assert.equal(evalSyncExiftool(undefined, args, () => { reads++; return input; }), expected);
          assert.equal(reads, 1);
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args,
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected, stderr: "" });
          assert.deepEqual(await readFuseFile(fs, "/a.jpg"), original);
          assert.deepEqual(input, original);
        }
        const invocation = createExiftoolArguments({ files: ["a.jpg"], tags: [name + "#", name], style: "values" }, { signal });
        assert.equal(evalSyncExiftool(undefined, invocation.args, () => input), numeric + "\n" + display + "\n");
      } finally { await fs.destroy(); }
    });
  }
}

test("rational decoding retains byte and work budgets", () => {
  const input = jpeg(true, 0x829a, 1, 7), resources = new Resources({ signal });
  inspectJpeg(input, resources);
  assert.throws(() => inspectJpeg(input, { signal, maxInputBytes: input.length - 1 }), /budget exceeded/);
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"],
    ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
  }
});
