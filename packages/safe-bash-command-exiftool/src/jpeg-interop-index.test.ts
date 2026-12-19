import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jpegFrameScan } from "../tests/fixtures.js";
import { createExiftoolArguments, createExiftoolCommand, evalSyncExiftool } from "./index.js";

const signal = new AbortController().signal;
function jpeg(index: string, little: boolean): Uint8Array {
  // Independent TIFF: IFD0 -> ExifIFD -> InteropIFD, with inline ASCII Index.
  const tiff = new Uint8Array(115), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  view.setUint16(2, 42, little); view.setUint32(4, 8, little);
  for (const [offset, entries] of [
    [8, [[0x8769, 4, 1, 26]]],
    [26, [[0xa005, 4, 1, 44]]],
    [44, [[1, 2, 4, index], [2, 7, 4, "0100"], [0x1000, 2, 5, 110],
      [0x1001, 4, 1, 640], [0x1002, 4, 1, 480]]],
  ] as const) {
    view.setUint16(offset, entries.length, little);
    for (const [i, [id, type, count, value]] of entries.entries()) {
      const p = offset + 2 + i * 12;
      view.setUint16(p, id, little); view.setUint16(p + 2, type, little);
      view.setUint32(p + 4, count, little);
      if (typeof value === "string") tiff.set(new TextEncoder().encode(value), p + 8);
      else view.setUint32(p + 8, value, little);
    }
  }
  tiff.set(new TextEncoder().encode("JPEG\0"), 110);
  return new Uint8Array([255, 216, 255, 225, 0, 123, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
}

// ExifTool 13.59, 2200871d9cef988051d2a99d67df3bda6cbb30a8, Exif.pm InteropIndex PrintConv.
for (const little of [true, false]) {
  for (const [index, label] of [
    ["R98", "R98 - DCF basic file (sRGB)"],
    ["R03", "R03 - DCF option file (Adobe RGB)"],
    ["THM", "THM - DCF thumbnail file"],
    ["XYZ", "XYZ"],
  ] as const) {
    for (const mode of ["display", "numeric", "suffix"]) {
      test(`InteropIndex ${index} (${little ? "LE" : "BE"}) ${mode}`, async () => {
        const input = jpeg(index, little), fs = createMemoryFuseFileSystem();
        try {
          await writeFuseFile(fs, "/a.jpg", input);
          const args = ["-s3", ...(mode === "numeric" ? ["-n"] : []),
            "-InteropIndex" + (mode === "suffix" ? "#" : ""),
            "-InteropVersion", "-RelatedImageFileFormat", "-RelatedImageWidth", "-RelatedImageHeight", "a.jpg"];
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args,
            fs, cwd: "/", env: {}, signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, {
            exitCode: 0, stdout: `${mode === "display" ? label : index}\n0100\nJPEG\n640\n480\n`, stderr: "",
          });
          assert.deepEqual(await readFuseFile(fs, "/a.jpg"), input);
        } finally { await fs.destroy(); }
      });
    }
  }
}

test("typed InteropIndex selectors preserve display and numeric values with one read", () => {
  const input = jpeg("R98", true);
  for (const numeric of [false, true]) {
    const carrier = createExiftoolArguments({ files: ["a.jpg"], tags: ["InteropIndex"], style: "values", numeric }, { signal });
    let reads = 0;
    assert.equal(evalSyncExiftool(undefined, carrier.args, () => { reads++; return input; }),
      numeric ? "R98\n" : "R98 - DCF basic file (sRGB)\n");
    assert.equal(reads, 1);
  }
});
