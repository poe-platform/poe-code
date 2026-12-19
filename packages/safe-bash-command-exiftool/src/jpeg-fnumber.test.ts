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
function jpeg(numerator: number, denominator: number, little: boolean): Uint8Array {
  // Independent TIFF: IFD0 points to one ExifIFD unsigned rational FNumber.
  const tiff = new Uint8Array(52), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 1], [10, 0x8769], [12, 4], [26, 1], [28, 0x829d], [30, 5]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [18, 26], [32, 1], [36, 44], [44, numerator], [48, denominator]]) {
    view.setUint32(offset!, value!, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, 60, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
}

// ExifTool 13.59, 2200871d9cef988051d2a99d67df3bda6cbb30a8:
// Exif.pm PrintFNumber formats positive values below one with two decimals.
for (const little of [true, false]) {
  for (const [numerator, denominator, display, numeric] of [
    [4, 1, "4.0", "4"], [28, 10, "2.8", "2.8"], [283, 100, "2.8", "2.83"],
    [8, 10, "0.80", "0.8"], [95, 100, "0.95", "0.95"], [16, 1, "16.0", "16"],
    [1, 1, "1.0", "1"], [0, 1, "0", "0"],
  ] as const) {
    test(`FNumber ${numerator}/${denominator} (${little ? "LE" : "BE"}) preserves display and numeric precision`, async () => {
      const input = jpeg(numerator, denominator, little), fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/a.jpg", input);
        for (const [options, expected] of [
          [["-FNumber"], display], [["-n", "-FNumber"], numeric], [["-FNumber#"], numeric],
        ] as const) {
          const args = ["-s3", ...options, "a.jpg"];
          let reads = 0;
          assert.equal(evalSyncExiftool(undefined, args, () => { reads++; return input; }), expected + "\n");
          assert.equal(reads, 1);
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args,
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, { exitCode: 0, stdout: expected + "\n", stderr: "" });
        }
        assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
      } finally { await fs.destroy(); }
    });
  }
}

test("FNumber typed selectors and EXIF resource budgets retain the unrounded value", () => {
  const input = jpeg(8, 10, true);
  for (const numeric of [false, true]) {
    const carrier = createExiftoolArguments({ files: ["-"], tags: ["FNumber"], style: "values", numeric }, { signal });
    assert.equal(evalSyncExiftool(input, carrier.args), numeric ? "0.8\n" : "0.80\n");
  }
  const resources = new Resources({ signal });
  const tag = inspectJpeg(input, resources).tags.find(tag => tag.name === "FNumber");
  assert.equal(tag?.value, "0.8");
  assert.equal(tag?.printValue, "0.80");
  for (const [kind, limit] of [["decoded", "maxDecodedBytes"], ["retained", "maxRetainedBytes"], ["work", "maxWork"]] as const) {
    assert.throws(() => inspectJpeg(input, { signal, [limit]: resources.usage[kind] - 1 }), /budget exceeded/);
    assert.equal(inspectJpeg(input, { signal, [limit]: resources.usage[kind] }).tags.length,
      inspectJpeg(input, { signal }).tags.length);
  }
});
