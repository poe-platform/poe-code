import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { jpegFrameScan } from "../tests/fixtures.js";
import { createExiftoolCommand, evalSyncExiftool } from "./command.js";

function jpeg(values: readonly number[], little: boolean): Uint8Array {
  // Independent TIFF: IFD0 points to rational LensInfo (0xa432) in ExifIFD.
  const tiff = new Uint8Array(44 + values.length * 8), view = new DataView(tiff.buffer);
  tiff.set(little ? [73, 73] : [77, 77]);
  for (const [offset, value] of [[2, 42], [8, 1], [10, 0x8769], [12, 4], [26, 1], [28, 0xa432], [30, 5]]) {
    view.setUint16(offset!, value!, little);
  }
  for (const [offset, value] of [[4, 8], [14, 1], [18, 26], [32, values.length], [36, 44]]) {
    view.setUint32(offset!, value!, little);
  }
  for (const [index, value] of values.entries()) {
    view.setUint32(44 + index * 8, Math.round(value * 10), little);
    view.setUint32(48 + index * 8, 10, little);
  }
  return new Uint8Array([255, 216, 255, 225, 0, tiff.length + 8, 69, 120, 105, 102, 0, 0, ...tiff, ...jpegFrameScan]);
}

// ExifTool 13.59 Exif.pm PrintLensInfo (2200871d9cef988051d2a99d67df3bda6cbb30a8).
for (const little of [true, false]) {
  for (const [values, display] of [
    [[18, 55, 3.5, 5.6], "18-55mm f/3.5-5.6\n"],
    [[50, 50, 1.4, 1.4], "50mm f/1.4\n"],
    [[50, 0, 1.4, 0], "50mm f/1.4\n"],
    [[70, 200, 2.8, 2.8], "70-200mm f/2.8\n"],
    [[18, 55, 0, 0], "18-55mm f/0\n"],
    [[0, 0, 0, 0], "0mm f/0\n"],
    [[18, 55, 3.5], "18 55 3.5\n"],
  ] as const) {
    for (const mode of ["display", "numeric", "tag-number"] as const) {
      test(`LensInfo ${values.join(" ")} (${little ? "LE" : "BE"}) ${mode}`, async () => {
        const input = jpeg(values, little), original = input.slice(), fs = createMemoryFuseFileSystem();
        const args = ["-s3", ...(mode === "numeric" ? ["-n"] : []),
          `-LensInfo${mode === "tag-number" ? "#" : ""}`, "/lens.jpg"];
        try {
          await writeFuseFile(fs, "/lens.jpg", input);
          let stdout = "", stderr = "";
          const result = await createExiftoolCommand().execute({ command: "exiftool", args,
            fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: (async function* () {})(),
            stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
            stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
          });
          assert.deepEqual({ ...result, stdout, stderr }, {
            exitCode: 0, stdout: mode === "display" ? display : values.join(" ") + "\n", stderr: "",
          });
          assert.deepEqual(input, original);
          assert.deepEqual(await readFuseFile(fs, "/lens.jpg"), original);
        } finally { await fs.destroy(); }
      });
    }
  }
}

test("synchronous LensInfo uses the shared display conversion", () => {
  const input = jpeg([18, 55, 3.5, 5.6], true), original = input.slice();
  assert.equal(evalSyncExiftool(undefined, ["-s3", "-LensInfo", "/lens.jpg"], () => input), "18-55mm f/3.5-5.6\n");
  assert.deepEqual(input, original);
});
